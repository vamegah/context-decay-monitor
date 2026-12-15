// Messages from the Jira app, the PR card and settings resolvers, storage, the REST calls and the manifest.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import yaml from 'js-yaml';
import api from '@forge/api';
import { routePath } from './helpers/forge-route.js';
import { handleJiraInbound } from '../src/handlers/inbound.js';
import { cardState, contextIds, getSettings, saveSettings, testConnection, INBOUND_TRIGGER_KEY } from '../src/handlers/ui.js';
import { getBranchCommits, getCommitFiles, getPullRequest, getPullRequestStatuses, getPullRequestCommits, isWorkspaceMember, postComment, workspacePermission } from '../src/services/bitbucket.js';
import { isJiraAppUrl, sendToJira } from '../src/services/jira-app.js';
import { getConfig, getSecret, getState, notePosted, openPullRequests, rememberNote, saveConfig, saveState, setSecret, trackPullRequest, trackedRepositories } from '../src/storage/state.js';
import { signMessage, verifyRequest } from '../src/shared/protocol.js';
import { JIRA_APP_ID } from '../src/config.js';
import { CONCURRENCY, MAX_JOBS, PUSH_BATCH, QUEUE_KEY, enqueue } from '../src/services/jobs.js';
import * as handlers from '../src/index.js';

const SECRET = 'e'.repeat(64);
const NOW = () => Date.parse('2026-12-10T10:00:00Z');
const WS = '{11111111-1111-1111-1111-111111111111}';
const REPO = '{22222222-2222-2222-2222-222222222222}';
const toRequest = ({ body, headers }) => ({ method: 'POST', body, headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), [value]])) });

