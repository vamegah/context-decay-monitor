// The pipeline end to end with fakes: snapshot in, result stored, state synced, notice posted once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanSnapshot, evaluateRecord, processSnapshot, recomputeOpen } from '../src/services/pipeline.js';
import { handleBitbucketInbound } from '../src/handlers/inbound.js';
import { MESSAGE_TYPES, signMessage } from '../src/shared/protocol.js';

const GO = new Date('2026-12-10T08:00:00Z');
const at = (hours) => new Date(GO.getTime() + hours * 3600000).toISOString();

function message(extra = {}) {
  return {
    type: MESSAGE_TYPES.PR_SNAPSHOT,
    pr: { workspaceUuid: '{w}', workspaceSlug: 'acme', repoUuid: '{r}', repoSlug: 'pay', repoFullName: 'acme/pay', id: 12, state: 'OPEN', url: 'https://bitbucket.org/acme/pay/pull-requests/12', issueKeys: ['PAY-1'], source: { branch: 'PAY-1-x', commit: 'abc1234' }, destination: { branch: 'main' } },
    reviewers: [{ accountId: 'acc-1', approved: true, state: 'approved', participatedAt: at(0) }],
    commits: [{ hash: 'abc1234', date: at(-1) }],
    builds: [{ key: 'ci', state: 'SUCCESSFUL', commit: 'abc1234', updatedAt: at(-0.5) }],
    destination: { headCommit: 'd', commits: [] },
    ...extra
  };
}

function deps(now, overrides = {}) {
  const saved = [];
  const comments = [];
  const sent = [];
  const records = new Map();
  return {
    saved, comments, sent, records,
    deps: {
      now: () => new Date(now),
      getConfig: async () => ({ baseHalfLifeHours: 72, bitbucketUrl: 'https://f9df384d-03a5-4485-8242-12ece475edb6.hello.atlassian-dev.net/x1/abc' }),
      getSecret: async () => 'secret',
      getRecord: async (key) => records.get(key) || null,
      saveRecord: async (record) => { saved.push(record); records.set(record.key, structuredClone(record)); },
      gatherEvidence: async () => ({ linkedIssues: ['PAY-1'], issues: [], specs: [{ pageId: '5', title: 'Payments API', versionAtGo: 7, currentVersion: 8, currentAt: at(20), url: 'https://s/wiki/5' }], incidents: [], postmortems: [], approvers: [], unavailable: [] }),
      addComment: async (key, adf) => { comments.push({ key, adf }); },
      sendToBitbucket: async (target, msg) => { sent.push(msg); return { ok: true, status: 200, body: { ok: true } }; },
      nextOpenBatch: async () => [...records.keys()],
      ...overrides
    }
  };
}

test('a snapshot is stored, computed, synced to Bitbucket, and the expiry noticed in Jira and Bitbucket', async () => {
  const run = deps(at(24));
  const record = await processSnapshot(message(), run.deps);
  // UUID braces are dropped: Forge storage refuses them in keys.
  assert.equal(record.key, 'pr:w:r:12');
  assert.equal(record.result.status, 'expired');
  assert.equal(record.result.invalidations[0].code, 'SPEC_UPDATED');
  assert.deepEqual(run.sent.map((msg) => msg.type), ['pr-state', 'pr-note']);
  assert.equal(run.sent[0].state.status, 'expired');
  assert.match(run.sent[1].markdown, /spec "Payments API" version 7, which was updated 4 hours ago/);
  assert.deepEqual(run.comments.map((entry) => entry.key), ['PAY-1']);
  assert.deepEqual(record.notices.jiraIssues, ['PAY-1']);
  assert.equal(record.notices.bitbucketNote, true);
});

test('the same expiry is noticed only once; the hourly recompute does not repeat it', async () => {
  const run = deps(at(24));
  await processSnapshot(message(), run.deps);
  await recomputeOpen(run.deps);
  await processSnapshot(message(), run.deps);
  assert.equal(run.comments.length, 1);
  assert.equal(run.sent.filter((msg) => msg.type === 'pr-note').length, 1);
});

