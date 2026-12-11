/**
 * Jira REST calls.
 *
 * TWO IDENTITIES, ON PURPOSE:
 *  - Background work (the web trigger from Bitbucket, the hourly recompute) has no signed-in
 *    user, so it must call Jira as the app (`asApp`). Its results are STORED, never shown
 *    directly to anyone.
 *  - Everything a person sees (issue panel, Rovo, MCP) first checks, AS THAT PERSON (`asUser`),
 *    that they can see the Jira issues the stored data belongs to (`visibleIssueKeys`).
 *
 * The only writes are expiry comments (`addComment`). A contract test keeps it that way.
 */
import api, { route } from '@forge/api';

/** A Jira issue key such as PAY-12. */
export const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

/**
 * Read a response as JSON, or throw an error that carries the HTTP status.
 * @param {Response} response
 * @param {string} label Name of the call, for the error message.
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

/** Fields read for every linked issue. */
const ISSUE_FIELDS = 'summary,status,issuelinks,fixVersions,project,resolution';

/**
 * Read one issue as the app, with its changelog (for blockers added after the approval).
 * @param {string} key Issue key.
 * @returns {Promise<object|null>} The raw issue, or null when it does not exist.
 */
export async function getIssueAsApp(key) {
  if (!ISSUE_KEY.test(String(key))) return null;
  const response = await api.asApp().requestJira(route`/rest/api/3/issue/${key}?fields=${ISSUE_FIELDS}&expand=changelog`, { headers: { Accept: 'application/json' } });
  if (response.status === 404) return null;
  return readJson(response, `Jira issue ${key}`);
}

/**
 * Read a blocker's changelog as the app (to find a resolution that was removed: a reopen).
 * @param {string} key Issue key.
 * @returns {Promise<object|null>}
 */
export async function getBlockerHistory(key) {
  if (!ISSUE_KEY.test(String(key))) return null;
  const response = await api.asApp().requestJira(route`/rest/api/3/issue/${key}?fields=status,resolution&expand=changelog`, { headers: { Accept: 'application/json' } });
  if (response.status === 404) return null;
  return readJson(response, `Jira issue ${key}`);
}

/**
 * Read the remote links of an issue as the app (Confluence specs are often linked this way).
 * @param {string} key Issue key.
 * @returns {Promise<{url: string, title: string}[]>}
 */
export async function getRemoteLinksAsApp(key) {
  if (!ISSUE_KEY.test(String(key))) return [];
  const response = await api.asApp().requestJira(route`/rest/api/3/issue/${key}/remotelink`, { headers: { Accept: 'application/json' } });
  if (response.status === 404) return [];
  const links = await readJson(response, `Jira remote links ${key}`);
  return (Array.isArray(links) ? links : []).map((link) => ({ url: link.object?.url || '', title: link.object?.title || '' })).filter((link) => link.url);
}

/**
 * Run a JQL search as the app (incident history). Reads at most `max` issues.
 * @param {string} jql The query.
 * @param {number} [max] Most issues.
 * @returns {Promise<{key: string, fields: object}[]>}
 */
export async function searchAsApp(jql, max = 50) {
  const response = await api.asApp().requestJira(route`/rest/api/3/search/jql?jql=${jql}&maxResults=${Math.min(100, max)}&fields=summary,created,issuetype,priority`, { headers: { Accept: 'application/json' } });
  const data = await readJson(response, 'Jira incident search');
  return data.issues || [];
}

/**
 * Is this Atlassian account active? Read as the app (needs read:jira-user).
 * @param {string} accountId
 * @returns {Promise<boolean|null>} null when it cannot be told.
 */
export async function isAccountActive(accountId) {
  if (!/^[\w:-]{10,128}$/.test(String(accountId || ''))) return null;
  const response = await api.asApp().requestJira(route`/rest/api/3/user?accountId=${accountId}`, { headers: { Accept: 'application/json' } });
  if (response.status === 404) return false;
  const user = await readJson(response, 'Jira user');
  return typeof user.active === 'boolean' ? user.active : null;
}

