// Storage indexes, and the REST calls: the right paths, the right identity (asApp or asUser),
// and the only writes (comments).
import test from 'node:test';
import assert from 'node:assert/strict';
import api from '@forge/api';
import { fakeKvs } from './helpers/fake-kvs.js';
import { routePath } from './helpers/forge-route.js';
import { findRecordByRef, getConfig, getRecord, saveConfig, getSecret, nextOpenBatch, openRecordKeys, recordKey, recordsForIssue, saveRecord, setSecret } from '../src/storage/records.js';
import { addComment, getIssueAsApp, isAccountActive, userIsJiraAdmin, visibleIssueKeys } from '../src/services/jira.js';
import { compareUrl, findPostmortems, getPageVersions, pageIdFromUrl } from '../src/services/confluence.js';
import { isWebTriggerUrl, sendToBitbucket } from '../src/services/bitbucket-app.js';
import { verifyRequest } from '../src/shared/protocol.js';

const pr = (id, state = 'OPEN') => ({ workspaceUuid: '{w}', workspaceSlug: 'Acme', repoUuid: '{r}', repoSlug: 'Pay', id, state });

test('records are indexed by issue, by readable reference and in the open index; closed ones expire', async () => {
  const store = fakeKvs();
  await saveRecord({ key: recordKey(pr(1)), pr: pr(1), issueKeys: ['PAY-1'] }, { store });
  await saveRecord({ key: recordKey(pr(2)), pr: pr(2), issueKeys: ['PAY-1', 'PAY-2'] }, { store });
  assert.deepEqual((await recordsForIssue('pay-1', { store })).map((entry) => entry.pr.id), [1, 2]);
  assert.equal((await findRecordByRef('acme', 'pay', 2, { store })).pr.id, 2);
  assert.deepEqual(await openRecordKeys({ store }), ['pr:w:r:1', 'pr:w:r:2']);
  await saveRecord({ key: recordKey(pr(1)), pr: pr(1, 'MERGED'), issueKeys: ['PAY-1'] }, { store });
  assert.deepEqual(await openRecordKeys({ store }), ['pr:w:r:2']);
  assert.deepEqual(store.options.get('pr:w:r:1'), { ttl: { value: 30, unit: 'DAYS' } });
});

test('the hourly batch rotates through the open index', async () => {
  const store = fakeKvs();
  for (const id of [1, 2, 3]) await saveRecord({ key: recordKey(pr(id)), pr: pr(id), issueKeys: [] }, { store });
  assert.deepEqual(await nextOpenBatch(2, { store }), ['pr:w:r:1', 'pr:w:r:2']);
  assert.deepEqual(await nextOpenBatch(2, { store }), ['pr:w:r:3', 'pr:w:r:1']);
});

test('the pairing secret is kept in secret storage', async () => {
  const store = fakeKvs();
  await setSecret('s', { store });
  assert.equal(await getSecret({ store }), 's');
  assert.equal(store.data.size, 0);
});

/** Replace api.asApp and api.asUser for one test, recording calls. */
async function withFakeApi(handler, run) {
  const original = { asApp: api.asApp, asUser: api.asUser };
  const calls = [];
  const client = (identity) => ({
    requestJira: async (url, options = {}) => { const path = routePath(url); calls.push({ identity, product: 'jira', path, options }); return handler({ identity, product: 'jira', path, options }); },
    requestConfluence: async (url, options = {}) => { const path = routePath(url); calls.push({ identity, product: 'confluence', path, options }); return handler({ identity, product: 'confluence', path, options }); }
  });
  api.asApp = () => client('app');
  api.asUser = () => client('user');
  try {
    await run(calls);
  } finally {
    api.asApp = original.asApp;
    api.asUser = original.asUser;
  }
}
const reply = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

