/**
 * Bitbucket product events -> fresh snapshots for the Jira app.
 *
 *   pull request created / updated / reviewer status / fulfilled (merged) / rejected (declined)
 *       -> snapshot of that pull request
 *   push to a branch
 *       -> snapshots of the open pull requests that TARGET that branch (target branch moved,
 *          maybe with dependency changes)
 *   build status created / updated
 *       -> snapshots of the open pull requests whose head commit is that build's commit (CI)
 *
 * The event payload is only used to find WHICH pull requests to look at. Each one becomes a
 * queue job (services/jobs.js); the consumer reads the snapshot fresh from the API, so a late
 * or repeated event cannot store stale data.
 */
import { buildSnapshot } from '../services/snapshot.js';
import { sendToJira } from '../services/jira-app.js';
import { getConfig, getSecret, openPullRequests, trackPullRequest, trackedRepositories } from '../storage/state.js';
import { enqueue } from '../services/jobs.js';
import { LOG_PREFIX } from '../config.js';

/** Most pull requests enqueued for one push or build event. */
const MAX_PER_EVENT = 100;

/** The real dependencies. */
export const defaultDeps = Object.freeze({ buildSnapshot, sendToJira, getConfig, getSecret, openPullRequests, trackPullRequest, trackedRepositories, enqueue });

/**
 * Build, remember and send the snapshot of one pull request.
 * @returns {Promise<{ok: boolean, status?: string|null, error?: string}>}
 */
export async function refreshPullRequest(target, deps = defaultDeps) {
  const snapshot = await deps.buildSnapshot(target);
  await deps.trackPullRequest({
    workspaceUuid: target.workspaceUuid,
    repoUuid: target.repoUuid,
    id: target.id,
    state: snapshot.pr.state,
    destinationBranch: snapshot.pr.destination.branch,
    sourceCommit: snapshot.pr.source.commit
  });
  const config = await deps.getConfig();
  const sent = await deps.sendToJira({ url: config.jiraUrl, secret: await deps.getSecret() }, snapshot);
  if (!sent.ok) console.warn(LOG_PREFIX, 'snapshot not delivered', { pr: target.id, error: sent.error });
  return { ok: sent.ok, status: sent.body?.status ?? null, error: sent.error };
}

/** Does a build's commit hash match a pull request's head commit? (Either may be abbreviated.) */
function sameCommit(a, b) {
  const x = String(a || '').toLowerCase();
  const y = String(b || '').toLowerCase();
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x));
}

/**
 * Handle one Bitbucket event.
 * @param {object} event The Forge event payload.
 * @param {object} [deps]
 * @returns {Promise<{queued: number}>}
 */
export async function handleEvent(event, deps = defaultDeps) {
  const workspaceUuid = event?.workspace?.uuid;
  const repoUuid = event?.repository?.uuid;
  if (!workspaceUuid || !repoUuid) return { queued: 0 };
  const type = String(event.eventType || '');

  let targets = [];
  if (event.pullrequest?.id !== undefined && /:pullrequest(-reviewer-status)?$/.test(type)) {
    targets = [{ workspaceUuid, repoUuid, id: Number(event.pullrequest.id) }];
  } else if (type === 'avi:bitbucket:push:repository') {
    const ref = event.push?.ref;
    targets = (await deps.openPullRequests(repoUuid)).filter((entry) => ref && entry.destinationBranch === ref).map((entry) => ({ workspaceUuid, repoUuid, id: entry.id }));
  } else if (/build-status$/.test(type)) {
    const hash = event.buildStatus?.commit?.hash;
    targets = (await deps.openPullRequests(repoUuid)).filter((entry) => sameCommit(entry.sourceCommit, hash)).map((entry) => ({ workspaceUuid, repoUuid, id: entry.id }));
  }

  return { queued: await deps.enqueue(targets.slice(0, MAX_PER_EVENT)) };
}

/**
 * The daily refresh: one queue job per open pull request, so slow changes (an approver leaving
 * the workspace, target-branch commits that arrived without a push event) still reach the Jira
 * app, which also recomputes freshness hourly on its own.
 * @param {object} [deps]
 * @returns {Promise<{queued: number}>}
 */
export async function refreshOpen(deps = defaultDeps) {
  const targets = [];
  for (const repo of await deps.trackedRepositories()) {
    for (const entry of await deps.openPullRequests(repo.repoUuid)) targets.push({ workspaceUuid: entry.workspaceUuid || repo.workspaceUuid, repoUuid: repo.repoUuid, id: entry.id });
  }
  return { queued: await deps.enqueue(targets) };
}

/**
 * The queue consumer: build and send the snapshot of one pull request. A failure is retried
 * by Forge up to MAX_RETRIES times, then logged and dropped.
 * @param {{body: object, retryContext?: {retryCount: number}}} event
 * @param {object} [deps] Adds `retry` (returns the retry request) and `maxRetries`.
 */
export async function runRefreshJob(event, deps = defaultDeps) {
  const body = event?.body || {};
  if (!body.workspaceUuid || !body.repoUuid || !/^\d+$/.test(String(body.id))) {
    console.warn(LOG_PREFIX, 'malformed job dropped');
    return undefined;
  }
  try {
    return await refreshPullRequest({ workspaceUuid: body.workspaceUuid, repoUuid: body.repoUuid, id: Number(body.id) }, deps);
  } catch (error) {
    const attempt = event?.retryContext?.retryCount ?? 0;
    console.error(LOG_PREFIX, 'refresh failed', { pr: body.id, attempt, message: error?.message });
    if (attempt >= (deps.maxRetries ?? 3)) return undefined;
    return deps.retry ? deps.retry(error) : undefined;
  }
}
