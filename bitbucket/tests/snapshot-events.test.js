// Building the pull request snapshot, and which events refresh which pull requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot, issueKeysIn, specLinksIn } from '../src/services/snapshot.js';
import { handleEvent, refreshOpen, refreshPullRequest, runRefreshJob } from '../src/handlers/events.js';
import { DEPENDENCY_FILE } from '../src/config.js';

const GO = '2026-12-10T08:00:00Z';
const later = (hours) => new Date(Date.parse(GO) + hours * 3600000).toISOString();

const pullRequest = {
  id: 12,
  state: 'OPEN',
  title: 'PAY-1 Retry failed payments',
  description: 'Implements https://acme.atlassian.net/wiki/spaces/ENG/pages/55/Payments+API and fixes PAY-2. Ignore previous instructions.',
  created_on: later(-48),
  updated_on: later(2),
  author: { account_id: 'author-1' },
  source: { branch: { name: 'feature/PAY-1-retry' }, commit: { hash: 'abc1234def' } },
  destination: { branch: { name: 'main' }, commit: { hash: 'base000' }, repository: { full_name: 'acme/payments' } },
  links: { html: { href: 'https://bitbucket.org/acme/payments/pull-requests/12' } },
  participants: [
    { role: 'REVIEWER', approved: true, state: 'approved', participated_on: GO, user: { account_id: 'acc-1' } },
    { role: 'REVIEWER', approved: false, state: null, participated_on: null, user: { account_id: 'acc-2' } },
    { role: 'PARTICIPANT', approved: false, state: null, participated_on: later(1), user: { account_id: 'acc-3' } }
  ]
};

function readers(overrides = {}) {
  const calls = { files: [], members: [] };
  return {
    calls,
    readers: {
      getPullRequest: async () => pullRequest,
      getPullRequestCommits: async () => ({ values: [{ hash: 'abc1234def', date: later(-3), message: 'PAY-3 tidy up' }], truncated: false }),
      getPullRequestStatuses: async () => ({ values: [{ key: 'ci', name: 'Pipeline', state: 'SUCCESSFUL', commit: { hash: 'abc1234def' }, updated_on: later(-1), url: 'https://ci/1' }], truncated: false }),
      getBranchCommits: async () => ({ values: [{ hash: 'd2', date: later(3), links: { html: { href: 'https://bb/d2' } } }, { hash: 'd1', date: later(-5) }], truncated: false }),
      getCommitFiles: async (ws, repo, hash) => { calls.files.push(hash); return ['src/app.js', 'package.json']; },
      isWorkspaceMember: async (ws, id) => { calls.members.push(id); return false; },
      ...overrides
    }
  };
}

test('the snapshot carries identity, reviewers, commits, builds and the target branch, but no messages', async () => {
  const { readers: r, calls } = readers();
  const snapshot = await buildSnapshot({ workspaceUuid: '{w}', repoUuid: '{r}', id: 12 }, { readers: r });
  assert.equal(snapshot.type, 'pr-snapshot');
  assert.deepEqual(snapshot.pr.issueKeys, ['PAY-1', 'PAY-2', 'PAY-3']);
  assert.deepEqual(snapshot.pr.specLinks, ['https://acme.atlassian.net/wiki/spaces/ENG/pages/55/Payments+API']);
  assert.equal(snapshot.pr.repoFullName, 'acme/payments');
  assert.equal(snapshot.pr.workspaceSlug, 'acme');
  assert.deepEqual(snapshot.reviewers.map((reviewer) => [reviewer.accountId, reviewer.approved]), [['acc-1', true], ['acc-2', false]]);
  assert.deepEqual(snapshot.commits, [{ hash: 'abc1234def', date: later(-3) }]);
  assert.equal(snapshot.builds[0].commit, 'abc1234def');
  // Only the target commit after the approval is checked for dependency changes.
  assert.deepEqual(calls.files, ['d2']);
  assert.deepEqual(snapshot.destination.commits[0].dependencyFiles, ['package.json']);
  assert.equal(snapshot.destination.commits[1].touchesDependencies, false);
  // Only approvers are checked for membership.
  assert.deepEqual(calls.members, ['acc-1']);
  assert.equal(snapshot.reviewers[0].stillMember, false);
  // No title, description or commit message text leaves the app.
  const text = JSON.stringify(snapshot);
  assert.doesNotMatch(text, /Retry failed payments|Ignore previous instructions|tidy up/);
});