test('background reads run as the app; visibility and admin checks run as the user', async () => {
  await withFakeApi(({ path }) => {
    if (path.startsWith('/rest/api/3/search/jql')) return reply(200, { issues: [{ key: 'PAY-1' }] });
    if (path.startsWith('/rest/api/3/mypermissions')) return reply(200, { permissions: { ADMINISTER: { havePermission: true } } });
    if (path.startsWith('/rest/api/3/user')) return reply(200, { active: false });
    return reply(200, { key: 'PAY-1', fields: {} });
  }, async (calls) => {
    await getIssueAsApp('PAY-1');
    assert.equal(await isAccountActive('712020:abc-def'), false);
    assert.deepEqual([...(await visibleIssueKeys(['pay-1', 'bad key']))], ['PAY-1']);
    assert.equal(await userIsJiraAdmin(), true);
    assert.deepEqual(calls.map((call) => call.identity), ['app', 'app', 'user', 'user']);
    assert.match(calls[0].path, /^\/rest\/api\/3\/issue\/PAY-1\?fields=summary%2Cstatus/);
    assert.match(decodeURIComponent(calls[2].path), /jql=key in \(PAY-1\)/);
  });
});

test('the visibility check falls back to one read per key when JQL rejects an unknown key', async () => {
  await withFakeApi(({ path }) => {
    if (path.startsWith('/rest/api/3/search/jql')) return reply(400, { errorMessages: ['An issue with key PAY-404 does not exist'] });
    return path.includes('PAY-404') ? reply(404, {}) : reply(200, { key: 'PAY-1' });
  }, async () => {
    assert.deepEqual([...(await visibleIssueKeys(['PAY-1', 'PAY-404']))], ['PAY-1']);
  });
});

test('the only Jira write is a comment, as ADF, as the app', async () => {
  await withFakeApi(() => reply(201, { id: '10001' }), async (calls) => {
    assert.deepEqual(await addComment('PAY-1', { type: 'doc', version: 1, content: [] }), { id: '10001' });
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].path, '/rest/api/3/issue/PAY-1/comment');
    assert.deepEqual(JSON.parse(calls[0].options.body), { body: { type: 'doc', version: 1, content: [] } });
    await assert.rejects(addComment('nope', {}), /not a Jira issue key/);
  });
});

test('Confluence: page ids from URLs, version history across pages, compare links, postmortem CQL', async () => {
  assert.equal(pageIdFromUrl('https://s.atlassian.net/wiki/spaces/ENG/pages/123/Title'), '123');
  assert.equal(pageIdFromUrl('https://example.com/x'), null);
  assert.equal(pageIdFromUrl('https://s.atlassian.net/wiki/pages/viewpage.action?pageId=7569410'), '7569410');
  assert.equal(pageIdFromUrl('https://s.atlassian.net/wiki/pages/viewpage.action?spaceKey=ENG&pageId=42'), '42');
  assert.equal(compareUrl('https://s.atlassian.net/wiki', '5', 7, 8), 'https://s.atlassian.net/wiki/pages/diffpagesbyversion.action?pageId=5&selectedPageVersions=7&selectedPageVersions=8');
  assert.equal(compareUrl('javascript:x', '5', 7, 8), null);
  let page = 0;
  await withFakeApi(({ path }) => {
    if (path.includes('/versions')) {
      page += 1;
      return page === 1 ? reply(200, { results: [{ number: 3, createdAt: 'c' }], _links: { next: '/wiki/api/v2/pages/5/versions?cursor=abc%3D' } }) : reply(200, { results: [{ number: 2, createdAt: 'b' }] });
    }
    return reply(200, { results: [{ id: '9', title: 'Outage', history: { createdDate: '2026-12-10T10:00:00Z' }, _links: { webui: '/spaces/ENG/pages/9' } }], _links: { base: 'https://s.atlassian.net/wiki' } });
  }, async (calls) => {
    assert.deepEqual((await getPageVersions('5')).map((version) => version.number), [3, 2]);
    assert.match(calls[1].path, /cursor=abc%3D/);
    const found = await findPostmortems({ labels: ['postmortem'], since: new Date('2026-12-10T08:00:00Z'), terms: ['PAY-1', 'payments', 'bad term!'] });
    assert.equal(found[0].url, 'https://s.atlassian.net/wiki/spaces/ENG/pages/9');
    assert.equal(decodeURIComponent(calls[2].path.split('cql=')[1].split('&')[0]), 'type = page AND label in ("postmortem") AND created >= "2026-12-10" AND (text ~ "PAY-1" OR text ~ "payments") ORDER BY created DESC');
    assert.ok(calls.every((call) => call.identity === 'app'));
  });
});

