/**
 * Settings of the Context Decay app for Bitbucket.
 *
 * This app watches pull requests and sends their evidence to the Context Decay app for Jira,
 * which computes the half-life. It also shows the half-life on the PR page and posts the expiry
 * note when the Jira app asks for it.
 */

/** The partner Jira app: the only host this app may call (see manifest.yml external.fetch). */
export const JIRA_APP_ID = 'b6444f23-bf83-4a92-b2d3-229a8ab8f0e9';

/** Most pull request commits, build statuses and target-branch commits read per snapshot. */
export const MAX_PR_COMMITS = 100;
export const MAX_BUILDS = 50;
export const MAX_DESTINATION_COMMITS = 50;

/** Most target-branch commits checked for dependency changes per snapshot (one call each). */
export const MAX_DIFFSTAT_CHECKS = 10;

/** Most approvers checked for workspace membership per snapshot (one call each). */
export const MAX_MEMBERSHIP_CHECKS = 10;

/** Time budget for building one snapshot; optional reads are skipped once it is used. */
export const SNAPSHOT_BUDGET_MS = 18000;

/** Most open pull requests remembered per repository (for push and build events). */
export const MAX_OPEN_PER_REPO = 200;

/** Most snapshots re-sent by the daily refresh in one run. */
export const REFRESH_BATCH = 30;

/**
 * Files that declare dependencies. A target-branch commit touching one of these after the
 * approval means the PR was approved against different dependencies.
 */
export const DEPENDENCY_FILE = /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|requirements[^/]*\.txt|Pipfile|Pipfile\.lock|poetry\.lock|pyproject\.toml|go\.mod|go\.sum|Cargo\.toml|Cargo\.lock|pom\.xml|build\.gradle|build\.gradle\.kts|gradle\.lockfile|Gemfile|Gemfile\.lock|composer\.json|composer\.lock|[^/]+\.csproj|packages\.lock\.json|Directory\.Packages\.props)$/;

/** Jira issue keys in titles, branch names and commit messages. */
export const ISSUE_KEY_IN_TEXT = /\b[A-Z][A-Z0-9_]+-\d+\b/g;

/** Most issue keys and spec links taken from one pull request. */
export const MAX_ISSUE_KEYS = 20;
export const MAX_SPEC_LINKS = 20;

export const LOG_PREFIX = '[context-decay-bitbucket]';
