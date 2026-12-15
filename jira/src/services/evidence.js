/**
 * Gather the Jira-side evidence for one pull request, for its go (approval) moment.
 *
 * Signals read here (the Bitbucket app sends the PR, CI and target-branch signals):
 *  - LINKED ISSUES: keys found in the PR (title, branch, commits). For each: blockers that were
 *    added or reopened after the approval.
 *  - SPECS: Confluence pages linked from those issues (Jira remote links) or from the PR
 *    description. For each: the version current at approval time, the version now, and how
 *    often it was edited in the week before (spec churn).
 *  - INCIDENTS: incident issues in the related Jira projects, created after the approval or in
 *    the week before it (incident history).
 *  - POSTMORTEMS: Confluence pages labelled as postmortems that mention an issue key or the
 *    repository, created after the approval.
 *  - AVAILABILITY: whether each approver's Atlassian account is still active (the Bitbucket app
 *    adds whether they are still a workspace member).
 *
 * Every read is wrapped: one failing source becomes an entry in `unavailable` and never stops
 * the others. The readers are passed in (`ctx`) so tests can use fakes.
 */
import {
  getBlockerHistory,
  getIssueAsApp,
  getRemoteLinksAsApp,
  isAccountActive,
  searchAsApp
} from './jira.js';
import { compareUrl, findPostmortems, getPage, getPageVersions, pageIdFromUrl } from './confluence.js';
import { INCIDENT_ISSUE_TYPES, INCIDENT_LABELS, POSTMORTEM_PAGE_LABELS } from '../config.js';
import { toDate } from '../domain/decay.js';

/** The real readers. Tests pass their own object with the same names. */
export const defaultContext = Object.freeze({
  getIssueAsApp,
  getBlockerHistory,
  getRemoteLinksAsApp,
  searchAsApp,
  isAccountActive,
  getPage,
  getPageVersions,
  findPostmortems
});

const DAY_MS = 86400000;

/** Most linked issues, specs and blockers read per pull request (each is one or two calls). */
const MAX_ISSUES = 10;
const MAX_SPECS = 10;
const MAX_BLOCKERS = 20;

/**
 * JQL date-time literal ("2026/12/10 14:05"), in UTC.
 * @param {Date} date
 * @returns {string}
 */
function jqlDate(date) {
  const iso = date.toISOString();
  return `${iso.slice(0, 10).replace(/-/g, '/')} ${iso.slice(11, 16)}`;
}

/**
 * Blockers from an issue's links ("is blocked by"), with their browse URLs.
 * @param {object} issue Raw Jira issue.
 * @returns {{key: string, url: string|null}[]}
 */
function blockersOf(issue) {
  const base = issue?.self ? new URL(issue.self).origin : '';
  return (issue?.fields?.issuelinks || [])
    .filter((link) => link.inwardIssue && /blocked by|depends on/i.test(link.type?.inward || ''))
    .map((link) => ({ key: link.inwardIssue.key, url: base ? `${base}/browse/${link.inwardIssue.key}` : null }));
}

/**
 * Blockers ADDED to an issue, with the time, from its changelog ("Link" items).
 * @param {object} issue Raw Jira issue with changelog.
 * @returns {{key: string, at: string, url: string|null}[]}
 */
function blockersAddedFrom(issue) {
  const base = issue?.self ? new URL(issue.self).origin : '';
  const added = [];
  for (const history of issue?.changelog?.histories || []) {
    for (const item of history.items || []) {
      const text = String(item.toString || '');
      const match = /is blocked by ([A-Z][A-Z0-9_]+-\d+)/i.exec(text);
      if (item.field === 'Link' && match) added.push({ key: match[1].toUpperCase(), at: history.created, url: base ? `${base}/browse/${match[1].toUpperCase()}` : null });
    }
  }
  return added;
}

/**
 * Was this blocker reopened after `goAt`? A reopen shows in the changelog as the resolution
 * being cleared (from a value to empty), which works for any workflow.
 * @param {object} history Raw blocker issue with changelog.
 * @param {Date} goAt Approval moment.
 * @returns {{at: string, from: string, to: string}|null}
 */
function reopenedAfter(history, goAt) {
  for (const entry of history?.changelog?.histories || []) {
    if (!(toDate(entry.created) > goAt)) continue;
    const cleared = (entry.items || []).find((item) => item.field === 'resolution' && item.fromString && !item.toString);
    if (cleared) {
      const status = (entry.items || []).find((item) => item.field === 'status');
      return { at: entry.created, from: status?.fromString || cleared.fromString, to: status?.toString || 'not resolved' };
    }
  }
  return null;
}

/**
 * Gather all Jira and Confluence evidence for one pull request.
 * @param {object} snapshot The pull request snapshot.
 * @param {Date} goAt The approval moment.
 * @param {object} [ctx] Readers (see defaultContext).
 * @returns {Promise<object>} Evidence in the shape computeContext expects, plus `linkedIssues`.
 */
