/**
 * Background jobs of the Jira app, on a Forge async events queue (@forge/events).
 *
 * WHY A QUEUE: evaluating one pull request reads up to about 40 Jira and Confluence items
 * (linked issues, blockers, specs and their versions, incidents, postmortems). The web trigger
 * that receives snapshots from the Bitbucket app, and the hourly scheduled trigger, have 55
 * seconds. So they only check, store and enqueue; the consumer (manifest `consumer` module, up
 * to 300 seconds per job) does the work. Each job is one pull request, so a slow one never
 * delays the others, and a failed job is retried by Forge.
 *
 * Job bodies:
 *   { kind: 'snapshot', snapshot }   a new snapshot from the Bitbucket app
 *   { kind: 'recompute', key }       recompute a stored record (freshness falls with time)
 */
import { Queue } from '@forge/events';
import { LOG_PREFIX, MAX_INDEXED_PRS } from '../config.js';

/** The queue key; must match the `consumer` module in manifest.yml (a test checks this). */
export const QUEUE_KEY = 'context-decay-jobs';

/** Forge accepts at most 50 events per push. */
export const PUSH_BATCH = 50;

/** At most this many evaluations run at once per installation, to stay polite to the product APIs. */
export const CONCURRENCY = Object.freeze({ key: 'context-decay-evaluate', limit: 5 });

/** How many times a failing job is retried before it is given up (and logged). */
export const MAX_RETRIES = 3;

let queue = null;
/** The Forge queue, created on first use (so tests can replace it). */
function defaultQueue() {
  if (!queue) queue = new Queue({ key: QUEUE_KEY });
  return queue;
}

/**
 * Put jobs on the queue, in pushes of PUSH_BATCH.
 * @param {object[]} bodies Job bodies.
 * @param {{queue?: {push: Function}}} [options]
 * @returns {Promise<number>} How many jobs were enqueued.
 */
export async function enqueue(bodies, { queue: target = defaultQueue() } = {}) {
  const list = bodies.slice(0, MAX_INDEXED_PRS);
  for (let start = 0; start < list.length; start += PUSH_BATCH) {
    await target.push(list.slice(start, start + PUSH_BATCH).map((body) => ({ body, concurrency: CONCURRENCY })));
  }
  if (bodies.length > list.length) console.warn(LOG_PREFIX, 'enqueue capped', { requested: bodies.length, enqueued: list.length });
  return list.length;
}
