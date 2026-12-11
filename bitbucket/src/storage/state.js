/**
 * Storage of the Bitbucket app (Forge Key-Value Storage, app storage).
 *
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
const REPOS = 'repos';

/** Remember (or forget, when closed) an open pull request. */
export async function trackPullRequest({ workspaceUuid, repoUuid, id, state, destinationBranch, sourceCommit }, { store = kvs } = {}) {
  const key = `open:${repoUuid}`;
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
  return (await store.get(`open:${repoUuid}`)) || [];
}

/** All repositories with open pull requests. */
export async function trackedRepositories({ store = kvs } = {}) {
  return (await store.get(REPOS)) || [];
}

/** The last state from the Jira app. */
export async function saveState(pr, state, { store = kvs } = {}) {
  await store.set(`state:${prKey(pr)}`, { ...state, receivedAt: new Date().toISOString() });
}

export async function getState(pr, { store = kvs } = {}) {
  return (await store.get(`state:${prKey(pr)}`)) || null;
}

/** Note keys already posted, so the same expiry is never noted twice. */
export async function notePosted(pr, noteKey, { store = kvs } = {}) {
  return ((await store.get(`notes:${prKey(pr)}`)) || []).includes(noteKey);
}

export async function rememberNote(pr, noteKey, { store = kvs } = {}) {
  const key = `notes:${prKey(pr)}`;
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
