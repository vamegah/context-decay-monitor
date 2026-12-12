/**
 * Storage for pull request records, in Forge Key-Value Storage (app storage).
 *
 * Keys:
 *   pr:<workspaceUuid>:<repoUuid>:<id>   one record per pull request (UUID braces dropped, see storageKey)
 *   ref:<workspace>:<repo>#<id>          maps a readable reference to the record key (lookups by slug)
 *   issue:<ISSUE-KEY>                    list of record keys linked to that Jira issue
 *   open-index                           list of record keys of open pull requests (hourly recompute)
 *   open-cursor                          where the hourly recompute continues next time
 *   config                               admin settings (base half-life, Bitbucket app URL)
 * Secret (kvs secret store, encrypted at rest, never returned to a browser):
 *   pairing-secret                       the HMAC secret shared with the Bitbucket app
 *
 * Personal data: records hold Atlassian account ids only, never names or emails.
 * Closed pull requests are kept for CLOSED_RECORD_TTL_DAYS, then Forge deletes them (TTL).
 *
 * Every function takes an optional `store` (default: the real kvs) so tests can pass a fake.
 */
import { kvs } from '@forge/kvs';
import { CLOSED_RECORD_TTL_DAYS, MAX_INDEXED_PRS } from '../config.js';
import { prKey } from '../shared/protocol.js';

export const SECRET_KEY = 'pairing-secret';
const CONFIG_KEY = 'config';
const OPEN_INDEX = 'open-index';
const OPEN_CURSOR = 'open-cursor';


/**
 * Make a Forge storage key from parts. Forge KVS keys may only contain letters, digits, spaces
 * and : . _ - # (pattern ^(?!\s+$)[a-zA-Z0-9:._\s-#]+$). Bitbucket UUIDs come in braces
 * ("{...}") and repository references contain "/", which Forge refuses with INVALID_KEY (seen
 * live 2026-12-12), so braces are dropped and any other character becomes "_".
 * @param {...(string|number)} parts
 * @returns {string}
 */
export function storageKey(...parts) {
  return parts.map((part) => String(part).replace(/[{}]/g, '').replace(/[^a-zA-Z0-9:._\s#-]/g, '_')).join(':');
}

/** The record key for a pull request identity. prKey checks the identity first. */
export function recordKey(pr) {
  prKey(pr);
  return storageKey('pr', pr.workspaceUuid, pr.repoUuid, pr.id);
}

/** The readable reference key, "ref:workspace:repo#12" (lower-cased slugs). */
export function refKey(workspaceSlug, repoSlug, id) {
  return storageKey('ref', String(workspaceSlug).toLowerCase(), `${String(repoSlug).toLowerCase()}#${id}`);
}

/**
 * Add a value to a stored list, keeping it unique and bounded (newest kept).
 * @returns {Promise<void>}
 */
async function addToList(store, key, value) {
  const list = (await store.get(key)) || [];
  if (list.includes(value)) return;
  list.push(value);
  await store.set(key, list.slice(-MAX_INDEXED_PRS));
}

/** Remove a value from a stored list. */
async function removeFromList(store, key, value) {
  const list = (await store.get(key)) || [];
  if (!list.includes(value)) return;
  await store.set(key, list.filter((entry) => entry !== value));
}

/**
 * Save a record and keep the indexes in step.
 * @param {object} record { key, pr, snapshot, issueKeys, result, notices, receivedAt }
 * @param {{store?: object}} [options]
 */
export async function saveRecord(record, { store = kvs } = {}) {
  const closed = String(record.pr?.state || 'OPEN').toUpperCase() !== 'OPEN';
  const options = closed ? { ttl: { value: CLOSED_RECORD_TTL_DAYS, unit: 'DAYS' } } : undefined;
  await (options ? store.set(record.key, record, options) : store.set(record.key, record));
  await store.set(refKey(record.pr.workspaceSlug || record.pr.workspaceUuid, record.pr.repoSlug || record.pr.repoUuid, record.pr.id), record.key, options);
  for (const issueKey of record.issueKeys || []) await addToList(store, storageKey('issue', issueKey), record.key);
  if (closed) await removeFromList(store, OPEN_INDEX, record.key);
  else await addToList(store, OPEN_INDEX, record.key);
}

/** Read one record by its key. */
export async function getRecord(key, { store = kvs } = {}) {
  if (!/^pr:/.test(String(key))) return null;
  return (await store.get(key)) || null;
}

/** Find a record by workspace and repository slug and PR id. */
export async function findRecordByRef(workspaceSlug, repoSlug, id, { store = kvs } = {}) {
  const key = await store.get(refKey(workspaceSlug, repoSlug, id));
  return key ? getRecord(key, { store }) : null;
}

/** All records linked to a Jira issue. */
export async function recordsForIssue(issueKey, { store = kvs } = {}) {
  const keys = (await store.get(storageKey('issue', String(issueKey).toUpperCase()))) || [];
  const records = [];
  for (const key of keys) {
    const record = await getRecord(key, { store });
    if (record) records.push(record);
  }
  return records;
}

/**
 * The next batch of open records for the hourly recompute, rotating through the index so every
 * record gets its turn even when there are more than one batch.
 * @param {number} size Batch size.
 * @returns {Promise<string[]>}
 */
export async function nextOpenBatch(size, { store = kvs } = {}) {
  const list = (await store.get(OPEN_INDEX)) || [];
  if (!list.length) return [];
  const start = Number((await store.get(OPEN_CURSOR)) || 0) % list.length;
  const batch = [];
  for (let i = 0; i < Math.min(size, list.length); i += 1) batch.push(list[(start + i) % list.length]);
  await store.set(OPEN_CURSOR, (start + batch.length) % list.length);
  return batch;
}

/** All open record keys (for list-expiring-context). */
export async function openRecordKeys({ store = kvs } = {}) {
  return (await store.get(OPEN_INDEX)) || [];
}

/** Admin settings. */
export async function getConfig({ store = kvs } = {}) {
  return (await store.get(CONFIG_KEY)) || {};
}

export async function saveConfig(config, { store = kvs } = {}) {
  await store.set(CONFIG_KEY, config);
}

/** The pairing secret (encrypted secret storage). */
export async function getSecret({ store = kvs } = {}) {
  return (await store.getSecret(SECRET_KEY)) || null;
}

export async function setSecret(secret, { store = kvs } = {}) {
  await store.setSecret(SECRET_KEY, secret);
}
