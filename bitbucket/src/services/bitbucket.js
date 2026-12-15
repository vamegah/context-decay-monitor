/**
 * Bitbucket Cloud REST calls (API 2.0).
 *
 * Product events (pull request, push, build status) arrive without a signed-in user, so these
 * calls run as the app (`asApp`). The app never shows this data to a person directly: it goes
 * to the Jira app, which checks each person's Jira access before showing anything, and to the
 * PR card, which only renders on a pull request page the viewer already has open.
 *
 * Workspace and repository UUIDs ("{...}") are accepted wherever Bitbucket takes a slug; the
 * `route` tag URL-encodes the braces.
 *
 * The only write is `postComment` (the expiry note). A test keeps it that way.
 */
import api, { route } from '@forge/api';

/**
 * Read a response as JSON, or throw an error that carries the HTTP status.
 * @param {Response} response
 * @param {string} label
 * @returns {Promise<object>}
 */
export async function readJson(response, label) {
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`${label} failed (${response.status}): ${text.slice(0, 300)}`);
    error.status = response.status;
    throw error;
  }
  return text ? JSON.parse(text) : {};
}

/** A Bitbucket UUID in braces, or a slug. */
const ID = /^(\{[0-9a-f-]{36}\}|[\w.-]{1,100})$/i;

function checkIds(...values) {
  for (const value of values) if (!ID.test(String(value))) throw new Error(`"${String(value).slice(0, 40)}" is not a Bitbucket workspace or repository id.`);
}

/**
 * Read a paged Bitbucket list up to `max` values. Each answer's `next` link carries a `page`
 * value: a number on most lists, an opaque token on cursor lists such as pull request commits
 * ("page=1" there answers 400 "Invalid page", seen live 2026-12-12). So the first call sends no
 * page, and each next call sends exactly the `page` value from `next`. (The `next` URL itself
 * cannot be called: `route` would URL-encode its slashes.)
 * @param {(page: string|null) => Promise<Response>} request Makes the call for one page.
 * @param {number} max Most values.
 * @param {string} label
 * @returns {Promise<{values: object[], truncated: boolean}>}
 */
async function paged(request, max, label) {
  const values = [];
  let page = null;
  for (let calls = 0; calls < 20; calls += 1) {
    const data = await readJson(await request(page), label);
    values.push(...(data.values || []));
    let next = null;
    try { next = data.next ? new URL(data.next).searchParams.get('page') : null; } catch { next = null; }
    if (!next || values.length >= max) return { values: values.slice(0, max), truncated: Boolean(data.next) || values.length > max };
    page = next;
  }
  return { values: values.slice(0, max), truncated: true };
}

/** One pull request. */
export async function getPullRequest(workspace, repo, id) {
  checkIds(workspace, repo);
  const response = await api.asApp().requestBitbucket(route`/2.0/repositories/${workspace}/${repo}/pullrequests/${String(id)}`, { headers: { Accept: 'application/json' } });
  return readJson(response, `Pull request ${id}`);
}

/** The commits of a pull request, newest first. */
export async function getPullRequestCommits(workspace, repo, id, max) {
  checkIds(workspace, repo);
  return paged((page) => api.asApp().requestBitbucket((page ? route`/2.0/repositories/${workspace}/${repo}/pullrequests/${String(id)}/commits?pagelen=50&page=${page}` : route`/2.0/repositories/${workspace}/${repo}/pullrequests/${String(id)}/commits?pagelen=50`), { headers: { Accept: 'application/json' } }), max, 'Pull request commits');
}

/** The build statuses of a pull request (its commits). */
export async function getPullRequestStatuses(workspace, repo, id, max) {
  checkIds(workspace, repo);
  return paged((page) => api.asApp().requestBitbucket((page ? route`/2.0/repositories/${workspace}/${repo}/pullrequests/${String(id)}/statuses?pagelen=50&page=${page}` : route`/2.0/repositories/${workspace}/${repo}/pullrequests/${String(id)}/statuses?pagelen=50`), { headers: { Accept: 'application/json' } }), max, 'Pull request build statuses');
}

/** The newest commits on a branch. */
export async function getBranchCommits(workspace, repo, branch, max) {
  checkIds(workspace, repo);
  return paged((page) => api.asApp().requestBitbucket((page ? route`/2.0/repositories/${workspace}/${repo}/commits/${String(branch)}?pagelen=50&page=${page}` : route`/2.0/repositories/${workspace}/${repo}/commits/${String(branch)}?pagelen=50`), { headers: { Accept: 'application/json' } }), max, `Commits of ${branch}`);
}

/** The files a commit changed (against its first parent). */
export async function getCommitFiles(workspace, repo, hash) {
  checkIds(workspace, repo);
  if (!/^[0-9a-f]{7,64}$/i.test(String(hash))) return [];
  const { values } = await paged((page) => api.asApp().requestBitbucket((page ? route`/2.0/repositories/${workspace}/${repo}/diffstat/${String(hash)}?pagelen=100&page=${page}` : route`/2.0/repositories/${workspace}/${repo}/diffstat/${String(hash)}?pagelen=100`), { headers: { Accept: 'application/json' } }), 300, `Files of ${hash}`);
  return [...new Set(values.flatMap((entry) => [entry.new?.path, entry.old?.path]).filter(Boolean))];
}

/**
 * Is this account still a member of the workspace?
 * @returns {Promise<boolean|null>} null when it cannot be told (for example a missing scope).
 */
export async function isWorkspaceMember(workspace, accountId) {
  checkIds(workspace);
  if (!/^[\w:-]{10,128}$/.test(String(accountId || ''))) return null;
  const response = await api.asApp().requestBitbucket(route`/2.0/workspaces/${workspace}/members/${String(accountId)}`, { headers: { Accept: 'application/json' } });
  if (response.status === 404) return false;
  if (!response.ok) return null;
  return true;
}

/**
 * The workspace permission of an account ("owner", "collaborator", "member"), read as the app.
 * Used to check that the person on the settings page is a workspace admin.
 * @returns {Promise<string|null>}
 */
export async function workspacePermission(workspace, accountId) {
  checkIds(workspace);
  if (!/^[\w:-]{10,128}$/.test(String(accountId || ''))) return null;
  const response = await api.asApp().requestBitbucket(route`/2.0/workspaces/${workspace}/permissions?q=${`user.account_id="${accountId}"`}`, { headers: { Accept: 'application/json' } });
  const data = await readJson(response, 'Workspace permission');
  return data.values?.[0]?.permission || null;
}

/**
 * Post a comment on a pull request: the expiry note. The only Bitbucket write in this app.
 * @param {string} workspace
 * @param {string} repo
 * @param {number} id
 * @param {string} markdown Comment text (Bitbucket Markdown), already escaped by the Jira app.
 * @returns {Promise<{id: number|null}>}
 */
export async function postComment(workspace, repo, id, markdown) {
  checkIds(workspace, repo);
  if (!/^\d+$/.test(String(id))) throw new Error('A pull request id is a number.');
  const response = await api.asApp().requestBitbucket(route`/2.0/repositories/${workspace}/${repo}/pullrequests/${String(id)}/comments`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: { raw: String(markdown).slice(0, 8000) } })
  });
  const data = await readJson(response, `Comment on pull request ${id}`);
  return { id: data.id ?? null };
}