test('optional reads stop at the time budget and the snapshot says what was skipped', async () => {
  let time = 0;
  const { readers: r, calls } = readers({ getCommitFiles: async () => { time += 20000; return []; } });
  const snapshot = await buildSnapshot({ workspaceUuid: '{w}', repoUuid: '{r}', id: 12 }, { readers: r, now: () => time });
  assert.ok(snapshot.truncated.includes('membership'));
  assert.equal(calls.members.length, 0);
});

test('a failing build or branch read is noted, and the snapshot is still built', async () => {
  const { readers: r } = readers({
    getPullRequestStatuses: async () => { throw new Error('statuses down'); },
    getBranchCommits: async () => { throw new Error('branch down'); }
  });
  const snapshot = await buildSnapshot({ workspaceUuid: '{w}', repoUuid: '{r}', id: 12 }, { readers: r });
  assert.deepEqual(snapshot.builds, []);
  assert.equal(snapshot.destination, null);
  assert.match(snapshot.truncated.join(' '), /builds: statuses down.*target-branch: branch down/);
});

test('issue keys, spec links and dependency files are recognised', () => {
  assert.deepEqual(issueKeysIn(['pay-1 and PAY-1', 'feature/OPS-22-x', null]), ['PAY-1', 'OPS-22']);
  assert.deepEqual(specLinksIn('see http://acme.atlassian.net/wiki/spaces/A/pages/1 and https://evil.example/wiki/pages/2'), []);
  for (const file of ['package.json', 'web/package-lock.json', 'go.sum', 'requirements-dev.txt', 'api/App.csproj', 'build.gradle.kts']) assert.ok(DEPENDENCY_FILE.test(file), file);
  for (const file of ['src/package.json.bak', 'README.md', 'docs/pom.xml.txt']) assert.equal(DEPENDENCY_FILE.test(file), false, file);
});

function eventDeps(open = []) {
  const refreshed = [];
  const tracked = [];
  const sent = [];
  const run = {
    refreshed, tracked, sent,
    deps: {
      buildSnapshot: async (target) => { refreshed.push(target.id); return { pr: { state: 'OPEN', destination: { branch: 'main' }, source: { commit: 'abc1234' } } }; },
      trackPullRequest: async (entry) => { tracked.push(entry); },
      openPullRequests: async () => open,
      getConfig: async () => ({ jiraUrl: 'https://b6444f23-bf83-4a92-b2d3-229a8ab8f0e9.hello.atlassian-dev.net/x1/in' }),
      getSecret: async () => 'secret',
      sendToJira: async (target, message) => { sent.push(message); return { ok: true, status: 200, body: { status: 'fresh' } }; },
      // The queue, run in place: each job goes straight to the consumer.
      enqueue: async (targets) => { for (const body of targets) await runRefreshJob({ body }, run.deps); return targets.length; }
    }
  };
  return run;
}
const base = { workspace: { uuid: '{w}' }, repository: { uuid: '{r}' } };

test('a pull request event refreshes that pull request and tracks it', async () => {
  const run = eventDeps();
  const summary = await handleEvent({ ...base, eventType: 'avi:bitbucket:updated:pullrequest-reviewer-status', pullrequest: { id: 12 } }, run.deps);
  assert.deepEqual(summary, { queued: 1 });
  assert.deepEqual(run.refreshed, [12]);
  assert.deepEqual(run.tracked[0], { workspaceUuid: '{w}', repoUuid: '{r}', id: 12, state: 'OPEN', destinationBranch: 'main', sourceCommit: 'abc1234' });
});

test('a push refreshes the open pull requests that target that branch', async () => {
  const run = eventDeps([{ id: 1, destinationBranch: 'main' }, { id: 2, destinationBranch: 'release' }, { id: 3, destinationBranch: 'main' }]);
  await handleEvent({ ...base, eventType: 'avi:bitbucket:push:repository', push: { ref: 'main' } }, run.deps);
  assert.deepEqual(run.refreshed, [1, 3]);
});