test('messages to the Bitbucket app go only to its web trigger, signed', async () => {
  assert.equal(isWebTriggerUrl('https://f9df384d-03a5-4485-8242-12ece475edb6.hello.atlassian-dev.net/x1/abc'), true);
  assert.equal(isWebTriggerUrl('http://f9df384d-03a5-4485-8242-12ece475edb6.hello.atlassian-dev.net/x1/abc'), false);
  assert.equal(isWebTriggerUrl('https://b6444f23-bf83-4a92-b2d3-229a8ab8f0e9.hello.atlassian-dev.net/x1/abc'), false);
  let sent = null;
  const fetchImpl = async (url, options) => { sent = { url, options }; return reply(200, { ok: true }); };
  const url = 'https://f9df384d-03a5-4485-8242-12ece475edb6.hello.atlassian-dev.net/x1/abc';
  const result = await sendToBitbucket({ url, secret: 's'.repeat(64) }, { type: 'ping' }, { fetchImpl, now: () => 1765400000000 });
  assert.equal(result.ok, true);
  const headers = Object.fromEntries(Object.entries(sent.options.headers).map(([key, value]) => [key.toLowerCase(), value]));
  assert.equal(verifyRequest({ body: sent.options.body, headers }, 's'.repeat(64), { now: () => 1765400000000 }).ok, true);
  assert.equal((await sendToBitbucket({ url: 'https://evil.example', secret: 's' }, { type: 'ping' }, { fetchImpl })).ok, false);
  assert.match((await sendToBitbucket({ url, secret: 's' }, { type: 'ping' }, { fetchImpl: async () => { throw new Error('down'); } })).error, /could not be reached: down/);
});

test('settings are stored and read back; a key that is not a record reads as null', async () => {
  const store = fakeKvs();
  assert.deepEqual(await getConfig({ store }), {});
  await saveConfig({ baseHalfLifeHours: 48 }, { store });
  assert.deepEqual(await getConfig({ store }), { baseHalfLifeHours: 48 });
  assert.equal(await getRecord('config', { store }), null);
  assert.equal(await findRecordByRef('acme', 'pay', 1, { store }), null);
  assert.deepEqual(await nextOpenBatch(5, { store }), []);
});

test('every key the app writes is a valid Forge storage key, even with braced UUIDs and slugs with dots', async () => {
  const store = fakeKvs();
  const real = { workspaceUuid: '{4c16a397-8e48-479c-8ca2-442e46c90570}', workspaceSlug: 'vamegah', repoUuid: '{15a31549-1cff-45dc-9d0d-310114c5038b}', repoSlug: 'context.decay-demo', id: 3, state: 'OPEN' };
  await saveRecord({ key: recordKey(real), pr: real, issueKeys: ['MSD-23'] }, { store });
  assert.equal(recordKey(real), 'pr:4c16a397-8e48-479c-8ca2-442e46c90570:15a31549-1cff-45dc-9d0d-310114c5038b:3');
  assert.equal((await findRecordByRef('VAMEGAH', 'context.decay-demo', 3, { store })).pr.id, 3);
  assert.equal((await recordsForIssue('MSD-23', { store })).length, 1);
  for (const key of store.data.keys()) assert.match(key, /^[a-zA-Z0-9:._\s#-]+$/, key);
});
