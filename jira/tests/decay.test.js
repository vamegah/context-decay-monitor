// The half-life model: go moment, decay, factors, every invalidation, statuses and coverage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ago, computeContext, expirySignature, findGo, formatHours } from '../src/domain/decay.js';

const H = 3600000;
const GO = new Date('2026-12-10T08:00:00Z');
const at = (hours) => new Date(GO.getTime() + hours * H).toISOString();

/** A snapshot approved at GO by two reviewers, head commit abc1234, CI green, quiet target. */
function snapshot(extra = {}) {
  return {
    pr: { id: 12, state: 'OPEN', url: 'https://bitbucket.org/acme/pay/pull-requests/12', source: { branch: 'PAY-1-retry', commit: 'abc1234def' }, destination: { branch: 'main' } },
    reviewers: [
      { accountId: 'acc-1', approved: true, state: 'approved', participatedAt: at(-2) },
      { accountId: 'acc-2', approved: true, state: 'approved', participatedAt: at(0) }
    ],
    commits: [{ hash: 'abc1234def', date: at(-5) }],
    builds: [{ key: 'ci', name: 'Pipeline', state: 'SUCCESSFUL', commit: 'abc1234def', updatedAt: at(-1) }],
    destination: { headCommit: 'f00', commits: [] },
    ...extra
  };
}
const full = { unavailable: [], specs: [], issues: [], incidents: [], postmortems: [], approvers: [] };

test('the go moment is the last current approval', () => {
  const { goAt, approvers } = findGo(snapshot());
  assert.equal(goAt.toISOString(), GO.toISOString());
  assert.deepEqual(approvers.map((entry) => entry.accountId), ['acc-1', 'acc-2']);
  assert.equal(findGo(snapshot({ reviewers: [{ accountId: 'x', approved: false, participatedAt: at(0) }] })).goAt, null);
});

test('freshness halves every half-life: fresh, decaying, then expired at one half-life', () => {
  const fresh = computeContext(snapshot(), full, { now: new Date(at(10)) });
  assert.equal(fresh.status, 'fresh');
  assert.equal(fresh.halfLifeHours, 72);
  assert.equal(fresh.hoursLeft, 62);
  assert.equal(fresh.freshness, Math.round(Math.pow(0.5, 10 / 72) * 1000) / 1000);

  assert.equal(computeContext(snapshot(), full, { now: new Date(at(40)) }).status, 'decaying');
  const expired = computeContext(snapshot(), full, { now: new Date(at(72)) });
  assert.equal(expired.status, 'expired');
  assert.equal(expired.hoursLeft, 0);
  assert.match(expired.summary, /the approval is 3 days old, past its 3 days half-life/);
  assert.equal(expirySignature(expired), `HALF_LIFE@${at(72)}`);
});

test('the base half-life comes from the settings', () => {
  assert.equal(computeContext(snapshot(), full, { now: new Date(at(1)), baseHalfLifeHours: 24 }).halfLifeHours, 24);
});

test('a commit after the approval expires the context at once', () => {
  const result = computeContext(snapshot({ commits: [{ hash: 'abc1234def', date: at(-5) }, { hash: '9999999aaa', date: at(3) }] }), full, { now: new Date(at(4)) });
  assert.equal(result.status, 'expired');
  assert.equal(result.freshness, 0);
  assert.equal(result.invalidations[0].code, 'COMMITS_AFTER_APPROVAL');
  assert.match(result.invalidations[0].text, /1 newer commit since \(latest 9999999, 1 hour ago\)/);
});

test('changes requested after the approval expire the context', () => {
  const reviewers = [...snapshot().reviewers, { accountId: 'acc-3', approved: false, state: 'changes_requested', participatedAt: at(2) }];
  const result = computeContext(snapshot({ reviewers }), full, { now: new Date(at(3)) });
  assert.deepEqual(result.invalidations.map((entry) => entry.code), ['CHANGES_REQUESTED']);
});