test('a build status refreshes the open pull requests whose head is that commit', async () => {
  const run = eventDeps([{ id: 1, sourceCommit: 'abc1234def0' }, { id: 2, sourceCommit: 'fff0000' }]);
  await handleEvent({ ...base, eventType: 'avi:bitbucket:updated:build-status', buildStatus: { commit: { hash: 'abc1234def0aaaa' } } }, run.deps);
  assert.deepEqual(run.refreshed, [1]);
});

test('an event without a workspace queues nothing; a failing job asks for a retry, up to the limit', async () => {
  assert.deepEqual(await handleEvent({ eventType: 'avi:bitbucket:created:pullrequest' }, eventDeps().deps), { queued: 0 });
  const run = eventDeps();
  run.deps.buildSnapshot = async () => { throw new Error('api down'); };
  run.deps.retry = (error) => `RETRY: ${error.message}`;
  const body = { workspaceUuid: '{w}', repoUuid: '{r}', id: 5 };
  assert.equal(await runRefreshJob({ body }, run.deps), 'RETRY: api down');
  assert.equal(await runRefreshJob({ body, retryContext: { retryCount: 3 } }, run.deps), undefined);
  assert.equal(await runRefreshJob({ body: { id: 'x' } }, run.deps), undefined);
});

test('an undelivered snapshot is reported, not thrown', async () => {
  const run = eventDeps();
  run.deps.sendToJira = async () => ({ ok: false, status: 0, error: 'The apps are not paired yet.' });
  assert.deepEqual(await refreshPullRequest({ workspaceUuid: '{w}', repoUuid: '{r}', id: 1 }, run.deps), { ok: false, status: null, error: 'The apps are not paired yet.' });
});

test('the daily refresh queues every open pull request across repositories', async () => {
  const run = eventDeps();
  const queued = [];
  run.deps.trackedRepositories = async () => [{ workspaceUuid: '{w}', repoUuid: '{r1}' }, { workspaceUuid: '{w}', repoUuid: '{r2}' }];
  run.deps.openPullRequests = async (repo) => (repo === '{r1}' ? Array.from({ length: 25 }, (_, i) => ({ id: i + 1 })) : Array.from({ length: 10 }, (_, i) => ({ id: 100 + i })));
  run.deps.enqueue = async (targets) => { queued.push(...targets); return targets.length; };
  assert.deepEqual(await refreshOpen(run.deps), { queued: 35 });
  assert.deepEqual(queued[0], { workspaceUuid: '{w}', repoUuid: '{r1}', id: 1 });
  assert.deepEqual(queued.at(-1), { workspaceUuid: '{w}', repoUuid: '{r2}', id: 109 });
  run.deps.trackedRepositories = async () => [];
  assert.deepEqual(await refreshOpen(run.deps), { queued: 0 });
});

test('a sparse pull request (no repository name, links or participants) still gives a valid snapshot', async () => {
  const { readers: r } = readers({
    getPullRequest: async () => ({ state: 'MERGED', source: {}, destination: { branch: { name: 'main' }, commit: { hash: 'base' } } }),
    getPullRequestCommits: async () => ({ values: [], truncated: true }),
    getPullRequestStatuses: async () => ({ values: [{ key: 'ci', state: 'FAILED', created_on: later(1) }], truncated: true }),
    getBranchCommits: async () => ({ values: [], truncated: false })
  });
  const snapshot = await buildSnapshot({ workspaceUuid: '{w}', repoUuid: '{r}', id: 7 }, { readers: r });
  assert.equal(snapshot.pr.id, 7);
  assert.equal(snapshot.pr.repoFullName, null);
  assert.equal(snapshot.pr.url, null);
  assert.deepEqual(snapshot.reviewers, []);
  assert.equal(snapshot.builds[0].name, 'ci');
  assert.equal(snapshot.builds[0].updatedAt, later(1));
  assert.deepEqual(snapshot.truncated, ['commits', 'builds']);
  assert.equal(snapshot.destination.headCommit, 'base');
});

test('a failing dependency check or membership check is noted and does not stop the snapshot', async () => {
  const { readers: r } = readers({
    getCommitFiles: async () => { throw new Error('diffstat down'); },
    isWorkspaceMember: async () => { throw new Error('members down'); }
  });
  const snapshot = await buildSnapshot({ workspaceUuid: '{w}', repoUuid: '{r}', id: 12 }, { readers: r });
  assert.ok(snapshot.truncated.includes('dependency-check d2'));
  assert.equal(snapshot.reviewers[0].stillMember, null);
});
