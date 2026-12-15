/**
 * Messages from the Bitbucket app to the Jira app (its web trigger, signed).
 *
 *   pr-snapshot  the evidence of one pull request
 *   ping         the pairing test on the settings page
 *
 * The Jira app's URL is pasted by a workspace admin on the settings page. Only the Jira app's
 * own web trigger host may be called (manifest.yml external.fetch names it exactly).
 */
import { fetch } from '@forge/api';
import { signMessage } from '../shared/protocol.js';
import { JIRA_APP_ID } from '../config.js';

/** The Jira app's web trigger host. */
export const WEBTRIGGER_HOST = new RegExp(`^${JIRA_APP_ID}\\.hello\\.atlassian-dev\\.net$`);

/** Is this the Jira app's web trigger URL? */
export function isJiraAppUrl(url) {
  try {
    const parsed = new URL(String(url));
    return parsed.protocol === 'https:' && WEBTRIGGER_HOST.test(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Send one signed message to the Jira app.
 * @param {{url: string, secret: string}} target
 * @param {object} message
 * @param {{fetchImpl?: Function, now?: () => number}} [deps]
 * @returns {Promise<{ok: boolean, status: number, body: object|null, error?: string}>}
 */
export async function sendToJira({ url, secret }, message, { fetchImpl = fetch, now = Date.now } = {}) {
  if (!isJiraAppUrl(url)) return { ok: false, status: 0, body: null, error: 'No valid Jira app URL is configured.' };
  if (!secret) return { ok: false, status: 0, body: null, error: 'The apps are not paired yet.' };
  const { body, headers } = signMessage(secret, message, now);
  try {
    const response = await fetchImpl(url, { method: 'POST', headers, body });
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { ok: response.ok, status: response.status, body: parsed, error: response.ok ? undefined : `The Jira app answered ${response.status}${parsed?.error ? `: ${parsed.error}` : ''}.` };
  } catch (error) {
    return { ok: false, status: 0, body: null, error: `The Jira app could not be reached: ${String(error?.message || error).slice(0, 200)}` };
  }
}
