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
 * The event payload is only used to find WHICH pull requests to look at; the snapshot is always
 * read fresh from the API, so a late or repeated event cannot store stale data.
 */
import { buildSnapshot } from '../services/snapshot.js';
import { sendToJira } from '../services/jira-app.js';
import { getConfig, getRefreshCursor, getSecret, openPullRequests, saveRefreshCursor, trackPullRequest, trackedRepositories } from '../storage/state.js';
import { LOG_PREFIX, REFRESH_BATCH } from '../config.js';

/** Most pull requests refreshed for one push or build event. */
const MAX_PER_EVENT = 10;

/** The real dependencies. */
export const defaultDeps = Object.freeze({ buildSnapshot, sendToJira, getConfig, getSecret, openPullRequests, trackPullRequest, trackedRepositories, getRefreshCursor, saveRefreshCursor });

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
 * @returns {Promise<{refreshed: number, failed: number}>}
 */
export async function handleEvent(event, deps = defaultDeps) {
  const workspaceUuid = event?.workspace?.uuid;
  const repoUuid = event?.repository?.uuid;
  if (!workspaceUuid || !repoUuid) return { refreshed: 0, failed: 0 };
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

  let refreshed = 0;
  let failed = 0;
  for (const target of targets.slice(0, MAX_PER_EVENT)) {
    try {
      await refreshPullRequest(target, deps);
      refreshed += 1;
    } catch (error) {
      failed += 1;
      console.error(LOG_PREFIX, 'refresh failed', { type, pr: target.id, message: error?.message });
    }
  }
  return { refreshed, failed };
}

/**
 * The daily refresh: re-send up to REFRESH_BATCH open pull requests, continuing where the last
 * run stopped, so every open pull request gets its turn. Slow changes (an approver leaving the
 * workspace, target-branch commits that arrived without a push event) still reach the Jira app,
 * which recomputes freshness hourly on its own.
 * @param {object} [deps]
 * @returns {Promise<{sent: number, failed: number, total: number}>}
 */
export async function refreshOpen(deps = defaultDeps) {
  const all = [];
  for (const repo of await deps.trackedRepositories()) {
    for (const entry of await deps.openPullRequests(repo.repoUuid)) all.push({ workspaceUuid: entry.workspaceUuid || repo.workspaceUuid, repoUuid: repo.repoUuid, id: entry.id });
  }
  if (!all.length) return { sent: 0, failed: 0, total: 0 };
  const start = Number(await deps.getRefreshCursor()) % all.length;
  let sent = 0;
  let failed = 0;
  const count = Math.min(REFRESH_BATCH, all.length);
  for (let i = 0; i < count; i += 1) {
    const target = all[(start + i) % all.length];
    try {
      await refreshPullRequest(target, deps);
      sent += 1;
    } catch (error) {
      failed += 1;
      console.error(LOG_PREFIX, 'daily refresh failed', { pr: target.id, message: error?.message });
    }
  }
  await deps.saveRefreshCursor((start + count) % all.length);
  return { sent, failed, total: all.length };
}
