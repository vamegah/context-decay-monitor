// The signed protocol between the two apps. The same file must live in both apps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAX_SKEW_MS, MESSAGE_TYPES, PROTOCOL_VERSION, SIGNATURE_HEADER, TIMESTAMP_HEADER, prKey, respond, sign, signMessage, verifyRequest } from '../src/shared/protocol.js';

const SECRET = 'a'.repeat(64);
const NOW = 1765400000000;
const clock = () => NOW;

/** Turn signMessage output into a Forge-style web trigger request (headers as arrays). */
function asRequest({ body, headers }) {
  return { method: 'POST', body, headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), [value]])) };
}

test('a signed message verifies and keeps its content', () => {
  const signed = signMessage(SECRET, { type: MESSAGE_TYPES.PING, hello: 'world' }, clock);
  const result = verifyRequest(asRequest(signed), SECRET, { now: clock });
  assert.equal(result.ok, true);
  assert.equal(result.message.hello, 'world');
  assert.equal(result.message.version, PROTOCOL_VERSION);
  assert.equal(result.message.sentAt, new Date(NOW).toISOString());
});

test('a changed body, a wrong secret or a missing signature is refused with 401', () => {
  const signed = signMessage(SECRET, { type: MESSAGE_TYPES.PING }, clock);
  const tampered = asRequest({ ...signed, body: signed.body.replace('ping', 'pr-note') });
  assert.equal(verifyRequest(tampered, SECRET, { now: clock }).status, 401);
  assert.equal(verifyRequest(asRequest(signed), 'b'.repeat(64), { now: clock }).status, 401);
  const unsigned = asRequest(signed);
  delete unsigned.headers[SIGNATURE_HEADER];
  assert.equal(verifyRequest(unsigned, SECRET, { now: clock }).status, 401);
});

test('an old or future timestamp is refused (replay protection)', () => {
  const signed = signMessage(SECRET, { type: MESSAGE_TYPES.PING }, clock);
  assert.equal(verifyRequest(asRequest(signed), SECRET, { now: () => NOW + MAX_SKEW_MS + 1 }).error, 'Stale or future timestamp.');
  assert.equal(verifyRequest(asRequest(signed), SECRET, { now: () => NOW - MAX_SKEW_MS - 1 }).error, 'Stale or future timestamp.');
});

test('an unpaired app, a type not accepted here, or a non-JSON body is refused', () => {
  const signed = signMessage(SECRET, { type: MESSAGE_TYPES.PR_NOTE }, clock);
  assert.equal(verifyRequest(asRequest(signed), null, { now: clock }).status, 503);
  assert.equal(verifyRequest(asRequest(signed), SECRET, { now: clock, allowedTypes: [MESSAGE_TYPES.PR_SNAPSHOT] }).status, 400);
  const timestamp = String(NOW);
  const body = 'not json';
  const raw = { method: 'POST', body, headers: { [TIMESTAMP_HEADER]: [timestamp], [SIGNATURE_HEADER]: [sign(SECRET, timestamp, body)] } };
  assert.equal(verifyRequest(raw, SECRET, { now: clock }).error, 'Body is not JSON.');
  assert.throws(() => signMessage(null, { type: 'ping' }), /not paired/);
});

test('pull request keys need both UUIDs and a numeric id; responses are JSON', () => {
  assert.equal(prKey({ workspaceUuid: '{w}', repoUuid: '{r}', id: 4 }), '{w}:{r}:4');
  assert.throws(() => prKey({ workspaceUuid: '{w}', repoUuid: '', id: 4 }));
  assert.throws(() => prKey({ workspaceUuid: '{w}', repoUuid: '{r}', id: 'x' }));
  assert.deepEqual(JSON.parse(respond(200, { ok: true }).body), { ok: true });
});

test('the protocol file is identical in the Jira and the Bitbucket app', () => {
  const jira = readFileSync(new URL('../src/shared/protocol.js', import.meta.url), 'utf8');
  const bitbucket = readFileSync(new URL('../../bitbucket/src/shared/protocol.js', import.meta.url), 'utf8');
  assert.equal(bitbucket, jira);
});