test('a fresh pull request is synced but not noticed; Bitbucket being down does not stop the pipeline', async () => {
  const run = deps(at(2), {
    gatherEvidence: async () => ({ linkedIssues: ['PAY-1'], issues: [], specs: [], incidents: [], postmortems: [], approvers: [], unavailable: [] }),
    sendToBitbucket: async () => ({ ok: false, status: 0, error: 'The Bitbucket app could not be reached.' })
  });
  const record = await processSnapshot(message(), run.deps);
  assert.equal(record.result.status, 'fresh');
  assert.equal(run.comments.length, 0);
  assert.deepEqual(record.lastSync.ok, false);
  assert.equal(run.saved.length, 1);
});

test('a failing Jira comment is recorded and does not stop the Bitbucket note', async () => {
  const run = deps(at(24), { addComment: async () => { throw new Error('Jira comment on PAY-1 failed (403)'); } });
  const record = await processSnapshot(message(), run.deps);
  assert.deepEqual(record.notices.jiraIssues, []);
  assert.match(record.notices.errors[0], /PAY-1: Jira comment on PAY-1 failed \(403\)/);
  assert.equal(record.notices.bitbucketNote, true);
});

test('no evidence is gathered for a closed or unapproved pull request', async () => {
  let gathered = 0;
  const run = deps(at(2), { gatherEvidence: async () => { gathered += 1; return {}; } });
  await processSnapshot(message({ reviewers: [] }), run.deps);
  await processSnapshot(message({ pr: { ...message().pr, state: 'MERGED' } }), run.deps);
  assert.equal(gathered, 0);
});

test('cleanSnapshot drops unknown fields, bounds lists and refuses a message without identity', () => {
  const clean = cleanSnapshot(message({ commits: Array.from({ length: 150 }, (_, i) => ({ hash: `h${i}`, date: at(-i), message: 'secret text' })), evil: 'x' }));
  assert.equal(clean.commits.length, 100);
  assert.equal('message' in clean.commits[0], false);
  assert.equal('evil' in clean, false);
  const badUrl = cleanSnapshot(message({ pr: { ...message().pr, url: 'javascript:alert(1)', issueKeys: ['PAY-1', 'not a key'] } }));
  assert.equal(badUrl.pr.url, null);
  assert.deepEqual(badUrl.pr.issueKeys, ['PAY-1']);
  assert.throws(() => cleanSnapshot({ pr: { id: 1 } }), /no pull request identity/);
});

test('evaluateRecord keeps the issue keys when Jira could not confirm any', async () => {
  const run = deps(at(2), { gatherEvidence: async () => ({ linkedIssues: [], unavailable: [] }) });
  const record = await evaluateRecord({ key: 'pr:{w}:{r}:12', pr: cleanSnapshot(message()).pr, snapshot: cleanSnapshot(message()), issueKeys: ['PAY-1'], notices: {} }, run.deps);
  assert.deepEqual(record.issueKeys, ['PAY-1']);
});

test('the inbound web trigger refuses unsigned requests, answers a ping, and processes a snapshot', async () => {
  const secret = 'f'.repeat(64);
  const now = () => Date.parse('2026-12-10T10:00:00Z');
  const toRequest = ({ body, headers }) => ({ method: 'POST', body, headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), [value]])) });
  let processed = null;
  const hooks = { getSecret: async () => secret, now, processSnapshot: async (msg) => { processed = msg; return { result: { status: 'fresh' } }; } };

  const unsigned = await handleBitbucketInbound({ method: 'POST', body: '{}', headers: {} }, hooks);
  assert.equal(unsigned.statusCode, 401);
  assert.equal(processed, null);

  const ping = await handleBitbucketInbound(toRequest(signMessage(secret, { type: 'ping' }, now)), hooks);
  assert.equal(ping.statusCode, 200);
  assert.equal(JSON.parse(ping.body).app, 'context-decay-jira');

  const note = await handleBitbucketInbound(toRequest(signMessage(secret, { type: 'pr-note' }, now)), hooks);
  assert.equal(note.statusCode, 400);

  const ok = await handleBitbucketInbound(toRequest(signMessage(secret, message(), now)), hooks);
  assert.equal(ok.statusCode, 200);
  assert.equal(JSON.parse(ok.body).status, 'fresh');
  assert.equal(processed.pr.id, 12);

  assert.equal((await handleBitbucketInbound({ method: 'GET' }, hooks)).statusCode, 405);
});
