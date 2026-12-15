/**
 * The pipeline: snapshot in, half-life out, notices when the context expires.
 *
 *   1. Store the latest snapshot of the pull request (and index it by Jira issue).
 *   2. Find the go (approval) moment; gather the Jira and Confluence evidence for it.
 *   3. Compute the half-life (domain/decay.js) and store the result.
 *   4. Send the result to the Bitbucket app for the PR card (best effort).
 *   5. If the context expired for a new reason: comment on each linked Jira issue and ask the
 *      Bitbucket app to post a PR note. At most one notice per expiry, and per 24 hours.
 *
 * The same pipeline runs for a new snapshot from the Bitbucket app and for the hourly
 * recompute, so freshness keeps falling even when nothing happens on the PR. Both run in the
 * queue consumer (services/jobs.js): the web trigger and the scheduled trigger only enqueue.
 *
 * Jobs can be retried, so the notice is CLAIMED (saved as sent) before it is posted: a retry
 * after a post sees the claim and never posts the same notice twice.
 *
 * Everything external is passed in (`deps`) so the pipeline is tested end to end with fakes.
 */
import { computeContext, findGo } from '../domain/decay.js';
import { noticeLines, shouldNotify, toBitbucketMarkdown, toJiraAdf } from '../domain/notices.js';
import { gatherEvidence } from './evidence.js';
import { addComment } from './jira.js';
import { getConfig, getRecord, getSecret, openRecordKeys, recordKey, saveRecord } from '../storage/records.js';
import { enqueue } from './jobs.js';
import { noteMessage, sendToBitbucket, stateMessage } from './bitbucket-app.js';
import { DEFAULT_BASE_HALF_LIFE_HOURS, LOG_PREFIX } from '../config.js';

/** The real dependencies. */
export const defaultDeps = Object.freeze({
  gatherEvidence,
  addComment,
  getConfig,
  getSecret,
  getRecord,
  saveRecord,
  openRecordKeys,
  enqueue,
  sendToBitbucket,
  now: () => new Date()
});

/** Most commits, builds and target-branch commits kept per record (storage values stay small). */
const LIMITS = { commits: 100, builds: 50, destinationCommits: 100, reviewers: 30, issueKeys: 20, specLinks: 20 };

/** A string field of at most `max` characters, or null. */
function str(value, max = 300) {
  return typeof value === 'string' && value.length ? value.slice(0, max) : null;
}

/**
 * Check and trim a pr-snapshot message from the Bitbucket app before it is stored.
 * Unknown fields are dropped; lists are bounded. Throws for a message without a PR identity.
 * @param {object} message
 * @returns {object} A clean snapshot.
 */