test('a spec edited after the approval expires it, in the words of the requirement', () => {
  const specs = [{ pageId: '5', title: 'Payments API', versionAtGo: 7, currentVersion: 8, currentAt: at(20), url: 'https://s.atlassian.net/wiki/x', compareUrl: 'https://s.atlassian.net/wiki/diff', editsBeforeGo7d: 1 }];
  const result = computeContext(snapshot(), { ...full, specs }, { now: new Date(at(24)) });
  assert.equal(result.invalidations[0].code, 'SPEC_UPDATED');
  assert.equal(result.invalidations[0].text, 'This approval was based on spec "Payments API" version 7, which was updated 4 hours ago (now version 8). Re-validate before merge.');
  assert.equal(result.invalidations[0].url, 'https://s.atlassian.net/wiki/diff');
  // Edited before the approval only: not an invalidation.
  const before = [{ ...specs[0], currentVersion: 7, currentAt: at(-3) }];
  assert.equal(computeContext(snapshot(), { ...full, specs: before }, { now: new Date(at(24)) }).invalidations.length, 0);
});

test('a failed build on the head commit after the approval expires it; on another commit it does not', () => {
  const failed = [{ key: 'ci', name: 'Pipeline', state: 'FAILED', commit: 'abc1234', updatedAt: at(2), url: 'https://ci/1' }];
  assert.equal(computeContext(snapshot({ builds: failed }), full, { now: new Date(at(3)) }).invalidations[0].code, 'CI_FAILED');
  const elsewhere = [{ ...failed[0], commit: '0000000' }];
  assert.equal(computeContext(snapshot({ builds: elsewhere }), full, { now: new Date(at(3)) }).invalidations.length, 0);
});

test('a reopened or new blocker after the approval expires it', () => {
  const issues = [{ key: 'PAY-1', blockersReopened: [{ key: 'PAY-9', at: at(5), from: 'Done', to: 'In Progress', url: 'https://s/browse/PAY-9' }], blockersAdded: [{ key: 'OPS-2', at: at(6) }, { key: 'OPS-1', at: at(-6) }] }];
  const codes = computeContext(snapshot(), { ...full, issues }, { now: new Date(at(7)) }).invalidations.map((entry) => entry.code);
  assert.deepEqual(codes, ['BLOCKER_ADDED', 'BLOCKER_REOPENED']);
});

test('dependency changes on the target branch after the approval expire it, naming the files', () => {
  const destination = { headCommit: 'd2', commits: [{ hash: 'd2', date: at(2), touchesDependencies: true, dependencyFiles: ['package.json', 'package-lock.json'] }, { hash: 'd1', date: at(-1), touchesDependencies: true, dependencyFiles: ['go.mod'] }] };
  const result = computeContext(snapshot({ destination }), full, { now: new Date(at(3)) });
  assert.equal(result.invalidations[0].code, 'DEPENDENCIES_CHANGED');
  assert.match(result.invalidations[0].text, /Dependencies changed on main after the approval \(1 commit: package\.json, package-lock\.json\)/);
});

test('an approver who left the workspace or was deactivated expires it; other people do not', () => {
  const left = computeContext(snapshot(), { ...full, approvers: [{ accountId: 'acc-1', stillMember: false, jiraActive: true }] }, { now: new Date(at(1)) });
  assert.match(left.invalidations[0].text, /no longer a member of the workspace/);
  const deactivated = computeContext(snapshot(), { ...full, approvers: [{ accountId: 'acc-2', stillMember: true, jiraActive: false }] }, { now: new Date(at(1)) });
  assert.match(deactivated.invalidations[0].text, /deactivated account/);
  const stranger = computeContext(snapshot(), { ...full, approvers: [{ accountId: 'zzz', stillMember: false }] }, { now: new Date(at(1)) });
  assert.equal(stranger.invalidations.length, 0);
});