export async function gatherEvidence(snapshot, goAt, ctx = defaultContext) {
  const unavailable = [];
  const fail = (signal, label, error) => unavailable.push({ signal, reason: `${label} could not be read: ${String(error?.message || error).slice(0, 200)}` });

  // ---- Linked issues and blockers ----
  const keys = [...new Set((snapshot.pr?.issueKeys || []).map((key) => String(key).toUpperCase()))].slice(0, MAX_ISSUES);
  const issues = [];
  const projects = new Set();
  const specLinks = new Map();
  let blockerReads = 0;
  for (const key of keys) {
    let raw;
    try {
      raw = await ctx.getIssueAsApp(key);
    } catch (error) {
      fail('blockers', `Issue ${key}`, error);
      continue;
    }
    if (!raw) continue;
    if (raw.fields?.project?.key) projects.add(raw.fields.project.key);
    const base = raw.self ? new URL(raw.self).origin : '';
    const entry = { key: raw.key, summary: raw.fields?.summary || '', url: base ? `${base}/browse/${raw.key}` : null, blockersAdded: blockersAddedFrom(raw), blockersReopened: [] };
    for (const blocker of blockersOf(raw)) {
      if (blockerReads >= MAX_BLOCKERS) break;
      blockerReads += 1;
      try {
        const reopened = reopenedAfter(await ctx.getBlockerHistory(blocker.key), goAt);
        if (reopened) entry.blockersReopened.push({ key: blocker.key, url: blocker.url, ...reopened });
      } catch (error) {
        fail('blockers', `Blocker ${blocker.key}`, error);
      }
    }
    issues.push(entry);
    try {
      for (const link of await ctx.getRemoteLinksAsApp(key)) {
        const id = pageIdFromUrl(link.url);
        if (id && !specLinks.has(id)) specLinks.set(id, link.url);
      }
    } catch (error) {
      fail('specs', `Remote links of ${key}`, error);
    }
  }
  if (!keys.length) unavailable.push({ signal: 'blockers', reason: 'The pull request names no Jira issue key, so no blockers or Jira specs could be linked.' });

  // Specs linked straight from the PR description.
  for (const url of snapshot.pr?.specLinks || []) {
    const id = pageIdFromUrl(url);
    if (id && !specLinks.has(id)) specLinks.set(id, url);
  }

  // ---- Specs: version at approval, version now, churn before approval ----
  const specs = [];
  for (const pageId of [...specLinks.keys()].slice(0, MAX_SPECS)) {
    try {
      const page = await ctx.getPage(pageId);
      if (!page) continue;
      const versions = await ctx.getPageVersions(pageId);
      const atGo = versions.filter((version) => toDate(version.createdAt) <= goAt).sort((a, b) => b.number - a.number)[0];
      const weekBefore = new Date(goAt.getTime() - 7 * DAY_MS);
      const editsBeforeGo7d = versions.filter((version) => {
        const when = toDate(version.createdAt);
        return when > weekBefore && when <= goAt;
      }).length;
      const versionAtGo = atGo?.number ?? null;
      specs.push({
        pageId,
        title: page.title,
        url: page.url,
        versionAtGo,
        currentVersion: page.version,
        currentAt: page.versionAt,
        editsBeforeGo7d,
        compareUrl: versionAtGo && page.version && page.version > versionAtGo ? compareUrl(page.base, pageId, versionAtGo, page.version) : null
      });
    } catch (error) {
      fail('specs', `Spec page ${pageId}`, error);
    }
  }

  // ---- Incidents in the related projects ----
  const incidents = [];
  let incidentsBeforeGo7d = 0;
  if (projects.size) {
    const projectList = [...projects].join(',');
    const since = new Date(goAt.getTime() - 7 * DAY_MS);
    const labels = INCIDENT_LABELS.join(',');
    const withTypes = `project in (${projectList}) AND (issuetype in (${INCIDENT_ISSUE_TYPES.map((type) => `"${type}"`).join(',')}) OR labels in (${labels})) AND created >= "${jqlDate(since)}" ORDER BY created DESC`;
    const labelsOnly = `project in (${projectList}) AND labels in (${labels}) AND created >= "${jqlDate(since)}" ORDER BY created DESC`;
    let found = null;
    try {
      found = await ctx.searchAsApp(withTypes);
    } catch (error) {
      // A site without an "Incident" issue type rejects the first query with 400; labels still work.
      if (error?.status === 400) {
        try {
          found = await ctx.searchAsApp(labelsOnly);
        } catch (second) {
          fail('incidents', 'Incident search', second);
        }
      } else {
        fail('incidents', 'Incident search', error);
      }
    }
    for (const issue of found || []) {
      const created = toDate(issue.fields?.created);
      if (!created) continue;
      const base = issue.self ? new URL(issue.self).origin : '';
      if (created > goAt) incidents.push({ key: issue.key, createdAt: created.toISOString(), url: base ? `${base}/browse/${issue.key}` : null });
      else incidentsBeforeGo7d += 1;
    }
  } else {
    unavailable.push({ signal: 'incidents', reason: 'No linked Jira project, so incident history could not be checked.' });
  }

  // ---- Postmortems that mention an issue key or the repository ----
  let postmortems = [];
  const terms = [...keys, snapshot.pr?.repoSlug].filter(Boolean);
  if (terms.length) {
    try {
      postmortems = (await ctx.findPostmortems({ labels: [...POSTMORTEM_PAGE_LABELS], since: goAt, terms })).filter((page) => toDate(page.createdAt) > goAt);
    } catch (error) {
      fail('incidents', 'Postmortem search (Confluence)', error);
    }
  }

  // ---- Approver availability (Atlassian account active) ----
  const approvers = [];
  for (const reviewer of (snapshot.reviewers || []).filter((entry) => entry.approved).slice(0, 10)) {
    let jiraActive = null;
    try {
      jiraActive = await ctx.isAccountActive(reviewer.accountId);
    } catch (error) {
      fail('availability', 'An approver\'s account status', error);
    }
    approvers.push({ accountId: reviewer.accountId, stillMember: typeof reviewer.stillMember === 'boolean' ? reviewer.stillMember : null, jiraActive });
  }

  return { linkedIssues: issues.map((issue) => issue.key), issues, specs, incidents, incidentsBeforeGo7d, postmortems, approvers, unavailable };
}
