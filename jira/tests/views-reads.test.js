// The evidence timeline people see, and the REST reads behind the panel and the actions
// (paths, identity, and what a missing or hidden item returns).
import test from 'node:test';
import assert from 'node:assert/strict';
import api from '@forge/api';
import { routePath } from './helpers/forge-route.js';
import { timelineOf, toView } from '../src/domain/view.js';
import { getBlockerHistory, getIssueAsUser, getRemoteLinksAsApp, issuesInProjectAsUser, issuesInVersionAsUser, searchAsApp, readJson } from '../src/services/jira.js';
import { getPage } from '../src/services/confluence.js';
import { handleBitbucketInbound } from '../src/handlers/inbound.js';
import { signMessage } from '../src/shared/protocol.js';

test('the timeline lists reviews, commits, builds, target commits, specs, incidents and postmortems in time order', () => {
  const record = {
    pr: { destination: { branch: 'main' } },
    snapshot: {
      reviewers: [{ accountId: 'a', approved: true, participatedAt: '2026-12-10T08:00:00Z' }, { accountId: 'b', approved: false, state: 'changes_requested', participatedAt: '2026-12-10T12:00:00Z' }, { accountId: 'c', approved: false, state: null, participatedAt: '2026-12-10T07:00:00Z' }],
      commits: [{ hash: 'abcdef123', date: '2026-12-10T06:00:00Z' }],
      builds: [{ key: 'ci', state: 'FAILED', updatedAt: '2026-12-10T09:00:00Z', url: 'https://ci/1' }],
      destination: { commits: [{ hash: 'dddd1111', date: '2026-12-10T10:00:00Z', touchesDependencies: true, url: 'https://bb/c' }] }
    },
    evidence: {
      specs: [{ title: 'Payments API', currentVersion: 8, versionAtGo: 7, currentAt: '2026-12-10T11:00:00Z', compareUrl: 'https://s/diff' }],
      incidents: [{ key: 'OPS-7', createdAt: '2026-12-10T13:00:00Z', url: 'https://s/browse/OPS-7' }],
      postmortems: [{ title: 'Outage', createdAt: '2026-12-10T14:00:00Z', url: null }]
    }
  };
  const events = timelineOf(record);
  assert.deepEqual(events.map((event) => event.kind), ['commit', 'review', 'review', 'build', 'target', 'spec', 'review', 'incident', 'postmortem']);
  assert.equal(events[2].text, 'Reviewer approved.');
  assert.equal(events[6].text, 'Reviewer requested changes.');
  assert.equal(events[4].text, 'Commit dddd111 on main (changed dependencies).');
  assert.equal(events[5].text, 'Spec "Payments API" is at version 8 (version 7 at approval).');
  const view = toView({ ...record, key: 'k', issueKeys: ['PAY-1'], result: { status: 'expired' }, notices: { lastAt: '2026-12-10T15:00:00Z', jiraIssues: ['PAY-1'], bitbucketNote: true } }, { withTimeline: true });
  assert.equal(view.timeline.length, 9);
  assert.deepEqual(view.lastNotice, { at: '2026-12-10T15:00:00Z', jiraIssues: ['PAY-1'], bitbucketNote: true });
  assert.equal(toView({ pr: {} }).summary, 'Not calculated yet.');
});

async function withFakeApi(handler, run) {
  const original = { asApp: api.asApp, asUser: api.asUser };
  const calls = [];
  const client = (identity) => ({
    requestJira: async (url) => { const path = routePath(url); calls.push({ identity, path }); return handler(path); },
    requestConfluence: async (url) => { const path = routePath(url); calls.push({ identity, path }); return handler(path); }
  });
  api.asApp = () => client('app');
  api.asUser = () => client('user');
  try { await run(calls); } finally { api.asApp = original.asApp; api.asUser = original.asUser; }
}
const reply = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) });

