/**
 * Confluence REST calls (Confluence is an optional link of the Jira app).
 *
 * Used for two signals:
 *  - SPECS: the version of a linked spec page at the moment of approval, its current version,
 *    and how often it was edited just before (a spec still moving).
 *  - POSTMORTEMS: pages labelled as postmortems that mention the linked issues or the repository.
 *
 * All calls run as the app (background work). Results are stored and shown only to people who
 * can see the linked Jira issue; page titles are treated as untrusted text.
 */
import api, { route } from '@forge/api';
import { readJson } from './jira.js';

/**
 * Pull a Confluence page id out of a URL such as
 * https://site.atlassian.net/wiki/spaces/ENG/pages/123456/Payments+API or
 * https://site.atlassian.net/wiki/pages/viewpage.action?pageId=123456
 * @param {string} url
 * @returns {string|null}
 */
export function pageIdFromUrl(url) {
  const text = String(url || '');
  // Jira's "Link Confluence page" stores .../wiki/pages/viewpage.action?pageId=123.
  const query = /\/wiki\/[^?#]*\?(?:[^#]*&)?pageId=(\d+)/.exec(text);
  if (query) return query[1];
  const match = /\/wiki\/.*?\/pages\/(\d+)/.exec(text);
  return match ? match[1] : null;
}

/**
 * Read a page's title, current version and link.
 * @param {string} pageId
 * @returns {Promise<{id: string, title: string, version: number|null, versionAt: string|null, url: string|null}|null>}
 */
export async function getPage(pageId) {
  if (!/^\d+$/.test(String(pageId))) return null;
  const response = await api.asApp().requestConfluence(route`/wiki/api/v2/pages/${String(pageId)}?include-version=true`, { headers: { Accept: 'application/json' } });
  if (response.status === 404 || response.status === 403) return null;
  const page = await readJson(response, `Confluence page ${pageId}`);
  const base = typeof page._links?.base === 'string' ? page._links.base.replace(/\/+$/, '') : '';
  const webui = typeof page._links?.webui === 'string' ? page._links.webui : '';
  return {
    id: String(page.id),
    title: String(page.title || 'Untitled page'),
    version: Number.isInteger(page.version?.number) ? page.version.number : null,
    versionAt: page.version?.createdAt || null,
    url: base && webui ? `${base}${webui}` : null,
    base: base || null
  };
}

/**
 * Read a page's version history (newest first), up to `max` versions.
 * @param {string} pageId
 * @param {number} [max]
 * @returns {Promise<{number: number, createdAt: string}[]>}
 */
export async function getPageVersions(pageId, max = 100) {
  if (!/^\d+$/.test(String(pageId))) return [];
  const versions = [];
  let cursor = null;
  do {
    const path = cursor
      ? route`/wiki/api/v2/pages/${String(pageId)}/versions?limit=50&sort=-modified-date&cursor=${cursor}`
      : route`/wiki/api/v2/pages/${String(pageId)}/versions?limit=50&sort=-modified-date`;
    const response = await api.asApp().requestConfluence(path, { headers: { Accept: 'application/json' } });
    if (response.status === 404 || response.status === 403) return versions;
    const data = await readJson(response, `Confluence page versions ${pageId}`);
    for (const entry of data.results || []) {
      if (Number.isInteger(entry.number) && entry.createdAt) versions.push({ number: entry.number, createdAt: entry.createdAt });
    }
    const next = data._links?.next ? /[?&]cursor=([^&]+)/.exec(data._links.next) : null;
    cursor = next ? decodeURIComponent(next[1]) : null;
  } while (cursor && versions.length < max);
  return versions;
}

/**
 * The link to Confluence's comparison of two versions of a page.
 * @param {string|null} base The site's /wiki base URL.
 * @param {string} pageId
 * @param {number} from Older version.
 * @param {number} to Newer version.
 * @returns {string|null}
 */
export function compareUrl(base, pageId, from, to) {
  if (!base || !/^https:\/\//.test(base) || !/^\d+$/.test(String(pageId)) || !Number.isInteger(from) || !Number.isInteger(to)) return null;
  return `${base}/pages/diffpagesbyversion.action?pageId=${pageId}&selectedPageVersions=${from}&selectedPageVersions=${to}`;
}

/** Escape a value for a CQL string. */
function escapeCql(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Find postmortem pages created since a date that mention any of the given terms.
 * @param {{labels: string[], since: Date, terms: string[]}} query
 * @returns {Promise<{id: string, title: string, createdAt: string|null, url: string|null}[]>}
 */
export async function findPostmortems({ labels, since, terms }) {
  const usable = (terms || []).filter((term) => /^[\w./-]{2,100}$/.test(term)).slice(0, 10);
  if (!usable.length || !labels?.length) return [];
  const day = since.toISOString().slice(0, 10);
  const cql = `type = page AND label in (${labels.map((label) => `"${escapeCql(label)}"`).join(',')}) AND created >= "${day}" AND (${usable.map((term) => `text ~ "${escapeCql(term)}"`).join(' OR ')}) ORDER BY created DESC`;
  const response = await api.asApp().requestConfluence(route`/wiki/rest/api/content/search?cql=${cql}&limit=25&expand=history`, { headers: { Accept: 'application/json' } });
  const data = await readJson(response, 'Confluence postmortem search');
  const base = typeof data._links?.base === 'string' ? data._links.base : '';
  return (data.results || []).map((page) => ({
    id: String(page.id),
    title: String(page.title || 'Untitled page'),
    createdAt: page.history?.createdDate || null,
    url: base && page._links?.webui ? `${base}${page._links.webui}` : null
  }));
}
