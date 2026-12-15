/**
 * Storage of the Bitbucket app (Forge Key-Value Storage, app storage).
 *
 *   (UUID braces are dropped from every key, see storageKey)
 *   open:<repoUuid>     open pull requests of a repository: { id, workspaceUuid, destinationBranch, sourceCommit }
 *   repos               repositories with open pull requests: [{ workspaceUuid, repoUuid }]
 *   state:<prKey>       the half-life the Jira app last computed (for the PR card)
 *   notes:<prKey>       note keys already posted on that pull request (one note per expiry)
 *   config              { jiraUrl }
 *   refresh-cursor      where the daily refresh continues
 * Secret: pairing-secret (encrypted, never returned to a browser)
 *
 * Every function takes an optional `store` so tests can pass a fake.
 */
import { kvs } from '@forge/kvs';
import { MAX_OPEN_PER_REPO } from '../config.js';
import { prKey } from '../shared/protocol.js';

export const SECRET_KEY = 'pairing-secret';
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

const REPOS = 'repos';

/** Remember (or forget, when closed) an open pull request. */
export async function trackPullRequest({ workspaceUuid, repoUuid, id, state, destinationBranch, sourceCommit }, { store = kvs } = {}) {
  const key = storageKey('open', repoUuid);
  const list = ((await store.get(key)) || []).filter((entry) => entry.id !== Number(id));
  const open = String(state || 'OPEN').toUpperCase() === 'OPEN';
  if (open) list.push({ id: Number(id), workspaceUuid, destinationBranch: destinationBranch || null, sourceCommit: sourceCommit || null });
  await store.set(key, list.slice(-MAX_OPEN_PER_REPO));
  const repos = (await store.get(REPOS)) || [];
  const listed = repos.some((repo) => repo.repoUuid === repoUuid);
  if (list.length && !listed) await store.set(REPOS, [...repos, { workspaceUuid, repoUuid }].slice(-500));
  if (!list.length && listed) await store.set(REPOS, repos.filter((repo) => repo.repoUuid !== repoUuid));
}

/** Open pull requests of a repository. */
export async function openPullRequests(repoUuid, { store = kvs } = {}) {
  return (await store.get(storageKey('open', repoUuid))) || [];
}

/** All repositories with open pull requests. */
export async function trackedRepositories({ store = kvs } = {}) {
  return (await store.get(REPOS)) || [];
}

/** The last state from the Jira app. */
export async function saveState(pr, state, { store = kvs } = {}) {
  prKey(pr);
  await store.set(storageKey('state', pr.workspaceUuid, pr.repoUuid, pr.id), { ...state, receivedAt: new Date().toISOString() });
}

export async function getState(pr, { store = kvs } = {}) {
  prKey(pr);
  return (await store.get(storageKey('state', pr.workspaceUuid, pr.repoUuid, pr.id))) || null;
}

/** Note keys already posted, so the same expiry is never noted twice. */
export async function notePosted(pr, noteKey, { store = kvs } = {}) {
  prKey(pr);
  return ((await store.get(storageKey('notes', pr.workspaceUuid, pr.repoUuid, pr.id))) || []).includes(noteKey);
}

export async function rememberNote(pr, noteKey, { store = kvs } = {}) {
  prKey(pr);
  const key = storageKey('notes', pr.workspaceUuid, pr.repoUuid, pr.id);
  const list = (await store.get(key)) || [];
  await store.set(key, [...list, noteKey].slice(-50));
}

/** Settings. */
export async function getConfig({ store = kvs } = {}) {
  return (await store.get('config')) || {};
}

export async function saveConfig(config, { store = kvs } = {}) {
  await store.set('config', config);
}

export async function getSecret({ store = kvs } = {}) {
  return (await store.getSecret(SECRET_KEY)) || null;
}

export async function setSecret(secret, { store = kvs } = {}) {
  await store.setSecret(SECRET_KEY, secret);
}

/** Where the daily refresh continues next time. */
export async function getRefreshCursor({ store = kvs } = {}) {
  return Number((await store.get('refresh-cursor')) || 0);
}

export async function saveRefreshCursor(value, { store = kvs } = {}) {
  await store.set('refresh-cursor', Number(value) || 0);
}
