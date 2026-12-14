/**
 * Entry points of the Context Decay app for Jira (see manifest.yml).
 *
 *   bitbucketInbound      web trigger: signed messages from the Bitbucket app
 *   hourlyRecompute       scheduled trigger: freshness keeps falling without new events
 *   getContextHalfLife    Rovo action and MCP tool
 *   explainContextExpiry  Rovo action and MCP tool
 *   listExpiringContext   Rovo action and MCP tool
 *   panelHandler          resolver of the jira:issuePanel
 *   adminHandler          resolver of the jira:adminPage (pairing and settings)
 */
import { handleBitbucketInbound } from './handlers/inbound.js';
import { recomputeOpen } from './services/pipeline.js';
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

/** Scheduled trigger handler: the next batch of open pull requests. */
export async function hourlyRecompute() {
  const summary = await recomputeOpen();
  console.log(LOG_PREFIX, 'hourly recompute', summary);
  return summary;
}
