// Jira and Confluence evidence for the go moment: blockers, specs, incidents, postmortems,
// approver availability, and what happens when a source fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gatherEvidence } from '../src/services/evidence.js';

const GO = new Date('2026-12-10T08:00:00Z');
const at = (hours) => new Date(GO.getTime() + hours * 3600000).toISOString();

const snapshot = {
  pr: { repoSlug: 'payments', issueKeys: ['PAY-1'], specLinks: ['https://s.atlassian.net/wiki/spaces/ENG/pages/77/Checkout'] },
  reviewers: [{ accountId: 'acc-1', approved: true, stillMember: true }, { accountId: 'acc-2', approved: false }]
};

/** An issue PAY-1 blocked by PAY-9, with a blocker link added after the go. */
const payIssue = {
  key: 'PAY-1',
  self: 'https://s.atlassian.net/rest/api/3/issue/1',
  fields: { summary: 'Retry', project: { key: 'PAY' }, issuelinks: [{ type: { inward: 'is blocked by' }, inwardIssue: { key: 'PAY-9' } }] },
  changelog: { histories: [{ created: at(3), items: [{ field: 'Link', toString: 'This issue is blocked by OPS-2' }] }] }
};

function ctx(overrides = {}) {
  return {
    getIssueAsApp: async (key) => (key === 'PAY-1' ? payIssue : null),
    getBlockerHistory: async () => ({ changelog: { histories: [{ created: at(5), items: [{ field: 'resolution', fromString: 'Done', toString: null }, { field: 'status', fromString: 'Done', toString: 'In Progress' }] }] } }),
    getRemoteLinksAsApp: async () => [{ url: 'https://s.atlassian.net/wiki/spaces/ENG/pages/55/Payments+API', title: 'Payments API' }],
    getPage: async (id) => ({ id, title: id === '55' ? 'Payments API' : 'Checkout', version: 8, versionAt: at(20), url: `https://s.atlassian.net/wiki/p/${id}`, base: 'https://s.atlassian.net/wiki' }),
    getPageVersions: async () => [
      { number: 8, createdAt: at(20) }, { number: 7, createdAt: at(-1) }, { number: 6, createdAt: at(-30) }, { number: 5, createdAt: at(-60) }, { number: 4, createdAt: at(-300) }
    ],
    searchAsApp: async () => [
      { key: 'OPS-7', self: 'https://s.atlassian.net/rest/api/3/issue/7', fields: { created: at(4) } },
      { key: 'OPS-3', self: 'https://s.atlassian.net/rest/api/3/issue/3', fields: { created: at(-48) } }
    ],
    findPostmortems: async () => [{ id: '9', title: 'Checkout outage', createdAt: at(6), url: 'https://s/wiki/9' }, { id: '8', title: 'Old', createdAt: at(-10), url: null }],
    isAccountActive: async () => true,
    ...overrides
  };
}

test('blockers added and reopened after the approval are found from the changelogs', async () => {
  const evidence = await gatherEvidence(snapshot, GO, ctx());
  assert.deepEqual(evidence.linkedIssues, ['PAY-1']);
  const [issue] = evidence.issues;
  assert.deepEqual(issue.blockersAdded, [{ key: 'OPS-2', at: at(3), url: 'https://s.atlassian.net/browse/OPS-2' }]);
  assert.deepEqual(issue.blockersReopened, [{ key: 'PAY-9', url: 'https://s.atlassian.net/browse/PAY-9', at: at(5), from: 'Done', to: 'In Progress' }]);
});

test('specs from Jira remote links and the PR description, with the version current at approval', async () => {
  const evidence = await gatherEvidence(snapshot, GO, ctx());
  const spec = evidence.specs.find((entry) => entry.pageId === '55');
  assert.equal(evidence.specs.length, 2);
  assert.equal(spec.versionAtGo, 7);
  assert.equal(spec.currentVersion, 8);
  assert.equal(spec.editsBeforeGo7d, 3);
  assert.equal(spec.compareUrl, 'https://s.atlassian.net/wiki/pages/diffpagesbyversion.action?pageId=55&selectedPageVersions=7&selectedPageVersions=8');
});

