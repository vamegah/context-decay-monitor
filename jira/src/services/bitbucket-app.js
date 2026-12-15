/**
 * Messages from the Jira app to the Bitbucket app (through its web trigger, signed).
 *
 *  - pr-state: the computed half-life of a pull request, shown on the Bitbucket PR card.
 *  - pr-note:  "post this note on the pull request": the expiry notice.
 *  - ping:     the pairing test on the admin page.
 *
 * The Bitbucket app's URL is pasted by a Jira admin on the admin page (it is a Forge web trigger
 * URL, shown on the Bitbucket app's workspace settings page). The call leaves this app, so the
 * manifest declares the web trigger domain as an allowed outbound connection.
 */
import { fetch } from '@forge/api';
import { MESSAGE_TYPES, signMessage } from '../shared/protocol.js';
import { screenText } from '../domain/guardrails.js';

/** Source-derived text for the PR card passes guardrails 1-3, like everything an agent reads. */
const screen = (text) => screenText(text || '').text;

/**
 * The only host this app may call: the Bitbucket app's web triggers. Forge web trigger URLs are
 * https://<app id>.hello.atlassian-dev.net/..., so the host names the partner app exactly.
 * Must match manifest.yml permissions.external.fetch (a test checks both).
 */
export const BITBUCKET_APP_ID = 'f9df384d-03a5-4485-8242-12ece475edb6';
export const WEBTRIGGER_HOST = new RegExp(`^${BITBUCKET_APP_ID}\\.hello\\.atlassian-dev\\.net$`);

/**
 * Is this a Forge web trigger URL we may call?
 * @param {string} url
 * @returns {boolean}
 */
export function isWebTriggerUrl(url) {
  try {
    const parsed = new URL(String(url));
    return parsed.protocol === 'https:' && WEBTRIGGER_HOST.test(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Send one signed message.
 * @param {{url: string, secret: string}} target Where and with what secret.
 * @param {object} message The message (type and payload).
 * @param {{fetchImpl?: Function, now?: () => number}} [deps] Test hooks.
 * @returns {Promise<{ok: boolean, status: number, body: object|null, error?: string}>}
 */
export async function sendToBitbucket({ url, secret }, message, { fetchImpl = fetch, now = Date.now } = {}) {
  if (!isWebTriggerUrl(url)) return { ok: false, status: 0, body: null, error: 'No valid Bitbucket app URL is configured.' };
  if (!secret) return { ok: false, status: 0, body: null, error: 'The apps are not paired yet.' };
  const { body, headers } = signMessage(secret, message, now);
  try {
    const response = await fetchImpl(url, { method: 'POST', headers, body });
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { ok: response.ok, status: response.status, body: parsed, error: response.ok ? undefined : `The Bitbucket app answered ${response.status}.` };
  } catch (error) {
    return { ok: false, status: 0, body: null, error: `The Bitbucket app could not be reached: ${String(error?.message || error).slice(0, 200)}` };
  }
}

/** Build the pr-state message for a record. */
export function stateMessage(record) {
  const result = record.result || {};
  return {
    type: MESSAGE_TYPES.PR_STATE,
    pr: { workspaceUuid: record.pr.workspaceUuid, repoUuid: record.pr.repoUuid, id: record.pr.id },
    state: {
      status: result.status || 'unknown',
      summary: screen(result.summary),
      freshness: result.freshness ?? null,
      halfLifeHours: result.halfLifeHours ?? null,
      hoursLeft: result.hoursLeft ?? null,
      expiresAt: result.expiresAt || null,
      goAt: result.goAt || null,
      reasons: (result.invalidations || []).slice(0, 8).map((entry) => ({ code: entry.code, text: screen(entry.text), url: entry.url || null })),
      factors: (result.factors || []).map((entry) => ({ code: entry.code, text: screen(entry.text), hoursChange: entry.hoursChange ?? null })),
      coverage: result.coverage?.level || null,
      issueKeys: record.issueKeys || [],
      calculatedAt: result.calculatedAt || null
    }
  };
}

/** Build the pr-note message. */
export function noteMessage(record, signature, markdown) {
  return {
    type: MESSAGE_TYPES.PR_NOTE,
    pr: { workspaceUuid: record.pr.workspaceUuid, repoUuid: record.pr.repoUuid, id: record.pr.id },
    noteKey: signature,
    markdown
  };
}
