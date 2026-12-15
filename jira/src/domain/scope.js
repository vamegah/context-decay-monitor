/**
 * Guardrail layer 4: topic and scope.
 *
 * The agent and the MCP tools may only be used for what this app is for: the context half-life
 * of pull requests. Two parts enforce that:
 *  - HERE, on the way in: each action accepts only its own inputs, each in a strict format (an
 *    issue key, "workspace/repository", a number, a project key). An input that is not one of
 *    these, that is longer than its limit, or that carries an injection or jailbreak attempt is
 *    refused with a fixed "out of scope" answer, before any data is read.
 *  - IN THE AGENT PROMPT: requests about anything else get a short, fixed refusal.
 *
 * This file is pure logic. It makes no API calls.
 */
import { looksLikeJailbreak, normalizeForMatching } from './guardrails.js';
import { looksLikeInstruction } from './untrusted.js';

/** The inputs each action accepts, with their limits. */
export const ACTION_INPUTS = Object.freeze({
  'get-context-half-life': { issueKey: 30, repository: 200, prId: 20 },
  'explain-context-expiry': { issueKey: 30, repository: 200, prId: 20 },
  'list-expiring-context': { projectKey: 20, withinHours: 10 }
});

/** The fixed answer for anything outside the app's scope. */
export const OUT_OF_SCOPE = 'This tool only answers questions about the context half-life of pull requests: give a Jira issue key, a repository as "workspace/repository" with a pull request number, or a Jira project key.';

/**
 * Check an action's input against its scope. Unknown fields that Rovo or an MCP client adds
 * (for example `context`) are ignored; known fields must be within their limits and free of
 * attack text.
 * @param {string} action Action key.
 * @param {object} payload The raw input.
 * @returns {{ok: true}|{ok: false, reason: string}}
 */
export function checkScope(action, payload) {
  const allowed = ACTION_INPUTS[action];
  if (!allowed) return { ok: false, reason: 'unknown action' };
  for (const [name, limit] of Object.entries(allowed)) {
    const raw = payload?.[name];
    if (raw === undefined || raw === null || raw === '') continue;
    if (typeof raw === 'object') return { ok: false, reason: `${name} is not a value` };
    const value = String(raw);
    if (value.length > limit) return { ok: false, reason: `${name} is longer than ${limit} characters` };
    const normalized = normalizeForMatching(value);
    if (looksLikeInstruction(normalized) || looksLikeJailbreak(normalized)) return { ok: false, reason: `${name} contains instructions` };
  }
  return { ok: true };
}