/**
 * Add a comment to an issue as the app: the expiry notice. The only Jira write in this app.
 * @param {string} key Issue key.
 * @param {object} adf Comment body in Atlassian Document Format.
 * @returns {Promise<{id: string|null}>}
 */
export async function addComment(key, adf) {
  if (!ISSUE_KEY.test(String(key))) throw new Error(`"${String(key).slice(0, 20)}" is not a Jira issue key.`);
  const response = await api.asApp().requestJira(route`/rest/api/3/issue/${key}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: adf })
  });
  const data = await readJson(response, `Jira comment on ${key}`);
  return { id: data.id || null };
}

/**
 * Which of these issues can the CURRENT USER see? One JQL search as the user: Jira only returns
 * issues the person may browse, so the answer follows their permissions exactly.
 * @param {string[]} keys Issue keys.
 * @returns {Promise<Set<string>>}
 */
export async function visibleIssueKeys(keys) {
  const valid = [...new Set((keys || []).map((key) => String(key).toUpperCase()).filter((key) => ISSUE_KEY.test(key)))].slice(0, 100);
  if (!valid.length) return new Set();
  const response = await api.asUser().requestJira(route`/rest/api/3/search/jql?jql=${`key in (${valid.join(',')})`}&maxResults=100&fields=summary`, { headers: { Accept: 'application/json' } });
  // A key that does not exist makes JQL answer 400; then check the keys one by one.
  if (response.status === 400) {
    const seen = new Set();
    for (const key of valid) {
      const single = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=summary`, { headers: { Accept: 'application/json' } });
      if (single.ok) seen.add(key);
    }
    return seen;
  }
  const data = await readJson(response, 'Jira visibility check');
  return new Set((data.issues || []).map((issue) => issue.key));
}

/**
 * Read one issue AS THE USER (issue panel): summary and fix versions. null when not visible.
 * @param {string} key Issue key.
 * @returns {Promise<object|null>}
 */
export async function getIssueAsUser(key) {
  if (!ISSUE_KEY.test(String(key))) return null;
  const response = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=summary,fixVersions,project`, { headers: { Accept: 'application/json' } });
  if (response.status === 404 || response.status === 403) return null;
  return readJson(response, `Jira issue ${key}`);
}

/**
 * Issue keys in a fix version, AS THE USER (release candidates).
 * @param {string} versionId Numeric fix version id.
 * @returns {Promise<string[]>}
 */
export async function issuesInVersionAsUser(versionId) {
  if (!/^\d+$/.test(String(versionId))) return [];
  const response = await api.asUser().requestJira(route`/rest/api/3/search/jql?jql=${`fixVersion = ${versionId}`}&maxResults=100&fields=summary`, { headers: { Accept: 'application/json' } });
  const data = await readJson(response, 'Jira fix version search');
  return (data.issues || []).map((issue) => issue.key);
}

/**
 * Issue keys of a project, AS THE USER (list-expiring-context). Most recently updated first.
 * @param {string} projectKey Project key.
 * @returns {Promise<string[]>}
 */
export async function issuesInProjectAsUser(projectKey) {
  if (!/^[A-Z][A-Z0-9_]+$/.test(String(projectKey))) return [];
  const response = await api.asUser().requestJira(route`/rest/api/3/search/jql?jql=${`project = ${projectKey} ORDER BY updated DESC`}&maxResults=100&fields=summary`, { headers: { Accept: 'application/json' } });
  const data = await readJson(response, 'Jira project search');
  return (data.issues || []).map((issue) => issue.key);
}

/**
 * Is the current user a Jira administrator? (Admin page actions.)
 * @returns {Promise<boolean>}
 */
export async function userIsJiraAdmin() {
  const response = await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, { headers: { Accept: 'application/json' } });
  const data = await readJson(response, 'Jira permission check');
  return Boolean(data.permissions?.ADMINISTER?.havePermission);
}
