/**
 * The Bitbucket app's web trigger: signed messages from the Jira app.
 *
 *   pr-state  store the computed half-life for the PR card
 *   pr-note   post the expiry note on the pull request (once per note key)
 *   ping      the pairing test
 *
 * A note is only posted on a pull request this app itself is tracking as open, so even a valid
 * signature cannot make the app comment on an arbitrary pull request.
 */
import { MESSAGE_TYPES, respond, verifyRequest } from '../shared/protocol.js';
import { getSecret, notePosted, openPullRequests, rememberNote, saveState } from '../storage/state.js';
import { postComment } from '../services/bitbucket.js';
import { LOG_PREFIX } from '../config.js';

export const defaultDeps = Object.freeze({ getSecret, notePosted, openPullRequests, rememberNote, saveState, postComment, now: Date.now });

/** The pull request identity of a message, checked. */
function identity(message) {
  const pr = message?.pr || {};
  if (!/^\{[0-9a-f-]{36}\}$/i.test(String(pr.workspaceUuid)) || !/^\{[0-9a-f-]{36}\}$/i.test(String(pr.repoUuid)) || !/^\d+$/.test(String(pr.id))) return null;
  return { workspaceUuid: pr.workspaceUuid, repoUuid: pr.repoUuid, id: Number(pr.id) };
}

/**
 * Handle one web trigger request.
 * @param {object} request Forge web trigger request.
 * @param {object} [deps]
 */
export async function handleJiraInbound(request, deps = defaultDeps) {
  if (String(request?.method || 'POST').toUpperCase() !== 'POST') return respond(405, { ok: false, error: 'Use POST.' });
  const check = verifyRequest(request, await deps.getSecret(), { now: deps.now, allowedTypes: [MESSAGE_TYPES.PR_STATE, MESSAGE_TYPES.PR_NOTE, MESSAGE_TYPES.PING] });
  if (!check.ok) {
    console.warn(LOG_PREFIX, 'refused inbound message', { status: check.status, error: check.error });
    return respond(check.status, { ok: false, error: check.error });
  }
  const { message } = check;
  if (message.type === MESSAGE_TYPES.PING) return respond(200, { ok: true, app: 'context-decay-bitbucket' });

  const pr = identity(message);
  if (!pr) return respond(400, { ok: false, error: 'The message has no valid pull request identity.' });

  if (message.type === MESSAGE_TYPES.PR_STATE) {
    await deps.saveState(pr, message.state || {});
    return respond(200, { ok: true });
  }

  // pr-note
  const tracked = (await deps.openPullRequests(pr.repoUuid)).some((entry) => entry.id === pr.id);
  if (!tracked) return respond(404, { ok: false, error: 'This pull request is not tracked as open by the Bitbucket app.' });
  const noteKey = String(message.noteKey || '').slice(0, 500);
  const markdown = String(message.markdown || '');
  if (!noteKey || !markdown) return respond(400, { ok: false, error: 'A note needs a noteKey and markdown.' });
  if (await deps.notePosted(pr, noteKey)) return respond(200, { ok: true, duplicate: true });
  try {
    const comment = await deps.postComment(pr.workspaceUuid, pr.repoUuid, pr.id, markdown);
    await deps.rememberNote(pr, noteKey);
    return respond(200, { ok: true, commentId: comment.id });
  } catch (error) {
    console.error(LOG_PREFIX, 'note failed', { pr: pr.id, message: error?.message });
    return respond(502, { ok: false, error: 'The note could not be posted on the pull request.' });
  }
}