const KEY_PATTERN = /^(?!\s+$)[a-zA-Z0-9:._\s#-]+$/;
function checkKey(key) {
  if (!KEY_PATTERN.test(key)) throw Object.assign(new Error(`Field 'key' must match pattern (got "${key}")`), { code: 'INVALID_KEY' });
}

function fakeStore() {
  const data = new Map();
  const secrets = new Map();
  return {
    data,
    async get(key) { checkKey(key); return data.has(key) ? structuredClone(data.get(key)) : undefined; },
    async set(key, value) { checkKey(key); data.set(key, structuredClone(value)); },
    async getSecret(key) { return secrets.get(key); },
    async setSecret(key, value) { secrets.set(key, value); }
  };
}

function inboundDeps({ open = [{ id: 12 }] } = {}) {
  const state = { saved: [], comments: [], notes: new Set() };
  return {
    state,
    deps: {
      now: NOW,
      getSecret: async () => SECRET,
      saveState: async (pr, value) => { state.saved.push({ pr, value }); },
      openPullRequests: async () => open,
      notePosted: async (pr, key) => state.notes.has(key),
      rememberNote: async (pr, key) => { state.notes.add(key); },
      postComment: async (ws, repo, id, markdown) => { state.comments.push({ id, markdown }); return { id: 99 }; }
    }
  };
}
const pr = { workspaceUuid: WS, repoUuid: REPO, id: 12 };

test('a signed pr-state is stored for the PR card; unsigned messages change nothing', async () => {
  const run = inboundDeps();
  assert.equal((await handleJiraInbound({ method: 'POST', body: '{}', headers: {} }, run.deps)).statusCode, 401);
  const ok = await handleJiraInbound(toRequest(signMessage(SECRET, { type: 'pr-state', pr, state: { status: 'expired' } }, NOW)), run.deps);
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(run.state.saved, [{ pr, value: { status: 'expired' } }]);
  assert.equal((await handleJiraInbound(toRequest(signMessage(SECRET, { type: 'pr-snapshot', pr }, NOW)), run.deps)).statusCode, 400);
  assert.equal((await handleJiraInbound(toRequest(signMessage(SECRET, { type: 'pr-state', pr: { id: 1 } }, NOW)), run.deps)).statusCode, 400);
  assert.equal(JSON.parse((await handleJiraInbound(toRequest(signMessage(SECRET, { type: 'ping' }, NOW)), run.deps)).body).app, 'context-decay-bitbucket');
});

test('a note is posted once per note key, and only on a pull request this app tracks as open', async () => {
  const run = inboundDeps();
  const note = { type: 'pr-note', pr, noteKey: 'SPEC_UPDATED@x', markdown: '**Context expired**' };
  assert.equal(JSON.parse((await handleJiraInbound(toRequest(signMessage(SECRET, note, NOW)), run.deps)).body).commentId, 99);
  assert.equal(JSON.parse((await handleJiraInbound(toRequest(signMessage(SECRET, note, NOW)), run.deps)).body).duplicate, true);
  assert.equal(run.state.comments.length, 1);
  const untracked = inboundDeps({ open: [] });
  assert.equal((await handleJiraInbound(toRequest(signMessage(SECRET, note, NOW)), untracked.deps)).statusCode, 404);
  assert.equal(untracked.state.comments.length, 0);
  const failing = inboundDeps();
  failing.deps.postComment = async () => { throw new Error('403'); };
  assert.equal((await handleJiraInbound(toRequest(signMessage(SECRET, note, NOW)), failing.deps)).statusCode, 502);
  assert.equal(failing.state.notes.size, 0);
  assert.equal((await handleJiraInbound(toRequest(signMessage(SECRET, { ...note, markdown: '' }, NOW)), run.deps)).statusCode, 400);
});

function uiDeps({ permission = 'owner' } = {}) {
  const state = { config: { jiraUrl: 'https://b6444f23-bf83-4a92-b2d3-229a8ab8f0e9.hello.atlassian-dev.net/x1/in' }, secret: SECRET, sent: [] };
  return {
    state,
    deps: {
      getConfig: async () => state.config,
      saveConfig: async (config) => { state.config = config; },
      getSecret: async () => state.secret,
      setSecret: async (secret) => { state.secret = secret; },
      getState: async () => ({ status: 'fresh', summary: '90% fresh' }),
      workspacePermission: async () => permission,
      sendToJira: async (target, message) => { state.sent.push(message); return { ok: true, status: 200 }; },
      getUrl: async (key) => `https://${'f9df384d-03a5-4485-8242-12ece475edb6'}.hello.atlassian-dev.net/x1/${key}`
    }
  };
}
const context = { workspaceId: WS, accountId: '712020:admin', extension: { repository: { uuid: REPO }, pullRequest: { id: 12 } } };

test('the PR card reads the stored state for the pull request in view', async () => {
  assert.deepEqual(contextIds(context), { workspaceUuid: WS, repoUuid: REPO, id: 12, accountId: '712020:admin' });
  assert.deepEqual(await cardState(context, uiDeps().deps), { available: true, paired: true, state: { status: 'fresh', summary: '90% fresh' } });
  assert.equal((await cardState({ extension: {} }, uiDeps().deps)).available, false);
});

test('settings are for workspace admins only; the secret is never returned and must look like one', async () => {
  await assert.rejects(getSettings(context, uiDeps({ permission: 'member' }).deps), /Only workspace admins/);
  const { state, deps } = uiDeps();
  const settings = await getSettings(context, deps);
  assert.equal(settings.bitbucketUrl.endsWith(INBOUND_TRIGGER_KEY), true);
  assert.equal(JSON.stringify(settings).includes(SECRET), false);
  await assert.rejects(saveSettings(context, { jiraUrl: 'https://evil.example/in' }, deps), /must be the web trigger URL/);
  await assert.rejects(saveSettings(context, { jiraUrl: state.config.jiraUrl, secret: 'short' }, deps), /64-character code/);
  await saveSettings(context, { jiraUrl: state.config.jiraUrl, secret: 'd'.repeat(64) }, deps);
  assert.equal(state.secret, 'd'.repeat(64));
  assert.equal((await testConnection(context, deps)).ok, true);
  assert.equal(state.sent[0].type, 'ping');
});

test('storage tracks open pull requests per repository and forgets closed ones', async () => {
  const store = fakeStore();
  await trackPullRequest({ workspaceUuid: WS, repoUuid: REPO, id: 1, state: 'OPEN', destinationBranch: 'main', sourceCommit: 'a' }, { store });
  await trackPullRequest({ workspaceUuid: WS, repoUuid: REPO, id: 2, state: 'OPEN', destinationBranch: 'main', sourceCommit: 'b' }, { store });
  await trackPullRequest({ workspaceUuid: WS, repoUuid: REPO, id: 1, state: 'OPEN', destinationBranch: 'main', sourceCommit: 'c' }, { store });
  assert.deepEqual((await openPullRequests(REPO, { store })).map((entry) => [entry.id, entry.sourceCommit]), [[2, 'b'], [1, 'c']]);
  assert.deepEqual(await trackedRepositories({ store }), [{ workspaceUuid: WS, repoUuid: REPO }]);
  await trackPullRequest({ workspaceUuid: WS, repoUuid: REPO, id: 1, state: 'MERGED' }, { store });
  await trackPullRequest({ workspaceUuid: WS, repoUuid: REPO, id: 2, state: 'DECLINED' }, { store });
  assert.deepEqual(await openPullRequests(REPO, { store }), []);
  assert.deepEqual(await trackedRepositories({ store }), []);
  await rememberNote(pr, 'k1', { store });
  assert.equal(await notePosted(pr, 'k1', { store }), true);
  assert.equal(await notePosted(pr, 'k2', { store }), false);
});

async function withFakeApi(handler, run) {
  const original = api.asApp;
  const calls = [];
  api.asApp = () => ({ requestBitbucket: async (url, options = {}) => { const path = routePath(url); calls.push({ path, options }); return handler(path, options); } });
  try { await run(calls); } finally { api.asApp = original; }
}
const reply = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) });

