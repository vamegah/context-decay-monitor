/**
 * What people see of a stored record (issue panel, Rovo, MCP).
 *
 * A record holds the full snapshot (commit hashes, build states, reviewer account ids). The view
 * keeps what explains the half-life and drops the rest. Names are never stored, so owners and
 * approvers appear as account ids; the UI renders them as user mentions.
 *
 * This file is pure logic. It makes no API calls.
 */

/**
 * The view of one record.
 * @param {object} record Stored record.
 * @param {{withTimeline?: boolean}} [options] `withTimeline` adds the evidence timeline (explain action).
 * @returns {object}
 */
export function toView(record, { withTimeline = false } = {}) {
  const result = record.result || {};
  const pr = record.pr || {};
  const view = {
    pr: {
      repository: pr.repoFullName || `${pr.workspaceSlug || ''}/${pr.repoSlug || ''}`,
      id: pr.id,
      url: pr.url || null,
      state: pr.state || null,
      sourceBranch: pr.source?.branch || null,
      targetBranch: pr.destination?.branch || null
    },
    status: result.status || 'unknown',
    summary: result.summary || 'Not calculated yet.',
    freshness: result.freshness ?? null,
    halfLifeHours: result.halfLifeHours ?? null,
    baseHalfLifeHours: result.baseHalfLifeHours ?? null,
    ageHours: result.ageHours ?? null,
    hoursLeft: result.hoursLeft ?? null,
    goAt: result.goAt || null,
    expiresAt: result.expiresAt || null,
    approverIds: result.approvers || [],
    factors: (result.factors || []).map((factor) => ({ code: factor.code, text: factor.text, hoursChange: factor.hoursChange ?? null })),
    reasons: (result.invalidations || []).map((entry) => ({ code: entry.code, at: entry.at || null, text: entry.text, url: entry.url || null })),
    coverage: result.coverage || null,
    issueKeys: record.issueKeys || [],
    calculatedAt: result.calculatedAt || null,
    lastNotice: record.notices?.lastAt ? { at: record.notices.lastAt, jiraIssues: record.notices.jiraIssues || [], bitbucketNote: record.notices.bitbucketNote === true } : null
  };
  if (withTimeline) view.timeline = timelineOf(record);
  return view;
}

/**
 * The evidence timeline, oldest first: approvals, commits, builds, target-branch commits,
 * spec versions, incidents and postmortems.
 * @param {object} record
 * @returns {{at: string, kind: string, text: string, url?: string|null}[]}
 */
export function timelineOf(record) {
  const events = [];
  const snapshot = record.snapshot || {};
  for (const reviewer of snapshot.reviewers || []) {
    if (reviewer.participatedAt) events.push({ at: reviewer.participatedAt, kind: 'review', text: `Reviewer ${reviewer.approved ? 'approved' : reviewer.state === 'changes_requested' ? 'requested changes' : 'reviewed'}.`, accountId: reviewer.accountId || null });
  }
  for (const commit of (snapshot.commits || []).slice(0, 20)) {
    if (commit.date) events.push({ at: commit.date, kind: 'commit', text: `Commit ${String(commit.hash || '').slice(0, 7)} on the pull request.` });
  }
  for (const build of snapshot.builds || []) {
    if (build.updatedAt) events.push({ at: build.updatedAt, kind: 'build', text: `Build "${build.name || build.key}" ${String(build.state || '').toLowerCase()}.`, url: build.url || null });
  }
  for (const commit of (snapshot.destination?.commits || []).slice(0, 20)) {
    if (commit.date) events.push({ at: commit.date, kind: 'target', text: `Commit ${String(commit.hash || '').slice(0, 7)} on ${record.pr?.destination?.branch || 'the target branch'}${commit.touchesDependencies ? ' (changed dependencies)' : ''}.`, url: commit.url || null });
  }
  for (const spec of record.evidence?.specs || []) {
    if (spec.currentAt) events.push({ at: spec.currentAt, kind: 'spec', text: `Spec "${spec.title}" is at version ${spec.currentVersion}${spec.versionAtGo ? ` (version ${spec.versionAtGo} at approval)` : ''}.`, url: spec.compareUrl || spec.url || null });
  }
  for (const incident of record.evidence?.incidents || []) events.push({ at: incident.createdAt, kind: 'incident', text: `Incident ${incident.key} opened.`, url: incident.url || null });
  for (const page of record.evidence?.postmortems || []) events.push({ at: page.createdAt, kind: 'postmortem', text: `Postmortem "${page.title}" published.`, url: page.url || null });
  return events.filter((event) => event.at).sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-60);
}
