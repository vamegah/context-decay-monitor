/**
 * The Context Half-Life model.
 *
 * The idea: an approval is a "go" decision made on a set of signals (who approved, which commit,
 * passing CI, the linked spec as it was, the blockers that were resolved). From that moment the
 * decision's context starts to decay, like a radioactive sample:
 *
 *     freshness = 0.5 ^ (hours since approval / half-life)
 *
 * The half-life starts at a team default (72 hours) and is SHORTENED by signs of a fast-moving
 * context (a busy target branch, a spec that was still changing, recent incidents, a single
 * approver). Some events END the context at once, whatever the clock says ("invalidations"):
 * a newer commit, a spec edit, a failing build, a reopened blocker, a dependency change on the
 * target branch, an approver who left, a new incident or postmortem.
 *
 * Everything this module returns is explained: every factor and every invalidation carries a
 * plain sentence and its evidence. The confidence is COVERAGE (which signals could be read),
 * never a probability.
 *
 * This file is pure logic. It makes no API calls, so it is fully unit-tested with a fixed clock.
 */
import {
  DEFAULT_BASE_HALF_LIFE_HOURS,
  FACTORS,
  FAILED_BUILD_STATES,
  FRESHNESS,
  MIN_HALF_LIFE_HOURS
} from '../config.js';

const HOUR_MS = 3600000;

/**
 * Parse a date; returns null for anything that is not a real date.
 * @param {string|number|Date|null|undefined} value
 * @returns {Date|null}
 */
export function toDate(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? null : date;
}

/**
 * Hours between two moments (b - a), never negative.
 * @param {Date} a Earlier moment.
 * @param {Date} b Later moment.
 * @returns {number}
 */
function hoursBetween(a, b) {
  return Math.max(0, (b.getTime() - a.getTime()) / HOUR_MS);
}

/**
 * "4 hours ago", "2 days ago", "just now", relative to `now`.
 * @param {Date|string} when The moment.
 * @param {Date} now The current time.
 * @returns {string}
 */