test('REST: pages follow the page token of the next link, ids are checked, and the comment is the only write', async () => {
  await withFakeApi((path) => {
    if (path.includes('/commits/main')) return reply(200, { values: [{ hash: 'm1' }, { hash: 'm2' }], next: 'more' });
    // Pull request commits use an opaque cursor in the next link; page=1 would be refused.
    if (path.includes('/commits?') && !path.includes('page=')) return reply(200, { values: [{ hash: 'a' }], next: 'https://api.bitbucket.org/2.0/repositories/x/y/pullrequests/12/commits?pagelen=50&page=Zm9vYmFy' });
    if (path.includes('/commits?') && path.includes('page=Zm9vYmFy')) return reply(200, { values: [{ hash: 'b' }] });
    if (path.includes('/commits?')) return reply(400, { error: { message: 'Invalid page' } });
    if (path.includes('/diffstat/')) return reply(200, { values: [{ new: { path: 'package.json' }, old: { path: 'package.json' } }, { new: null, old: { path: 'old.txt' } }] });
    if (path.includes('/members/')) return reply(path.includes('gone') ? 404 : 200, {});
    if (path.includes('/permissions')) return reply(200, { values: [{ permission: 'owner' }] });
    return reply(201, { id: 7 });
  }, async (calls) => {
    assert.deepEqual((await getPullRequestCommits(WS, REPO, 12, 100)).values.map((commit) => commit.hash), ['a', 'b']);
    // `route` keeps the braces of a UUID; the URL parser percent-encodes them ({ -> %7B) when the request is sent.
    assert.equal(calls[0].path, `/2.0/repositories/${WS}/${REPO}/pullrequests/12/commits?pagelen=50`);
    assert.equal(calls[1].path, `/2.0/repositories/${WS}/${REPO}/pullrequests/12/commits?pagelen=50&page=Zm9vYmFy`);
    assert.equal(new URL(`https://api.bitbucket.org${calls[0].path}`).pathname.startsWith('/2.0/repositories/%7B1111'), true);
    assert.deepEqual((await getBranchCommits(WS, REPO, 'main', 1)).values.length, 1);
    assert.deepEqual(await getCommitFiles(WS, REPO, 'abc1234'), ['package.json', 'old.txt']);
    assert.deepEqual(await getCommitFiles(WS, REPO, 'not-a-hash'), []);
    assert.equal(await isWorkspaceMember(WS, '712020:gone-person'), false);
    assert.equal(await isWorkspaceMember(WS, '712020:still-here'), true);
    assert.equal(await isWorkspaceMember(WS, 'x'), null);
    assert.equal(await workspacePermission(WS, '712020:admin'), 'owner');
    assert.deepEqual(await postComment(WS, REPO, 12, 'hello'), { id: 7 });
    const write = calls.at(-1);
    assert.equal(write.options.method, 'POST');
    assert.deepEqual(JSON.parse(write.options.body), { content: { raw: 'hello' } });
    await assert.rejects(postComment('bad id!', REPO, 12, 'x'), /not a Bitbucket workspace or repository id/);
  });
});

