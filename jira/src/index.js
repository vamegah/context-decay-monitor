/**
 * Entry points of the Context Decay app for Jira (see manifest.yml).
 *
 *   bitbucketInbound      web trigger: signed messages from the Bitbucket app
 *   hourlyRecompute       scheduled trigger: enqueues a recompute of every open pull request
 *   runEvaluationJob      queue consumer: evaluates one pull request (snapshot or recompute)
 *   getContextHalfLife    Rovo action and MCP tool
 *   explainContextExpiry  Rovo action and MCP tool
 *   listExpiringContext   Rovo action and MCP tool
 *   panelHandler          resolver of the jira:issuePanel
 *   adminHandler          resolver of the jira:adminPage (pairing and settings)
 */
import { handleBitbucketInbound } from './handlers/inbound.js';
import { InvocationError, InvocationErrorCode } from '@forge/events';
import { defaultDeps, recomputeOpen, runJob } from './services/pipeline.js';
import { LOG_PREFIX } from './config.js';

import { explainContextExpiry as explain, getContextHalfLife as halfLife, listExpiringContext as listExpiring } from './handlers/actions.js';

// Forge calls an action as handler(payload, context). The handlers take test fakes as their
// second argument, so the Forge context must never reach them (seen live 2026-12-14:
// "deps.visibleIssueKeys is not a function"). These wrappers pass the payload only.
/** Rovo action and MCP tool get-context-half-life. */
export const getContextHalfLife = (payload) => halfLife(payload);
/** Rovo action and MCP tool explain-context-expiry. */
export const explainContextExpiry = (payload) => explain(payload);
/** Rovo action and MCP tool list-expiring-context. */
export const listExpiringContext = (payload) => listExpiring(payload);
export { panelHandler } from './handlers/panel.js';
export { adminHandler } from './handlers/admin.js';

/** Web trigger handler. */
export async function bitbucketInbound(request) {
  return handleBitbucketInbound(request);
}

/** Queue consumer: one job. A failure asks Forge for a retry a minute later. */
export async function runEvaluationJob(event) {
  return runJob(event, {
    ...defaultDeps,
    retry: (error) => new InvocationError({ retryAfter: 60, retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST, retryData: { message: String(error?.message || error).slice(0, 200) } })
  });
}

/** Scheduled trigger handler: one queue job per open pull request. */
export async function hourlyRecompute() {
  const summary = await recomputeOpen();
  console.log(LOG_PREFIX, 'hourly recompute', summary);
  return summary;
}
