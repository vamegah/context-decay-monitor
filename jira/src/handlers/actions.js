/**
 * Rovo actions (also MCP tools): read-only views of the stored half-lives.
 *
 *   get-context-half-life   one pull request, or every pull request linked to a Jira issue
 *   explain-context-expiry  the same, plus the evidence timeline: "Why did this PR's context expire?"
 *   list-expiring-context   pull requests of a Jira project that expired or expire within N hours
 *
 * ACCESS: records are app storage, written in the background. Before anything is returned, the
 * caller's own Jira access is checked AS THE CALLER (`visibleIssueKeys`): a pull request is shown
 * only when the caller can see at least one Jira issue it is linked to. Anything else answers
 * "not found", exactly like a pull request that does not exist, so nothing leaks.
 *
 * Every result goes through the prompt-injection guard (domain/untrusted.js) before the agent
 * reads it.
 */
import { findRecordByRef, getRecord, recordsForIssue } from '../storage/records.js';
import { ISSUE_KEY, issuesInProjectAsUser, visibleIssueKeys } from '../services/jira.js';
import { toView } from '../domain/view.js';
import { guardForAgent } from '../domain/untrusted.js';
import { OUT_OF_SCOPE, checkScope } from '../domain/scope.js';
import { LOG_PREFIX } from '../config.js';

/** The real readers. Tests pass their own. */
export const defaultDeps = Object.freeze({ findRecordByRef, getRecord, recordsForIssue, visibleIssueKeys, issuesInProjectAsUser });

/**
 * Read the "which pull request" inputs. Either an issue key, or a repository ("workspace/repo")
 * plus a pull request id.
 * @param {object} payload Action input.
 * @returns {{issueKey: string}|{workspace: string, repo: string, prId: number}}
 */
export function readTarget(payload) {
  const issueKey = String(payload?.issueKey || '').trim().toUpperCase();
  if (issueKey) {
    if (!ISSUE_KEY.test(issueKey)) throw new Error(`"${issueKey.slice(0, 30)}" is not a Jira issue key such as PAY-12.`);
    return { issueKey };
  }
  const repository = String(payload?.repository || '').trim().replace(/^https:\/\/bitbucket\.org\//i, '').replace(/\/+$/, '');
  const prId = String(payload?.prId || '').trim().replace(/^#/, '');
  const match = /^([\w.-]+)\/([\w.-]+)(?:\/pull-requests\/(\d+))?$/.exec(repository);
  const id = prId || match?.[3] || '';
  if (!match || !/^\d+$/.test(id)) {
    throw new Error('Give a Jira issue key (issueKey), or a repository as "workspace/repository" (repository) with a pull request number (prId).');
  }
  return { workspace: match[1], repo: match[2], prId: Number(id) };
}

/**
 * The records the caller may see for a target.
 * @param {object} target From readTarget.
 * @param {object} deps
 * @returns {Promise<object[]>}
 */
export async function visibleRecords(target, deps = defaultDeps) {
  if (target.issueKey) {
    const visible = await deps.visibleIssueKeys([target.issueKey]);
    if (!visible.has(target.issueKey)) return [];
    return deps.recordsForIssue(target.issueKey);
  }
  const record = await deps.findRecordByRef(target.workspace, target.repo, target.prId);
  if (!record) return [];
  const visible = await deps.visibleIssueKeys(record.issueKeys || []);
  return (record.issueKeys || []).some((key) => visible.has(key)) ? [record] : [];
}

/** The answer when nothing visible matches. */
function notFound(target) {
  const what = target.issueKey ? `Jira issue ${target.issueKey}` : `pull request ${target.workspace}/${target.repo}#${target.prId}`;
  return {
    found: false,
    message: `No tracked pull request was found for ${what}. Either it is not linked to a Jira issue you can see, it has not been approved or updated since the apps were paired, or it does not exist.`
  };
}

/**
 * Run an action with logging. The input is checked against the action's scope first
 * (guardrail layer 4); an out-of-scope input gets a fixed answer and reads nothing.
 * Errors are rethrown with a readable message.
 */
async function run(name, payload, operation) {
  console.log(LOG_PREFIX, `${name} STARTED`);
  const scope = checkScope(name, payload);
  if (!scope.ok) {
    console.warn(LOG_PREFIX, `${name} refused: out of scope`, { reason: scope.reason });
    return guardForAgent({ found: false, outOfScope: true, message: OUT_OF_SCOPE });
  }
  try {
    const result = guardForAgent(await operation());
    console.log(LOG_PREFIX, `${name} COMPLETED`);
    return result;
  } catch (error) {
    console.error(LOG_PREFIX, `${name} FAILED`, { message: error?.message });
    throw error;
  }
}

/**
 * Action get-context-half-life.
 * @param {{issueKey?: string, repository?: string, prId?: string}} payload
 * @param {object} [deps]
 */
export async function getContextHalfLife(payload, deps = defaultDeps) {
  return run('get-context-half-life', payload, async () => {
    const target = readTarget(payload);
    const records = await visibleRecords(target, deps);
    if (!records.length) return notFound(target);
    const pullRequests = records.map((record) => toView(record)).sort((a, b) => (a.hoursLeft ?? Infinity) - (b.hoursLeft ?? Infinity));
    return {
      found: true,
      count: pullRequests.length,
      pullRequests,
      note: 'Freshness halves every half-life after the last approval. An invalidating event (reasons) expires the context at once. Coverage says which signals could be read; it is not a probability.'
    };
  });
}

/**
 * Action explain-context-expiry: why the context expired (or will), with the evidence timeline.
 * @param {{issueKey?: string, repository?: string, prId?: string}} payload
 * @param {object} [deps]
 */
export async function explainContextExpiry(payload, deps = defaultDeps) {
  return run('explain-context-expiry', payload, async () => {
    const target = readTarget(payload);
    const records = await visibleRecords(target, deps);
    if (!records.length) return notFound(target);
    return {
      found: true,
      count: records.length,
      pullRequests: records.map((record) => toView(record, { withTimeline: true })),
      note: 'Explain from these fields only. reasons are the events that ended the context; factors shortened the half-life; coverage.missing names signals that could not be read.'
    };
  });
}

/**
 * Action list-expiring-context: expired or soon-expiring pull requests of a project.
 * @param {{projectKey: string, withinHours?: number}} payload
 * @param {object} [deps]
 */
export async function listExpiringContext(payload, deps = defaultDeps) {
  return run('list-expiring-context', payload, async () => {
    const projectKey = String(payload?.projectKey || '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]+$/.test(projectKey)) throw new Error('Give a Jira project key (projectKey), for example PAY.');
    const withinHours = Math.min(720, Math.max(1, Number(payload?.withinHours) || 24));
    // Only issues the caller can see come back from this search (it runs as the caller).
    const keys = await deps.issuesInProjectAsUser(projectKey);
    const seen = new Map();
    for (const key of keys) {
      for (const record of await deps.recordsForIssue(key)) seen.set(record.key, record);
    }
    const pullRequests = [...seen.values()]
      .map((record) => toView(record))
      .filter((view) => view.status === 'expired' || (['fresh', 'decaying'].includes(view.status) && (view.hoursLeft ?? Infinity) <= withinHours))
      .sort((a, b) => (a.hoursLeft ?? 0) - (b.hoursLeft ?? 0));
    return { projectKey, withinHours, count: pullRequests.length, pullRequests, checkedIssues: keys.length };
  });
}
