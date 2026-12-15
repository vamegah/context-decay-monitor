/**
 * Entry points of the Context Decay app for Bitbucket (see manifest.yml).
 *
 *   onBitbucketEvent  product trigger: pull request, push and build status events
 *   jiraInbound       web trigger: signed messages from the Jira app (state, notes, ping)
 *   dailyRefresh      scheduled trigger: enqueues every open pull request (membership, branch moves)
 *   runRefreshJob     queue consumer: builds and sends one pull request's snapshot
 *   cardHandler       resolver of the PR card
 *   settingsHandler   resolver of the workspace settings page (pairing)
 */
import { InvocationError, InvocationErrorCode } from '@forge/events';
import { defaultDeps, handleEvent, refreshOpen, runRefreshJob } from './handlers/events.js';
import { handleJiraInbound } from './handlers/inbound.js';
import { LOG_PREFIX } from './config.js';

export { cardHandler, settingsHandler } from './handlers/ui.js';

/** Queue consumer: one pull request. A failure asks Forge for a retry a minute later. */
export async function refreshJob(event) {
  return runRefreshJob(event, {
    ...defaultDeps,
    retry: (error) => new InvocationError({ retryAfter: 60, retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST, retryData: { message: String(error?.message || error).slice(0, 200) } })
  });
}

/** Product trigger handler: enqueues the affected pull requests. */
export async function onBitbucketEvent(event) {
  const summary = await handleEvent(event);
  console.log(LOG_PREFIX, event?.eventType, summary);
  return summary;
}

/** Web trigger handler. */
export async function jiraInbound(request) {
  return handleJiraInbound(request);
}

/** Scheduled trigger handler: the daily refresh (see handlers/events.js refreshOpen). */
export async function dailyRefresh() {
  const summary = await refreshOpen();
  console.log(LOG_PREFIX, 'daily refresh', summary);
  return summary;
}