test('incidents after the approval are listed; those in the week before count as history', async () => {
  const evidence = await gatherEvidence(snapshot, GO, ctx());
  assert.deepEqual(evidence.incidents, [{ key: 'OPS-7', createdAt: at(4), url: 'https://s.atlassian.net/browse/OPS-7' }]);
  assert.equal(evidence.incidentsBeforeGo7d, 1);
  assert.deepEqual(evidence.postmortems.map((page) => page.title), ['Checkout outage']);
});

test('a site without an Incident issue type falls back to incident labels', async () => {
  const queries = [];
  const evidence = await gatherEvidence(snapshot, GO, ctx({
    searchAsApp: async (jql) => {
      queries.push(jql);
      if (queries.length === 1) throw Object.assign(new Error('Jira incident search failed (400)'), { status: 400 });
      return [];
    }
  }));
  assert.match(queries[0], /issuetype in \("Incident"\) OR labels in \(incident,postmortem\)/);
  assert.match(queries[1], /^project in \(PAY\) AND labels in \(incident,postmortem\) AND created >= "2026\/12\/03 08:00"/);
  assert.equal(evidence.unavailable.length, 0);
});

test('approver availability: only approvers are checked', async () => {
  const checked = [];
  const evidence = await gatherEvidence(snapshot, GO, ctx({ isAccountActive: async (id) => { checked.push(id); return false; } }));
  assert.deepEqual(checked, ['acc-1']);
  assert.deepEqual(evidence.approvers, [{ accountId: 'acc-1', stillMember: true, jiraActive: false }]);
});

test('a failing source becomes an evidence limit; the others still run', async () => {
  const evidence = await gatherEvidence(snapshot, GO, ctx({
    getPage: async () => { throw new Error('Confluence is not linked'); },
    searchAsApp: async () => { throw Object.assign(new Error('Jira down'), { status: 500 }); }
  }));
  const signals = evidence.unavailable.map((entry) => entry.signal);
  assert.ok(signals.includes('specs'));
  assert.ok(signals.includes('incidents'));
  assert.equal(evidence.issues.length, 1);
  assert.equal(evidence.postmortems.length, 1);
});

test('a pull request without Jira keys says blockers and incidents could not be linked', async () => {
  const evidence = await gatherEvidence({ pr: { issueKeys: [], specLinks: [] }, reviewers: [] }, GO, ctx());
  assert.deepEqual(evidence.unavailable.map((entry) => entry.signal).sort(), ['blockers', 'incidents']);
});

test('every failing read is named under its signal: issues, blockers, remote links, versions, postmortems, accounts', async () => {
  const evidence = await gatherEvidence(snapshot, GO, ctx({
    getBlockerHistory: async () => { throw new Error('blocker down'); },
    getRemoteLinksAsApp: async () => { throw new Error('links down'); },
    getPageVersions: async () => { throw new Error('versions down'); },
    findPostmortems: async () => { throw new Error('cql down'); },
    isAccountActive: async () => { throw new Error('user down'); }
  }));
  const reasons = evidence.unavailable.map((entry) => `${entry.signal}: ${entry.reason}`).join('\n');
  assert.match(reasons, /blockers: Blocker PAY-9 could not be read: blocker down/);
  assert.match(reasons, /specs: Remote links of PAY-1 could not be read: links down/);
  assert.match(reasons, /specs: Spec page 77 could not be read: versions down/);
  assert.match(reasons, /incidents: Postmortem search \(Confluence\) could not be read: cql down/);
  assert.match(reasons, /availability: An approver's account status could not be read: user down/);
  assert.deepEqual(evidence.approvers, [{ accountId: 'acc-1', stillMember: true, jiraActive: null }]);

  const noIssue = await gatherEvidence(snapshot, GO, ctx({ getIssueAsApp: async () => { throw new Error('jira down'); } }));
  assert.match(noIssue.unavailable[0].reason, /Issue PAY-1 could not be read: jira down/);
  const both400 = await gatherEvidence(snapshot, GO, ctx({ searchAsApp: async () => { throw Object.assign(new Error('bad jql'), { status: 400 }); } }));
  assert.ok(both400.unavailable.some((entry) => entry.signal === 'incidents'));
});
