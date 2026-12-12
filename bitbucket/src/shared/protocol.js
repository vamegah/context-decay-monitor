/**
 * The signed message protocol between the two Context Decay apps.
 *
 * WHY TWO APPS: Forge cannot install one app on both a Bitbucket workspace and a Jira site
 * ("Workspace scopes can not be used with site scopes", seen on 2026-12-11). So the Bitbucket
 * app watches pull requests and the Jira app keeps the half-life model, the Jira UI and Rovo.
 * They talk through each other's Forge web trigger (an HTTPS URL that runs a function).
 *
 * WHY SIGNED: a web trigger URL can be called by anyone who knows it. Every message therefore
 * carries an HMAC-SHA256 signature made with a secret that only the two installations share
 * (set up once on the pairing pages). A message is accepted only when:
 *   1. the signature matches the exact body and timestamp,
 *   2. the timestamp is at most MAX_SKEW_MS old or in the future (blocks replays of old messages),
 *   3. the body is JSON with a known `type` and `version`.
 *
 * THIS FILE IS SHARED: the same file lives in both apps (jira/src/shared and bitbucket/src/shared).
 * A test fails if the two copies differ.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** Protocol version. Bump it when the message shape changes in a way old code cannot read. */
export const PROTOCOL_VERSION = 1;

/** Header names (lower case, because Forge passes web trigger headers in lower case). */
export const SIGNATURE_HEADER = 'x-cdm-signature';
export const TIMESTAMP_HEADER = 'x-cdm-timestamp';

/** How far a message timestamp may be from "now" before it is refused (5 minutes). */
export const MAX_SKEW_MS = 5 * 60 * 1000;

/** Largest message body accepted, in characters (Forge web trigger payloads are small anyway). */
export const MAX_BODY_CHARS = 200000;

/** The message types each direction may send. */
export const MESSAGE_TYPES = Object.freeze({
  /** Bitbucket -> Jira: the current state of one pull request. */
  PR_SNAPSHOT: 'pr-snapshot',
  /** Bitbucket -> Jira and Jira -> Bitbucket: a pairing test. */
  PING: 'ping',
  /** Jira -> Bitbucket: the computed half-life of one pull request, for the PR card. */
  PR_STATE: 'pr-state',
  /** Jira -> Bitbucket: post a note on a pull request because its context expired. */
  PR_NOTE: 'pr-note'
});

/**
 * Compute the signature of a message.
 * @param {string} secret The shared pairing secret.
 * @param {string} timestamp Milliseconds since 1970, as a string.
 * @param {string} body The exact JSON text that is sent.
 * @returns {string} "sha256=<hex>".
 */
export function sign(secret, timestamp, body) {
  return `sha256=${createHmac('sha256', String(secret)).update(`${timestamp}.${body}`).digest('hex')}`;
}

/**
 * Build the headers and body for an outgoing message.
 * @param {string} secret The shared pairing secret.
 * @param {object} message The message; `version` and `sentAt` are added here.
 * @param {() => number} [now] Clock, replaced in tests.
 * @returns {{body: string, headers: object}}
 */
export function signMessage(secret, message, now = Date.now) {
  if (!secret) throw new Error('The apps are not paired yet: no pairing secret is stored.');
  const timestamp = String(now());
  const body = JSON.stringify({ ...message, version: PROTOCOL_VERSION, sentAt: new Date(Number(timestamp)).toISOString() });
  return {
    body,
    headers: { 'Content-Type': 'application/json', [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: sign(secret, timestamp, body) }
  };
}

/**
 * Read one header from a Forge web trigger request. Forge gives headers as
 * `{ name: [value, ...] }` with lower-case names; plain strings are accepted too (tests).
 * @param {object} headers Request headers.
 * @param {string} name Lower-case header name.
 * @returns {string}
 */
export function headerValue(headers, name) {
  const value = headers?.[name] ?? headers?.[name.toLowerCase()];
  return String(Array.isArray(value) ? value[0] ?? '' : value ?? '');
}

/**
 * Check an incoming web trigger request and return the parsed message.
 * Never throws: the caller turns `{ ok: false }` into an HTTP error response.
 * @param {{body?: string, headers?: object}} request The Forge web trigger request.
 * @param {string|null} secret The stored pairing secret.
 * @param {{now?: () => number, allowedTypes?: string[]}} [options]
 * @returns {{ok: true, message: object}|{ok: false, status: number, error: string}}
 */
export function verifyRequest(request, secret, { now = Date.now, allowedTypes = Object.values(MESSAGE_TYPES) } = {}) {
  if (!secret) return { ok: false, status: 503, error: 'This app is not paired yet.' };
  const body = typeof request?.body === 'string' ? request.body : '';
  if (!body || body.length > MAX_BODY_CHARS) return { ok: false, status: 400, error: 'Missing or oversized body.' };

  const timestamp = headerValue(request.headers, TIMESTAMP_HEADER);
  const signature = headerValue(request.headers, SIGNATURE_HEADER);
  if (!/^\d{10,16}$/.test(timestamp) || !signature) return { ok: false, status: 401, error: 'Missing signature.' };
  if (Math.abs(now() - Number(timestamp)) > MAX_SKEW_MS) return { ok: false, status: 401, error: 'Stale or future timestamp.' };

  // Compare in constant time so the response time does not reveal how much of a guess was right.
  const expected = Buffer.from(sign(secret, timestamp, body));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, status: 401, error: 'Bad signature.' };

  let message;
  try {
    message = JSON.parse(body);
  } catch {
    return { ok: false, status: 400, error: 'Body is not JSON.' };
  }
  if (message?.version !== PROTOCOL_VERSION) return { ok: false, status: 400, error: `Unsupported protocol version ${message?.version}.` };
  if (!allowedTypes.includes(message?.type)) return { ok: false, status: 400, error: `Message type "${String(message?.type).slice(0, 30)}" is not accepted here.` };
  return { ok: true, message };
}

/**
 * A Forge web trigger response.
 * @param {number} statusCode HTTP status.
 * @param {object} payload JSON body.
 * @returns {{statusCode: number, headers: object, body: string}}
 */
export function respond(statusCode, payload) {
  return { statusCode, headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify(payload) };
}

/**
 * The identity of a pull request, used as a storage key on both sides.
 * Bitbucket UUIDs come wrapped in braces ("{...}"); they are kept as they are.
 * @param {{workspaceUuid: string, repoUuid: string, id: number|string}} pr
 * @returns {string} For example "{ws}:{repo}:12".
 */
export function prKey({ workspaceUuid, repoUuid, id }) {
  if (!workspaceUuid || !repoUuid || !/^\d+$/.test(String(id))) throw new Error('A pull request needs a workspace UUID, a repository UUID and a numeric id.');
  return `${workspaceUuid}:${repoUuid}:${id}`;
}
