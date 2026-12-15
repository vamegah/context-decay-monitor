/**
 * Background jobs of the Bitbucket app, on a Forge async events queue (@forge/events).
 *
 * WHY A QUEUE: one push to the target branch can affect many open pull requests, and each
 * snapshot reads the pull request, its commits, build statuses, the target branch and the files
 * of its newest commits. The product trigger has 55 seconds, so it only works out WHICH pull
 * requests are affected and enqueues one job each; the consumer builds and sends the snapshots.
 * Snapshots are always read fresh from the API, so the order jobs run in does not matter.
 *
 * Job body: { workspaceUuid, repoUuid, id }
 */
import { Queue } from '@forge/events';
import { LOG_PREFIX } from '../config.js';

/** The queue key; must match the `consumer` module in manifest.yml (a test checks this). */
export const QUEUE_KEY = 'context-decay-refresh';

/** Forge accepts at most 50 events per push. */
export const PUSH_BATCH = 50;

/** At most this many snapshots are built at once per installation (Bitbucket rate limits). */
export const CONCURRENCY = Object.freeze({ key: 'context-decay-refresh', limit: 3 });

/** Most jobs enqueued at once (the open pull requests remembered per repository are bounded too). */
export const MAX_JOBS = 500;

/** How many times a failing job is retried before it is given up (and logged). */
export const MAX_RETRIES = 3;

let queue = null;
function defaultQueue() {
  if (!queue) queue = new Queue({ key: QUEUE_KEY });
  return queue;
}

/**
 * Put refresh jobs on the queue, in pushes of PUSH_BATCH.
 * @param {{workspaceUuid: string, repoUuid: string, id: number}[]} targets
 * @param {{queue?: {push: Function}}} [options]
 * @returns {Promise<number>} How many jobs were enqueued.
 */
export async function enqueue(targets, { queue: target = defaultQueue() } = {}) {
  const list = targets.slice(0, MAX_JOBS);
  for (let start = 0; start < list.length; start += PUSH_BATCH) {
    await target.push(list.slice(start, start + PUSH_BATCH).map((body) => ({ body: { workspaceUuid: body.workspaceUuid, repoUuid: body.repoUuid, id: Number(body.id) }, concurrency: CONCURRENCY })));
  }
  if (targets.length > list.length) console.warn(LOG_PREFIX, 'enqueue capped', { requested: targets.length, enqueued: list.length });
  return list.length;
}
