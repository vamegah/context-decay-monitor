/**
 * Resolver of the Jira issue panel "Context Half-Life".
 *
 * It shows the pull requests linked to the open issue with their freshness, half-life, hours
 * left and the reasons; and, for each fix version of the issue (a release candidate), the
 * release's weakest context: the pull request that expires first.
 *
 * Reads run AS THE VIEWER: the issue and the issues of each fix version are read with the
 * viewer's permissions, and only records of issues the viewer can see are returned.
 */
import resolverPackage from '@forge/resolver';
import { getIssueAsUser, issuesInVersionAsUser } from '../services/jira.js';
import { recordsForIssue } from '../storage/records.js';
import { toView } from '../domain/view.js';
import { screenText } from '../domain/guardrails.js';
import { LOG_PREFIX } from '../config.js';

// @forge/resolver is CommonJS: under ES modules its class is on `.default`.
const Resolver = resolverPackage.default ?? resolverPackage;

/** The real readers. */
export const defaultDeps = Object.freeze({ getIssueAsUser, issuesInVersionAsUser, recordsForIssue });

/** A view with its source-derived sentences screened (guardrails 1-3). */
function screened(view) {
  const text = (value) => (typeof value === 'string' ? screenText(value).text : value);
  return { ...view, summary: text(view.summary), reasons: view.reasons.map((reason) => ({ ...reason, text: text(reason.text) })), factors: view.factors.map((factor) => ({ ...factor, text: text(factor.text) })) };
}

/** Most fix versions summarised per issue. */
const MAX_VERSIONS = 3;

/**
 * Summarise the pull requests of one release candidate (fix version).
 * @param {{id: string, name: string}} version
 * @param {object[]} views Views of the release's pull requests.
 */
export function releaseSummary(version, views) {
  const open = views.filter((view) => ['fresh', 'decaying', 'expired'].includes(view.status));
  const expired = open.filter((view) => view.status === 'expired');
  const ranked = [...open].sort((a, b) => (a.hoursLeft ?? 0) - (b.hoursLeft ?? 0));
  const weakest = ranked[0] || null;
  return {
    id: version.id,
    name: version.name,
    pullRequests: open.length,
    expired: expired.length,
    weakest: weakest ? { pr: weakest.pr, status: weakest.status, hoursLeft: weakest.hoursLeft, summary: weakest.summary } : null,
    halfLifeHours: weakest ? weakest.halfLifeHours : null
  };
}

/**
 * The panel data for one issue.
 * @param {string} issueKey The issue the panel is on.
 * @param {object} [deps]
 * @returns {Promise<{issueKey: string, visible: boolean, pullRequests: object[], releases: object[]}>}
 */
export async function issueContext(issueKey, deps = defaultDeps) {
  const issue = await deps.getIssueAsUser(issueKey);
  if (!issue) return { issueKey, visible: false, pullRequests: [], releases: [] };
  const pullRequests = (await deps.recordsForIssue(issueKey)).map((record) => screened(toView(record))).sort((a, b) => (a.hoursLeft ?? Infinity) - (b.hoursLeft ?? Infinity));

  const releases = [];
  for (const version of (issue.fields?.fixVersions || []).slice(0, MAX_VERSIONS)) {
    const keys = await deps.issuesInVersionAsUser(version.id);
    const seen = new Map();
    for (const key of keys) for (const record of await deps.recordsForIssue(key)) seen.set(record.key, record);
    releases.push(releaseSummary({ id: version.id, name: version.name }, [...seen.values()].map((record) => toView(record))));
  }
  return { issueKey, visible: true, pullRequests, releases };
}

const resolver = new Resolver();
resolver.define('getIssueContext', async ({ context }) => {
  const key = String(context?.extension?.issue?.key || '');
  try {
    return await issueContext(key);
  } catch (error) {
    console.error(LOG_PREFIX, 'issue panel failed', { key, message: error?.message });
    return { issueKey: key, visible: true, error: 'The context half-life could not be loaded. Try again later.', pullRequests: [], releases: [] };
  }
});

/** The resolver function of the jira:issuePanel module. */
export const panelHandler = resolver.getDefinitions();