export function cleanSnapshot(message) {
  const pr = message?.pr || {};
  if (!str(pr.workspaceUuid) || !str(pr.repoUuid) || !/^\d+$/.test(String(pr.id))) throw new Error('The snapshot has no pull request identity.');
  const url = str(pr.url, 500);
  return {
    pr: {
      workspaceUuid: str(pr.workspaceUuid),
      workspaceSlug: str(pr.workspaceSlug, 100),
      repoUuid: str(pr.repoUuid),
      repoSlug: str(pr.repoSlug, 100),
      repoFullName: str(pr.repoFullName, 200),
      id: Number(pr.id),
      state: str(pr.state, 20) || 'OPEN',
      url: url && /^https:\/\//.test(url) ? url : null,
      createdAt: str(pr.createdAt, 40),
      updatedAt: str(pr.updatedAt, 40),
      authorId: str(pr.authorId, 128),
      source: { branch: str(pr.source?.branch, 200), commit: str(pr.source?.commit, 64) },
      destination: { branch: str(pr.destination?.branch, 200), commit: str(pr.destination?.commit, 64) },
      issueKeys: (pr.issueKeys || []).map((key) => String(key).toUpperCase()).filter((key) => /^[A-Z][A-Z0-9_]+-\d+$/.test(key)).slice(0, LIMITS.issueKeys),
      specLinks: (pr.specLinks || []).filter((link) => typeof link === 'string' && /^https:\/\//.test(link)).slice(0, LIMITS.specLinks)
    },
    reviewers: (message.reviewers || []).slice(0, LIMITS.reviewers).map((reviewer) => ({
      accountId: str(reviewer.accountId, 128),
      approved: reviewer.approved === true,
      state: str(reviewer.state, 30),
      participatedAt: str(reviewer.participatedAt, 40),
      stillMember: typeof reviewer.stillMember === 'boolean' ? reviewer.stillMember : null
    })),
    commits: (message.commits || []).slice(0, LIMITS.commits).map((commit) => ({ hash: str(commit.hash, 64), date: str(commit.date, 40) })),
    builds: (message.builds || []).slice(0, LIMITS.builds).map((build) => ({
      key: str(build.key, 200), name: str(build.name, 200), state: str(build.state, 30), commit: str(build.commit, 64), updatedAt: str(build.updatedAt, 40), url: str(build.url, 500)
    })),
    destination: message.destination
      ? {
        headCommit: str(message.destination.headCommit, 64),
        commits: (message.destination.commits || []).slice(0, LIMITS.destinationCommits).map((commit) => ({
          hash: str(commit.hash, 64),
          date: str(commit.date, 40),
          touchesDependencies: commit.touchesDependencies === true,
          dependencyFiles: (commit.dependencyFiles || []).filter((file) => typeof file === 'string').slice(0, 10).map((file) => file.slice(0, 200)),
          url: str(commit.url, 500)
        }))
      }
      : null,
    sentAt: str(message.sentAt, 40)
  };
}

/**
 * Compute, store, sync and notify for one record.
 * @param {object} record The stored record (with snapshot).
 * @param {object} deps See defaultDeps.
 * @returns {Promise<object>} The updated record.
 */
export async function evaluateRecord(record, deps = defaultDeps) {
  const now = deps.now();
  const config = await deps.getConfig();
  const baseHalfLifeHours = Number(config.baseHalfLifeHours) || DEFAULT_BASE_HALF_LIFE_HOURS;
  const { goAt } = findGo(record.snapshot);

  let evidence = { unavailable: [] };
  if (goAt && String(record.pr.state).toUpperCase() === 'OPEN') {
    evidence = await deps.gatherEvidence(record.snapshot, goAt);
  }
  const result = computeContext(record.snapshot, evidence, { now, baseHalfLifeHours });
  const updated = {
    ...record,
    result,
    // Linked issues as Jira confirmed them (keys that do not exist are dropped).
    issueKeys: evidence.linkedIssues?.length ? evidence.linkedIssues : record.issueKeys,
    evidence: { specs: evidence.specs || [], incidents: evidence.incidents || [], postmortems: evidence.postmortems || [] }
  };

  const secret = await deps.getSecret();
  const target = { url: config.bitbucketUrl, secret };
  const sync = await deps.sendToBitbucket(target, stateMessage(updated));
  updated.lastSync = { ok: sync.ok, at: now.toISOString(), error: sync.error || null };

  // Notices.
  const decision = shouldNotify(result, record.notices || {}, now);
  if (decision.post) {
    // Claim first: if this job is retried after posting, the claim stops a second notice.
    updated.notices = { lastSignature: decision.signature, lastAt: now.toISOString(), jiraIssues: [], bitbucketNote: false, errors: [], pending: true };
    await deps.saveRecord(updated);
    const lines = noticeLines(result, updated.pr, now);
    const commented = [];
    const failures = [];
    for (const key of updated.issueKeys || []) {
      try {
        await deps.addComment(key, toJiraAdf(lines));
        commented.push(key);
      } catch (error) {
        failures.push(`${key}: ${String(error?.message || error).slice(0, 120)}`);
      }
    }
    const note = await deps.sendToBitbucket(target, noteMessage(updated, decision.signature, toBitbucketMarkdown(lines)));
    updated.notices = {
      lastSignature: decision.signature,
      lastAt: now.toISOString(),
      jiraIssues: commented,
      bitbucketNote: note.ok,
      errors: [...failures, ...(note.ok ? [] : [note.error || 'PR note failed'])],
      pending: false
    };
    console.log(LOG_PREFIX, 'expiry notice', { record: updated.key, issues: commented.length, note: note.ok });
  }

  await deps.saveRecord(updated);
  return updated;
}

/**
 * Handle a snapshot from the Bitbucket app: store it, then evaluate.
 * @param {object} message A verified pr-snapshot message.
 * @param {object} [deps]
 * @returns {Promise<object>} The record.
 */
export async function processSnapshot(message, deps = defaultDeps) {
  const snapshot = cleanSnapshot(message);
  const key = recordKey(snapshot.pr);
  const previous = await deps.getRecord(key);
  // Jobs can run out of order: never replace a newer snapshot with an older one.
  if (previous?.snapshot?.sentAt && snapshot.sentAt && previous.snapshot.sentAt > snapshot.sentAt) {
    console.log(LOG_PREFIX, 'older snapshot skipped', { key });
    return previous;
  }
  const record = {
    key,
    pr: snapshot.pr,
    snapshot,
    issueKeys: snapshot.pr.issueKeys,
    notices: previous?.notices || {},
    receivedAt: deps.now().toISOString()
  };
  return evaluateRecord(record, deps);
}

/**
 * Recompute one stored record (a queue job).
 * @param {string} key Record key.
 * @param {object} [deps]
 * @returns {Promise<object|null>} The record, or null when it no longer exists.
 */
export async function recomputeRecord(key, deps = defaultDeps) {
  const record = await deps.getRecord(key);
  if (!record?.snapshot) return null;
  return evaluateRecord(record, deps);
}

/**
 * The hourly recompute: one queue job per open pull request.
 * @param {object} [deps]
 * @returns {Promise<{enqueued: number}>}
 */
export async function recomputeOpen(deps = defaultDeps) {
  const keys = await deps.openRecordKeys();
  const enqueued = await deps.enqueue(keys.map((key) => ({ kind: 'recompute', key })));
  return { enqueued };
}

/**
 * The queue consumer: run one job. A job that fails is retried by Forge up to MAX_RETRIES
 * times (an InvocationError asks for the retry); after that it is logged and dropped.
 * @param {{body: object, retryContext?: {retryCount: number}}} event The async event.
 * @param {object} [deps]
 * @returns {Promise<object|undefined>}
 */
export async function runJob(event, deps = defaultDeps) {
  const body = event?.body || {};
  try {
    if (body.kind === 'snapshot') return { status: (await processSnapshot(body.snapshot, deps)).result?.status || null };
    if (body.kind === 'recompute') return { status: (await recomputeRecord(String(body.key || ''), deps))?.result?.status || null };
    console.warn(LOG_PREFIX, 'unknown job dropped', { kind: String(body.kind).slice(0, 30) });
    return undefined;
  } catch (error) {
    const attempt = event?.retryContext?.retryCount ?? 0;
    console.error(LOG_PREFIX, 'job failed', { kind: body.kind, attempt, message: error?.message });
    if (attempt >= (deps.maxRetries ?? 3)) return undefined;
    return deps.retry ? deps.retry(error) : undefined;
  }
}
