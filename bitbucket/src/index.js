/**
 * Entry points of the Context Decay app for Bitbucket (see manifest.yml).
 *
 *   onBitbucketEvent  product trigger: pull request, push and build status events
 *   jiraInbound       web trigger: signed messages from the Jira app (state, notes, ping)
 *   dailyRefresh      scheduled trigger: re-sends open pull requests (membership, branch moves)
 *   cardHandler       resolver of the PR card
 *   settingsHandler   resolver of the workspace settings page (pairing)
 */
import { handleEvent, refreshOpen } from './handlers/events.js';
import { handleJiraInbound } from './handlers/inbound.js';
import { LOG_PREFIX } from './config.js';

export { cardHandler, settingsHandler } from './handlers/ui.js';

/** Product trigger handler. */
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