export function ago(when, now) {
  const date = toDate(when);
  if (!date) return 'at an unknown time';
  const hours = hoursBetween(date, now);
  if (hours < 1) return 'less than an hour ago';
  if (hours < 48) return `${Math.round(hours)} hour${Math.round(hours) === 1 ? '' : 's'} ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/**
 * A duration in hours as text: "5 hours", "3.5 days".
 * @param {number} hours
 * @returns {string}
 */
export function formatHours(hours) {
  if (!Number.isFinite(hours)) return 'unknown';
  if (hours < 48) return `${Math.round(hours)} hour${Math.round(hours) === 1 ? '' : 's'}`;
  return `${Math.round((hours / 24) * 10) / 10} days`;
}

/** The first 7 characters of a commit hash, as Bitbucket shows it. */
function shortHash(hash) {
  return String(hash || '').slice(0, 7);
}

/**
 * Find the "go" decision in a pull request snapshot: the moment of the LAST approval among the
 * reviewers who currently approve. A reviewer who requested changes after that moment withdraws
 * the go (see invalidations), but does not move it.
 *
 * @param {object} snapshot A `pr-snapshot` message from the Bitbucket app.
 * @returns {{goAt: Date|null, approvers: {accountId: string, approvedAt: Date}[]}}
 */
export function findGo(snapshot) {
  const approvers = (snapshot?.reviewers || [])
    .filter((reviewer) => reviewer?.approved && toDate(reviewer.participatedAt))
    .map((reviewer) => ({ accountId: reviewer.accountId, approvedAt: toDate(reviewer.participatedAt) }))
    .sort((a, b) => a.approvedAt - b.approvedAt);
  const goAt = approvers.length ? approvers[approvers.length - 1].approvedAt : null;
  return { goAt, approvers };
}

/**
 * The invalidations: events after the go that end the context immediately.
 * @param {object} snapshot Pull request snapshot.
 * @param {object} evidence Jira-side evidence (see computeContext).
 * @param {Date} goAt The go moment.
 * @param {Date} now The current time.
 * @param {string[]} approverIds Account ids of the approvers.
 * @returns {{code: string, at: string|null, text: string, url?: string|null}[]}
 */
function findInvalidations(snapshot, evidence, goAt, now, approverIds) {
  const found = [];
  const after = (when) => {
    const date = toDate(when);
    return date && date > goAt;
  };

  // 1. Newer commits on the pull request than the approval.
  const newer = (snapshot.commits || []).filter((commit) => after(commit.date)).sort((a, b) => toDate(b.date) - toDate(a.date));
  if (newer.length) {
    found.push({
      code: 'COMMITS_AFTER_APPROVAL',
      at: newer[0].date,
      text: `Approved ${ago(goAt, now)}; ${newer.length} newer commit${newer.length === 1 ? '' : 's'} since (latest ${shortHash(newer[0].hash)}, ${ago(newer[0].date, now)}). Re-review the new changes.`,
      url: snapshot.pr?.url || null
    });
  }

  // 2. A reviewer requested changes after the go.
  for (const reviewer of snapshot.reviewers || []) {
    if (reviewer?.state === 'changes_requested' && after(reviewer.participatedAt)) {
      found.push({
        code: 'CHANGES_REQUESTED',
        at: reviewer.participatedAt,
        text: `A reviewer requested changes ${ago(reviewer.participatedAt, now)}, after the approval.`,
        accountId: reviewer.accountId || null,
        url: snapshot.pr?.url || null
      });
    }
  }

  // 3. A linked spec was edited after the go.
  for (const spec of evidence.specs || []) {
    if (Number.isInteger(spec.versionAtGo) && Number.isInteger(spec.currentVersion) && spec.currentVersion > spec.versionAtGo && after(spec.currentAt)) {
      found.push({
        code: 'SPEC_UPDATED',
        at: spec.currentAt,
        text: `This approval was based on spec "${spec.title}" version ${spec.versionAtGo}, which was updated ${ago(spec.currentAt, now)} (now version ${spec.currentVersion}). Re-validate before merge.`,
        url: spec.compareUrl || spec.url || null
      });
    }
  }

  // 4. A build on the pull request head failed after the go.
  const headCommit = String(snapshot.pr?.source?.commit || '');
  for (const build of snapshot.builds || []) {
    const onHead = headCommit && String(build.commit || '').startsWith(headCommit.slice(0, 7));
    if (onHead && FAILED_BUILD_STATES.includes(String(build.state || '').toUpperCase()) && after(build.updatedAt)) {
      found.push({
        code: 'CI_FAILED',
        at: build.updatedAt,
        text: `Build "${build.name || build.key}" ${String(build.state).toLowerCase()} ${ago(build.updatedAt, now)}, after the approval.`,
        url: build.url || null
      });
    }
  }

  // 5. A blocker of a linked issue was reopened, or a new blocker was added, after the go.
  for (const issue of evidence.issues || []) {
    for (const reopened of issue.blockersReopened || []) {
      if (after(reopened.at)) {
        found.push({
          code: 'BLOCKER_REOPENED',
          at: reopened.at,
          text: `Blocker ${reopened.key} of ${issue.key} was reopened ${ago(reopened.at, now)} (${reopened.from} to ${reopened.to}). It was resolved when the PR was approved.`,
          url: reopened.url || null
        });
      }
    }
    for (const added of issue.blockersAdded || []) {
      if (after(added.at)) {
        found.push({
          code: 'BLOCKER_ADDED',
          at: added.at,
          text: `${issue.key} got a new blocker, ${added.key}, ${ago(added.at, now)}.`,
          url: added.url || null
        });
      }
    }
  }

  // 6. Dependency files changed on the target branch after the go.
  const depCommits = (snapshot.destination?.commits || []).filter((commit) => commit.touchesDependencies && after(commit.date));
  if (depCommits.length) {
    const files = [...new Set(depCommits.flatMap((commit) => commit.dependencyFiles || []))].slice(0, 5);
    found.push({
      code: 'DEPENDENCIES_CHANGED',
      at: depCommits[0].date,
      text: `Dependencies changed on ${snapshot.pr?.destination?.branch || 'the target branch'} after the approval (${depCommits.length} commit${depCommits.length === 1 ? '' : 's'}${files.length ? `: ${files.join(', ')}` : ''}). Rebuild and re-test against them.`,
      url: depCommits[0].url || null
    });
  }

  // 7. An approver is no longer available (left the workspace, or the account was deactivated).
  for (const person of evidence.approvers || []) {
    if (!approverIds.includes(person.accountId)) continue;
    if (person.stillMember === false || person.jiraActive === false) {
      found.push({
        code: 'APPROVER_UNAVAILABLE',
        at: null,
        text: `An approver ${person.stillMember === false ? 'is no longer a member of the workspace' : 'has a deactivated account'}; nobody who approved can answer for that part of the review.`,
        accountId: person.accountId
      });
    }
  }

  // 8. A new incident or postmortem appeared after the go.
  for (const incident of evidence.incidents || []) {
    if (after(incident.createdAt)) {
      found.push({ code: 'INCIDENT_OPENED', at: incident.createdAt, text: `Incident ${incident.key} was opened ${ago(incident.createdAt, now)}, after the approval. Check that this change does not touch it.`, url: incident.url || null });
    }
  }
  for (const page of evidence.postmortems || []) {
    if (after(page.createdAt)) {
      found.push({ code: 'POSTMORTEM_PUBLISHED', at: page.createdAt, text: `Postmortem "${page.title}" was published ${ago(page.createdAt, now)}, after the approval. Check its lessons against this change.`, url: page.url || null });
    }
  }

  return found.sort((a, b) => (toDate(b.at)?.getTime() || 0) - (toDate(a.at)?.getTime() || 0));
}

/**
 * The decay factors: conditions that shorten the half-life.
 * @returns {{code: string, multiplier: number, text: string}[]}
 */
function findFactors(snapshot, evidence, goAt, now, approverCount) {
  const factors = [];

  // Target branch velocity since the go, as commits per day (at least one day of window).
  const destCommits = (snapshot.destination?.commits || []).filter((commit) => toDate(commit.date) > goAt);
  const days = Math.max(1, hoursBetween(goAt, now) / 24);
  const perDay = destCommits.length / days;
  const band = FACTORS.TARGET_VELOCITY.find((entry) => perDay >= entry.atLeastPerDay);
  if (band) {
    factors.push({ code: 'TARGET_VELOCITY', multiplier: band.multiplier, text: `${snapshot.pr?.destination?.branch || 'The target branch'} is moving fast: ${Math.round(perDay * 10) / 10} commits a day since the approval.` });
  }

  // A spec that was still changing just before the approval.
  const churning = (evidence.specs || []).filter((spec) => (spec.editsBeforeGo7d || 0) >= FACTORS.SPEC_CHURN_EDITS);
  if (churning.length) {
    factors.push({ code: 'SPEC_CHURN', multiplier: FACTORS.SPEC_CHURN_MULTIPLIER, text: `Spec "${churning[0].title}" was edited ${churning[0].editsBeforeGo7d} times in the week before the approval, so it may still change.` });
  }

  // Recent incident history in the related projects.
  if ((evidence.incidentsBeforeGo7d || 0) >= FACTORS.INCIDENT_HISTORY_COUNT) {
    factors.push({ code: 'INCIDENT_HISTORY', multiplier: FACTORS.INCIDENT_HISTORY_MULTIPLIER, text: `${evidence.incidentsBeforeGo7d} incident${evidence.incidentsBeforeGo7d === 1 ? '' : 's'} in the related projects in the week before the approval.` });
  }

  // One approver only.
  if (approverCount === 1) {
    factors.push({ code: 'SINGLE_APPROVER', multiplier: FACTORS.SINGLE_APPROVER_MULTIPLIER, text: 'Only one reviewer approved, so the decision rests on one person\'s context.' });
  }
  return factors;
}

/**
 * Which signals could be read. Missing ones lower the coverage and are named.
 * @returns {{checked: string[], missing: {signal: string, reason: string}[], level: 'full'|'partial'}}
 */
function coverageOf(snapshot, evidence) {
  const checked = ['approvals', 'commits'];
  const missing = [...(evidence.unavailable || [])];
  if ((snapshot.builds || []).length) checked.push('ci');
  else missing.push({ signal: 'ci', reason: 'No build status was reported for this pull request.' });
  if (snapshot.destination?.commits) checked.push('target-branch');
  else missing.push({ signal: 'target-branch', reason: 'The target branch history was not sent.' });
  for (const name of ['specs', 'blockers', 'incidents', 'availability']) {
    if (!missing.some((entry) => entry.signal === name)) checked.push(name);
  }
  return { checked, missing, level: missing.length ? 'partial' : 'full' };
}

/**
 * Compute the context half-life of one pull request.
 *
 * @param {object} snapshot `pr-snapshot` from the Bitbucket app: { pr, reviewers, commits, builds, destination }.
 * @param {object} evidence Jira-side evidence gathered for the go moment:
 *   { issues: [{ key, blockersReopened: [{key, at, from, to, url}], blockersAdded: [{key, at, url}] }],
 *     specs: [{ pageId, title, url, compareUrl, versionAtGo, currentVersion, currentAt, editsBeforeGo7d }],
 *     incidents: [{ key, createdAt, url }], incidentsBeforeGo7d, postmortems: [{ title, createdAt, url }],
 *     approvers: [{ accountId, stillMember, jiraActive }], unavailable: [{ signal, reason }] }
 * @param {{now?: Date, baseHalfLifeHours?: number}} [options]
 * @returns {object} The result (see the return statement); stored and shown everywhere.
 */
export function computeContext(snapshot, evidence = {}, { now = new Date(), baseHalfLifeHours = DEFAULT_BASE_HALF_LIFE_HOURS } = {}) {
  const state = String(snapshot?.pr?.state || 'OPEN').toUpperCase();
  const base = Number.isFinite(baseHalfLifeHours) && baseHalfLifeHours > 0 ? baseHalfLifeHours : DEFAULT_BASE_HALF_LIFE_HOURS;
  const common = { calculatedAt: now.toISOString(), baseHalfLifeHours: base, coverage: coverageOf(snapshot || {}, evidence) };

  if (state !== 'OPEN') {
    return { ...common, status: 'closed', prState: state, goAt: null, approvers: [], halfLifeHours: null, freshness: null, ageHours: null, expiresAt: null, hoursLeft: null, factors: [], invalidations: [], summary: `The pull request is ${state.toLowerCase()}, so its context is no longer tracked.` };
  }

  const { goAt, approvers } = findGo(snapshot);
  if (!goAt) {
    return { ...common, status: 'no-go', prState: state, goAt: null, approvers: [], halfLifeHours: null, freshness: null, ageHours: null, expiresAt: null, hoursLeft: null, factors: [], invalidations: [], summary: 'No reviewer has approved this pull request yet, so there is no go decision to decay.' };
  }

  const approverIds = approvers.map((entry) => entry.accountId);
  const factors = findFactors(snapshot, evidence, goAt, now, approvers.length);
  const multiplier = factors.reduce((product, factor) => product * factor.multiplier, 1);
  const halfLifeHours = Math.max(MIN_HALF_LIFE_HOURS, base * multiplier);
  // How many hours each factor took off, for the explanation (applied in order).
  let running = base;
  for (const factor of factors) {
    const next = running * factor.multiplier;
    factor.hoursChange = Math.round((next - running) * 10) / 10;
    running = next;
  }

  const ageHours = hoursBetween(goAt, now);
  const invalidations = findInvalidations(snapshot, evidence, goAt, now, approverIds);
  const decayed = Math.pow(0.5, ageHours / halfLifeHours);
  const freshness = invalidations.length ? 0 : decayed;
  const expiresAt = new Date(goAt.getTime() + halfLifeHours * HOUR_MS);
  const hoursLeft = invalidations.length ? 0 : Math.max(0, (expiresAt.getTime() - now.getTime()) / HOUR_MS);

  let status = 'fresh';
  if (invalidations.length || freshness <= FRESHNESS.EXPIRED_AT) status = 'expired';
  else if (freshness < FRESHNESS.DECAYING_BELOW) status = 'decaying';

  let summary;
  if (invalidations.length) summary = `Context expired: ${invalidations[0].text}`;
  else if (status === 'expired') summary = `Context expired: the approval is ${formatHours(ageHours)} old, past its ${formatHours(halfLifeHours)} half-life. Re-validate before merge.`;
  else summary = `${Math.round(freshness * 100)}% fresh: half-life ${formatHours(halfLifeHours)}, expires in ${formatHours(hoursLeft)}.`;

  return {
    ...common,
    status,
    prState: state,
    goAt: goAt.toISOString(),
    approvers: approverIds,
    halfLifeHours: Math.round(halfLifeHours * 10) / 10,
    freshness: Math.round(freshness * 1000) / 1000,
    ageHours: Math.round(ageHours * 10) / 10,
    expiresAt: expiresAt.toISOString(),
    hoursLeft: Math.round(hoursLeft * 10) / 10,
    factors,
    invalidations,
    summary
  };
}

/**
 * The signature of an expiry, used to post one notice per distinct reason.
 * @param {object} result A computeContext result.
 * @returns {string|null} null when the context has not expired.
 */
export function expirySignature(result) {
  if (result?.status !== 'expired') return null;
  const codes = (result.invalidations || []).map((entry) => `${entry.code}@${entry.at || ''}`);
  return codes.length ? codes.sort().join('|') : `HALF_LIFE@${result.expiresAt}`;
}
