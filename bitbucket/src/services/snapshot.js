/**
 * Build the `pr-snapshot` message for one pull request: everything the Jira app needs to compute
 * the half-life from the Bitbucket side.
 *
 *   pr          identity, state, branches, head commit, link, Jira issue keys, spec links
 *   reviewers   approved or not, the review state, when, and whether still a workspace member
 *   commits     the PR's commits (hash and date): newer than the approval = invalidation
 *   builds      build statuses (CI) with their commit and time
 *   destination the target branch's newest commits; those after the approval are checked for
 *               dependency file changes
 *
 * What is NOT sent: commit messages, the PR title and description text, file contents, names
 * or emails. Issue keys and Confluence links are taken from the title, branch, description and
 * commit messages here, and only the keys and links leave the app.
 *
 * Optional reads (dependency diffs, membership checks) stop when the time budget is used, and
 * the snapshot says so (`truncated`). The readers are passed in so tests can use fakes.
 */
import {
  getBranchCommits,
  getCommitFiles,
  getPullRequest,
  getPullRequestCommits,
  getPullRequestStatuses,
  isWorkspaceMember
} from './bitbucket.js';
import {
  DEPENDENCY_FILE,
  ISSUE_KEY_IN_TEXT,
  MAX_BUILDS,
  MAX_DESTINATION_COMMITS,
  MAX_DIFFSTAT_CHECKS,
  MAX_ISSUE_KEYS,
  MAX_MEMBERSHIP_CHECKS,
  MAX_PR_COMMITS,
  MAX_SPEC_LINKS,
  SNAPSHOT_BUDGET_MS
} from '../config.js';
import { MESSAGE_TYPES } from '../shared/protocol.js';

/** The real readers. */
export const defaultReaders = Object.freeze({ getPullRequest, getPullRequestCommits, getPullRequestStatuses, getBranchCommits, getCommitFiles, isWorkspaceMember });

/**
 * Jira issue keys named in some texts, unique, in order of appearance.
 * @param {string[]} texts
 * @returns {string[]}
 */
export function issueKeysIn(texts) {
  const keys = [];
  for (const text of texts) {
    for (const key of String(text || '').toUpperCase().match(ISSUE_KEY_IN_TEXT) || []) {
      if (!keys.includes(key)) keys.push(key);
    }
  }
  return keys.slice(0, MAX_ISSUE_KEYS);
}

/**
 * Confluence page links in a text (the PR description), https only.
 * @param {string} text
 * @returns {string[]}
 */
export function specLinksIn(text) {
  const links = String(text || '').match(/https:\/\/[\w.-]+\.atlassian\.net\/wiki\/[^\s)\]>"']+\/pages\/\d+[^\s)\]>"']*/g) || [];
  return [...new Set(links)].slice(0, MAX_SPEC_LINKS);
}

/**
 * Build the snapshot.
 * @param {{workspaceUuid: string, repoUuid: string, id: number}} target
 * @param {{readers?: object, now?: () => number}} [options]
 * @returns {Promise<object>} The pr-snapshot message (without version and sentAt; signMessage adds them).
 */