test('messages go only to the Jira app web trigger, signed', async () => {
  const url = `https://${JIRA_APP_ID}.hello.atlassian-dev.net/x1/in`;
  assert.equal(isJiraAppUrl(url), true);
  assert.equal(isJiraAppUrl('https://f9df384d-03a5-4485-8242-12ece475edb6.hello.atlassian-dev.net/x1/in'), false);
  let sent = null;
  const result = await sendToJira({ url, secret: SECRET }, { type: 'ping' }, { fetchImpl: async (target, options) => { sent = options; return reply(200, { ok: true }); }, now: NOW });
  assert.equal(result.ok, true);
  const headers = Object.fromEntries(Object.entries(sent.headers).map(([key, value]) => [key.toLowerCase(), value]));
  assert.equal(verifyRequest({ body: sent.body, headers }, SECRET, { now: NOW }).ok, true);
  assert.match((await sendToJira({ url, secret: SECRET }, { type: 'ping' }, { fetchImpl: async () => reply(401, { error: 'Bad signature.' }) })).error, /answered 401: Bad signature/);
});

test('the manifest: every function is exported, the only host is the Jira app, and the only write is the PR comment', () => {
  const manifest = yaml.load(readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8'));
  for (const fn of manifest.modules.function) assert.equal(typeof handlers[fn.handler.split('.')[1]], 'function', fn.handler);
  assert.equal(manifest.modules.webtrigger[0].key, INBOUND_TRIGGER_KEY);
  assert.equal(manifest.modules.consumer[0].queue, QUEUE_KEY);
  assert.ok(manifest.modules.function.find((fn) => fn.key === manifest.modules.consumer[0].function).timeoutSeconds >= 60);
  assert.deepEqual(manifest.permissions.external.fetch.backend.map((entry) => entry.address), [`${JIRA_APP_ID}.hello.atlassian-dev.net`]);
  assert.deepEqual([...manifest.permissions.scopes].sort(), ['read:pullrequest:bitbucket', 'read:repository:bitbucket', 'read:workspace:bitbucket', 'storage:app', 'write:pullrequest:bitbucket']);
  const files = readdirSync(new URL('../src/', import.meta.url), { recursive: true }).filter((file) => String(file).endsWith('.js'));
  const writes = files.flatMap((file) => [...readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').matchAll(/requestBitbucket\(([^;]+?)\);/gs)].map((match) => match[1]).filter((call) => /method:\s*'(POST|PUT|DELETE|PATCH)'/.test(call)));
  assert.equal(writes.length, 1);
  assert.match(writes[0], /\/comments`/);
});

test('storage: settings, the secret and the PR card state round-trip', async () => {
  const store = fakeStore();
  assert.deepEqual(await getConfig({ store }), {});
  await saveConfig({ jiraUrl: 'u' }, { store });
  assert.deepEqual(await getConfig({ store }), { jiraUrl: 'u' });
  assert.equal(await getSecret({ store }), null);
  await setSecret('s', { store });
  assert.equal(await getSecret({ store }), 's');
  assert.equal(await getState(pr, { store }), null);
  await saveState(pr, { status: 'fresh' }, { store });
  assert.equal((await getState(pr, { store })).status, 'fresh');
});

test('REST: one pull request and its build statuses; a failed call carries the status', async () => {
  await withFakeApi((path) => (path.includes('/statuses') ? reply(200, { values: [{ key: 'ci' }] }) : path.includes('/pullrequests/404') ? reply(404, { error: { message: 'not found' } }) : reply(200, { id: 12 })), async (calls) => {
    assert.equal((await getPullRequest(WS, REPO, 12)).id, 12);
    assert.deepEqual((await getPullRequestStatuses(WS, REPO, 12, 50)).values, [{ key: 'ci' }]);
    await assert.rejects(getPullRequest(WS, REPO, 404), (error) => error.status === 404 && /Pull request 404 failed \(404\)/.test(error.message));
    assert.match(calls[1].path, /\/statuses\?pagelen=50$/);
  });
});

test('the entry points: events, inbound and the daily refresh call through to the handlers', async () => {
  assert.deepEqual(await handlers.onBitbucketEvent({ eventType: 'avi:bitbucket:created:pullrequest' }), { queued: 0 });
  assert.equal(await handlers.refreshJob({ body: {} }), undefined);
  assert.equal((await handlers.jiraInbound({ method: 'GET' })).statusCode, 405);
  assert.equal(typeof handlers.cardHandler, 'function');
  assert.equal(typeof handlers.settingsHandler, 'function');
});

test('the Jira sender refuses without a URL or a secret, and reports network and non-JSON failures', async () => {
  const url = `https://${JIRA_APP_ID}.hello.atlassian-dev.net/x1/in`;
  assert.match((await sendToJira({ url: '', secret: SECRET }, { type: 'ping' })).error, /No valid Jira app URL/);
  assert.match((await sendToJira({ url, secret: null }, { type: 'ping' })).error, /not paired/);
  assert.match((await sendToJira({ url, secret: SECRET }, { type: 'ping' }, { fetchImpl: async () => { throw new Error('ECONNRESET'); } })).error, /could not be reached: ECONNRESET/);
  const html = await sendToJira({ url, secret: SECRET }, { type: 'ping' }, { fetchImpl: async () => ({ ok: false, status: 502, text: async () => '<html>bad gateway</html>' }) });
  assert.deepEqual([html.ok, html.status, html.body], [false, 502, null]);
  assert.equal(isJiraAppUrl('not a url'), false);
});

test('the resolvers answer with a message instead of crashing', async () => {
  const card = await handlers.cardHandler({ call: { functionKey: 'getCardState', payload: {} }, context: { extension: {} } });
  assert.equal(card.available, false);
  const settings = await handlers.settingsHandler({ call: { functionKey: 'getSettings', payload: {} }, context: {} });
  assert.match(settings.error, /Only workspace admins/);
});

test('every storage key is valid for Forge, with the braced UUIDs Bitbucket sends', async () => {
  const store = fakeStore();
  await trackPullRequest({ workspaceUuid: WS, repoUuid: REPO, id: 3, state: 'OPEN', destinationBranch: 'main', sourceCommit: 'a' }, { store });
  await saveState(pr, { status: 'fresh' }, { store });
  await rememberNote(pr, 'SPEC_UPDATED@2026-12-12T10:00:00Z', { store });
  assert.equal((await getState(pr, { store })).status, 'fresh');
  for (const key of store.data.keys()) assert.match(key, /^[a-zA-Z0-9:._\s#-]+$/, key);
  assert.ok(store.data.has('state:11111111-1111-1111-1111-111111111111:22222222-2222-2222-2222-222222222222:12'));
});

test('refresh jobs are pushed in batches of 50 with the concurrency limit, and capped', async () => {
  const pushes = [];
  const queue = { push: async (events) => { pushes.push(events); return { jobId: 'j' }; } };
  const targets = Array.from({ length: 60 }, (_, i) => ({ workspaceUuid: WS, repoUuid: REPO, id: String(i + 1), extra: 'dropped' }));
  assert.equal(await enqueue(targets, { queue }), 60);
  assert.deepEqual(pushes.map((batch) => batch.length), [PUSH_BATCH, 10]);
  assert.deepEqual(pushes[0][0], { body: { workspaceUuid: WS, repoUuid: REPO, id: 1 }, concurrency: CONCURRENCY });
  pushes.length = 0;
  assert.equal(await enqueue(Array.from({ length: MAX_JOBS + 1 }, () => ({ workspaceUuid: WS, repoUuid: REPO, id: 1 })), { queue }), MAX_JOBS);
});
