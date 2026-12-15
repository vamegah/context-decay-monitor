/**
 * The Jira app's web trigger: messages from the Bitbucket app.
 *
 * Accepted messages (all signed, see shared/protocol.js):
 *   pr-snapshot  the current state of a pull request -> checked, then queued for the pipeline
 *                (answered 202 at once; the queue consumer does the evaluation)
 *   ping         the pairing test -> answer "ok"
 * Anything unsigned, stale, oversized or of another type is refused with a 4xx answer and
 * changes nothing.
 */
import { MESSAGE_TYPES, respond, verifyRequest } from '../shared/protocol.js';
import { getSecret } from '../storage/records.js';
import { cleanSnapshot } from '../services/pipeline.js';
import { enqueue } from '../services/jobs.js';
import { LOG_PREFIX } from '../config.js';

/**
 * Handle one web trigger request.
 * @param {object} request Forge web trigger request ({ body, headers, method }).
 * @param {{getSecret?: Function, enqueue?: Function, now?: () => number}} [deps] Test hooks.
 * @returns {Promise<{statusCode: number, headers: object, body: string}>}
 */
export async function handleBitbucketInbound(request, deps = {}) {
  const readSecret = deps.getSecret || getSecret;
  const push = deps.enqueue || enqueue;
  if (String(request?.method || 'POST').toUpperCase() !== 'POST') return respond(405, { ok: false, error: 'Use POST.' });

  const check = verifyRequest(request, await readSecret(), { now: deps.now || Date.now, allowedTypes: [MESSAGE_TYPES.PR_SNAPSHOT, MESSAGE_TYPES.PING] });
  if (!check.ok) {
    console.warn(LOG_PREFIX, 'refused inbound message', { status: check.status, error: check.error });
    return respond(check.status, { ok: false, error: check.error });
  }
  if (check.message.type === MESSAGE_TYPES.PING) return respond(200, { ok: true, app: 'context-decay-jira' });

  try {
    // Checked here, so a malformed snapshot is refused now instead of failing in the queue.
    const snapshot = cleanSnapshot(check.message);
    await push([{ kind: 'snapshot', snapshot }]);
    return respond(202, { ok: true, queued: true });
  } catch (error) {
    console.error(LOG_PREFIX, 'snapshot failed', { message: error?.message });
    return respond(400, { ok: false, error: String(error?.message || error).slice(0, 200) });
  }
}