export async function buildSnapshot({ workspaceUuid, repoUuid, id }, { readers = defaultReaders, now = Date.now } = {}) {
  const started = now();
  const inBudget = () => now() - started < SNAPSHOT_BUDGET_MS;
  const truncated = [];

  const pr = await readers.getPullRequest(workspaceUuid, repoUuid, id);
  const fullName = pr.destination?.repository?.full_name || pr.source?.repository?.full_name || '';
  const [workspaceSlug, repoSlug] = fullName.split('/');

  const commitsPage = await readers.getPullRequestCommits(workspaceUuid, repoUuid, id, MAX_PR_COMMITS);
  if (commitsPage.truncated) truncated.push('commits');
  const commits = commitsPage.values.map((commit) => ({ hash: commit.hash, date: commit.date, message: commit.message || '' }));

  let builds = [];
  try {
    const statuses = await readers.getPullRequestStatuses(workspaceUuid, repoUuid, id, MAX_BUILDS);
    if (statuses.truncated) truncated.push('builds');
    builds = statuses.values.map((status) => ({ key: status.key, name: status.name || status.key, state: status.state, commit: status.commit?.hash || null, updatedAt: status.updated_on || status.created_on || null, url: status.url || null }));
  } catch (error) {
    truncated.push(`builds: ${String(error?.message || error).slice(0, 120)}`);
  }

  // Reviewers: Bitbucket lists everyone who took part as participants, with a role.
  const reviewers = (pr.participants || [])
    .filter((participant) => participant.role === 'REVIEWER' || participant.approved || participant.state)
    .map((participant) => ({
      accountId: participant.user?.account_id || null,
      approved: participant.approved === true,
      state: participant.state || (participant.approved ? 'approved' : null),
      participatedAt: participant.participated_on || null,
      stillMember: null
    }))
    .filter((reviewer) => reviewer.accountId);

  // The go moment as Bitbucket sees it: the last approval. Used to limit the optional reads.
  const approvedTimes = reviewers.filter((reviewer) => reviewer.approved && reviewer.participatedAt).map((reviewer) => new Date(reviewer.participatedAt).getTime()).filter(Number.isFinite);
  const goAt = approvedTimes.length ? Math.max(...approvedTimes) : null;

  // Target branch: newest commits; for those after the approval, the dependency files touched.
  let destination = null;
  const branch = pr.destination?.branch?.name;
  if (branch) {
    try {
      const page = await readers.getBranchCommits(workspaceUuid, repoUuid, branch, MAX_DESTINATION_COMMITS);
      const list = page.values.map((commit) => ({ hash: commit.hash, date: commit.date, url: commit.links?.html?.href || null, touchesDependencies: false, dependencyFiles: [] }));
      let checks = 0;
      for (const commit of list) {
        if (!goAt || new Date(commit.date).getTime() <= goAt) continue;
        if (checks >= MAX_DIFFSTAT_CHECKS || !inBudget()) { truncated.push('dependency-checks'); break; }
        checks += 1;
        try {
          const files = (await readers.getCommitFiles(workspaceUuid, repoUuid, commit.hash)).filter((file) => DEPENDENCY_FILE.test(file));
          commit.touchesDependencies = files.length > 0;
          commit.dependencyFiles = files.slice(0, 10);
        } catch {
          truncated.push(`dependency-check ${String(commit.hash).slice(0, 7)}`);
        }
      }
      destination = { headCommit: list[0]?.hash || pr.destination?.commit?.hash || null, commits: list };
    } catch (error) {
      truncated.push(`target-branch: ${String(error?.message || error).slice(0, 120)}`);
    }
  }

  // Availability: is each approver still a workspace member?
  let membershipChecks = 0;
  for (const reviewer of reviewers.filter((entry) => entry.approved)) {
    if (membershipChecks >= MAX_MEMBERSHIP_CHECKS || !inBudget()) { truncated.push('membership'); break; }
    membershipChecks += 1;
    try {
      reviewer.stillMember = await readers.isWorkspaceMember(workspaceUuid, reviewer.accountId);
    } catch {
      reviewer.stillMember = null;
    }
  }

  const issueKeys = issueKeysIn([pr.title, pr.source?.branch?.name, pr.description, ...commits.map((commit) => commit.message)]);

  return {
    type: MESSAGE_TYPES.PR_SNAPSHOT,
    pr: {
      workspaceUuid,
      workspaceSlug: workspaceSlug || null,
      repoUuid,
      repoSlug: repoSlug || null,
      repoFullName: fullName || null,
      id: Number(pr.id ?? id),
      state: pr.state || 'OPEN',
      url: pr.links?.html?.href || null,
      createdAt: pr.created_on || null,
      updatedAt: pr.updated_on || null,
      authorId: pr.author?.account_id || null,
      source: { branch: pr.source?.branch?.name || null, commit: pr.source?.commit?.hash || null },
      destination: { branch: branch || null, commit: pr.destination?.commit?.hash || null },
      issueKeys,
      specLinks: specLinksIn(pr.description)
    },
    reviewers,
    // Messages stay here: only hashes and dates are sent.
    commits: commits.map(({ hash, date }) => ({ hash, date })),
    builds,
    destination,
    truncated
  };
}