test('panel and action reads run as the user; a hidden issue reads as null', async () => {
  await withFakeApi((path) => {
    if (path.includes('PAY-403')) return reply(403, {});
    if (path.startsWith('/rest/api/3/search/jql')) return reply(200, { issues: [{ key: 'PAY-1' }, { key: 'PAY-2' }] });
    return reply(200, { key: 'PAY-1', fields: { fixVersions: [] } });
  }, async (calls) => {
    assert.equal(await getIssueAsUser('PAY-403'), null);
    assert.equal((await getIssueAsUser('PAY-1')).key, 'PAY-1');
    assert.deepEqual(await issuesInVersionAsUser('10'), ['PAY-1', 'PAY-2']);
    assert.deepEqual(await issuesInProjectAsUser('PAY'), ['PAY-1', 'PAY-2']);
    assert.deepEqual(await issuesInVersionAsUser('x'), []);
    assert.deepEqual(await issuesInProjectAsUser('bad key'), []);
    assert.equal(await getIssueAsUser('nope'), null);
    assert.ok(calls.every((call) => call.identity === 'user'));
    assert.match(decodeURIComponent(calls[2].path), /jql=fixVersion = 10/);
    assert.match(decodeURIComponent(calls[3].path), /jql=project = PAY ORDER BY updated DESC/);
  });
});

test('background reads: remote links, blocker history and incident search run as the app', async () => {
  await withFakeApi((path) => {
    if (path.endsWith('/remotelink')) return reply(200, [{ object: { url: 'https://s/wiki/pages/5', title: 'Spec' } }, { object: {} }]);
    if (path.startsWith('/rest/api/3/search/jql')) return reply(200, { issues: [{ key: 'OPS-1' }] });
    if (path.includes('PAY-404')) return reply(404, {});
    return reply(200, { key: 'PAY-9', changelog: { histories: [] } });
  }, async (calls) => {
    assert.deepEqual(await getRemoteLinksAsApp('PAY-1'), [{ url: 'https://s/wiki/pages/5', title: 'Spec' }]);
    assert.deepEqual(await getRemoteLinksAsApp('bad'), []);
    assert.equal((await getBlockerHistory('PAY-9')).key, 'PAY-9');
    assert.equal(await getBlockerHistory('PAY-404'), null);
    assert.deepEqual((await searchAsApp('project = OPS')).map((issue) => issue.key), ['OPS-1']);
    assert.ok(calls.every((call) => call.identity === 'app'));
  });
});

test('a failed call carries its status; an empty body reads as {}', async () => {
  await assert.rejects(readJson(reply(500, 'down'), 'X'), (error) => error.status === 500 && /X failed \(500\)/.test(error.message));
  assert.deepEqual(await readJson({ ok: true, status: 204, text: async () => '' }, 'X'), {});
});

test('a Confluence page read builds its link and version; a hidden page reads as null', async () => {
  await withFakeApi((path) => (path.includes('/404') ? reply(404, {}) : reply(200, { id: 5, title: 'Payments API', version: { number: 8, createdAt: '2026-12-10T10:00:00Z' }, _links: { base: 'https://s.atlassian.net/wiki/', webui: '/spaces/ENG/pages/5' } })), async (calls) => {
    assert.deepEqual(await getPage('5'), { id: '5', title: 'Payments API', version: 8, versionAt: '2026-12-10T10:00:00Z', url: 'https://s.atlassian.net/wiki/spaces/ENG/pages/5', base: 'https://s.atlassian.net/wiki' });
    assert.equal(await getPage('404'), null);
    assert.equal(await getPage('abc'), null);
    assert.equal(calls[0].path, '/wiki/api/v2/pages/5?include-version=true');
  });
});

test('a valid but malformed snapshot is refused with 400 and nothing is stored', async () => {
  const secret = 'f'.repeat(64);
  const now = () => Date.parse('2026-12-10T10:00:00Z');
  const { body, headers } = signMessage(secret, { type: 'pr-snapshot', pr: { id: 'x' } }, now);
  const request = { method: 'POST', body, headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), [value]])) };
  const response = await handleBitbucketInbound(request, { getSecret: async () => secret, now, processSnapshot: async () => { throw new Error('The snapshot has no pull request identity.'); } });
  assert.equal(response.statusCode, 400);
  assert.match(JSON.parse(response.body).error, /no pull request identity/);
});