test('a new incident or postmortem after the approval expires it', () => {
  const evidence = { ...full, incidents: [{ key: 'OPS-7', createdAt: at(4), url: 'https://s/browse/OPS-7' }], postmortems: [{ title: 'Checkout outage', createdAt: at(5), url: 'https://s/wiki/p' }] };
  const codes = computeContext(snapshot(), evidence, { now: new Date(at(6)) }).invalidations.map((entry) => entry.code);
  assert.deepEqual(codes, ['POSTMORTEM_PUBLISHED', 'INCIDENT_OPENED']);
});

test('factors shorten the half-life and each says how many hours it took off', () => {
  const destination = { headCommit: 'x', commits: Array.from({ length: 12 }, (_, i) => ({ hash: `c${i}`, date: at(1 + i), touchesDependencies: false })) };
  const evidence = { ...full, specs: [{ title: 'Payments API', versionAtGo: 3, currentVersion: 3, currentAt: at(-1), editsBeforeGo7d: 4 }], incidentsBeforeGo7d: 2 };
  const one = snapshot({ reviewers: [snapshot().reviewers[0]], destination });
  const result = computeContext(one, evidence, { now: new Date(at(20)) });
  assert.deepEqual(result.factors.map((factor) => factor.code), ['TARGET_VELOCITY', 'SPEC_CHURN', 'INCIDENT_HISTORY', 'SINGLE_APPROVER']);
  assert.equal(result.factors[0].hoursChange, -36);
  // 72 x 0.5 x 0.75 x 0.75 x 0.85 = 17.2
  assert.equal(result.halfLifeHours, 17.2);
});

test('the half-life never goes below the floor', () => {
  const destination = { headCommit: 'x', commits: Array.from({ length: 40 }, (_, i) => ({ hash: `c${i}`, date: at(0.1 * (i + 1)) })) };
  const result = computeContext(snapshot({ reviewers: [snapshot().reviewers[1]], destination }), { ...full, incidentsBeforeGo7d: 5 }, { now: new Date(at(5)), baseHalfLifeHours: 8 });
  assert.equal(result.halfLifeHours, 6);
});

test('no approval yet, and a closed pull request, are reported without a half-life', () => {
  const none = computeContext(snapshot({ reviewers: [] }), full, { now: new Date(at(1)) });
  assert.equal(none.status, 'no-go');
  assert.equal(none.halfLifeHours, null);
  const merged = computeContext(snapshot({ pr: { ...snapshot().pr, state: 'MERGED' } }), full, { now: new Date(at(1)) });
  assert.equal(merged.status, 'closed');
  assert.equal(expirySignature(merged), null);
});

test('coverage names what could not be read; it is partial without CI or a target branch', () => {
  const result = computeContext(snapshot({ builds: [], destination: null }), { ...full, unavailable: [{ signal: 'specs', reason: 'Confluence is not linked.' }] }, { now: new Date(at(1)) });
  assert.equal(result.coverage.level, 'partial');
  assert.deepEqual(result.coverage.missing.map((entry) => entry.signal).sort(), ['ci', 'specs', 'target-branch']);
  assert.equal(computeContext(snapshot(), full, { now: new Date(at(1)) }).coverage.level, 'full');
});

test('the signature changes with the reasons, so a new reason gives a new notice', () => {
  const one = computeContext(snapshot({ commits: [{ hash: 'n1', date: at(2) }] }), full, { now: new Date(at(3)) });
  const two = computeContext(snapshot({ commits: [{ hash: 'n2', date: at(5) }] }), full, { now: new Date(at(6)) });
  assert.notEqual(expirySignature(one), expirySignature(two));
});

test('times read naturally', () => {
  assert.equal(ago(at(-0.5), GO), 'less than an hour ago');
  assert.equal(ago(at(-1), GO), '1 hour ago');
  assert.equal(ago(at(-72), GO), '3 days ago');
  assert.equal(ago('nonsense', GO), 'at an unknown time');
  assert.equal(formatHours(1), '1 hour');
  assert.equal(formatHours(84), '3.5 days');
  assert.equal(formatHours(NaN), 'unknown');
});
