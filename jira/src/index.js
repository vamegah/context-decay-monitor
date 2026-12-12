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

export { getContextHalfLife, explainContextExpiry, listExpiringContext } from './handlers/actions.js';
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
