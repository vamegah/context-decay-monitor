/**
 * Resolvers of the Bitbucket UI:
 *
 *  - PR card (bitbucket:repoPullRequestCard): the half-life the Jira app computed for the open
 *    pull request. Shown on the pull request page, to people who can already open that page.
 *  - Workspace settings page (bitbucket:workspaceSettingsMenuPage): pairing with the Jira app.
 *    Every call checks that the caller is a workspace admin ("owner" permission), read as the
 *    app for the caller's account id, because the page must not rely on the menu being hidden.
 */
import resolverPackage from '@forge/resolver';
import { webTrigger } from '@forge/api';
import { getConfig, getSecret, getState, saveConfig, setSecret } from '../storage/state.js';
import { workspacePermission } from '../services/bitbucket.js';
import { isJiraAppUrl, sendToJira } from '../services/jira-app.js';
import { MESSAGE_TYPES } from '../shared/protocol.js';

// @forge/resolver is CommonJS: under ES modules its class is on `.default`.
const Resolver = resolverPackage.default ?? resolverPackage;

/** The key of the web trigger the Jira app calls (manifest.yml). */
export const INBOUND_TRIGGER_KEY = 'jira-inbound';

export const defaultDeps = Object.freeze({
  getConfig,
  saveConfig,
  getSecret,
  setSecret,
  getState,
  workspacePermission,
  sendToJira,
  getUrl: (key) => webTrigger.getUrl(key)
});

/**
 * Read the workspace, repository and pull request from a UI context. Bitbucket puts the
 * workspace on the context and the repository and pull request on `extension`.
 */
export function contextIds(context) {
  const extension = context?.extension || {};
  return {
    workspaceUuid: context?.workspaceId || extension.workspace?.uuid || null,
    repoUuid: extension.repository?.uuid || null,
    id: extension.pullRequest?.id ?? null,
    accountId: context?.accountId || null
  };
}

/** The PR card's data. */
export async function cardState(context, deps = defaultDeps) {
  const ids = contextIds(context);
  if (!ids.workspaceUuid || !ids.repoUuid || ids.id === null) return { available: false, message: 'This card only works on a pull request page.' };
  const config = await deps.getConfig();
  const paired = Boolean(config.jiraUrl && (await deps.getSecret()));
  const state = await deps.getState({ workspaceUuid: ids.workspaceUuid, repoUuid: ids.repoUuid, id: ids.id });
  return { available: true, paired, state };
}

/** Refuse unless the caller is a workspace admin. */
async function requireAdmin(context, deps) {
  const ids = contextIds(context);
  const permission = ids.workspaceUuid && ids.accountId ? await deps.workspacePermission(ids.workspaceUuid, ids.accountId) : null;
  if (permission !== 'owner') {
    const error = new Error('Only workspace admins can change Context Decay settings.');
    error.status = 403;
    throw error;
  }
}

/** The settings page's data. The secret is never returned. */
export async function getSettings(context, deps = defaultDeps) {
  await requireAdmin(context, deps);
  const config = await deps.getConfig();
  return { bitbucketUrl: await deps.getUrl(INBOUND_TRIGGER_KEY), jiraUrl: config.jiraUrl || '', paired: Boolean(await deps.getSecret()) };
}

/** Save the Jira app URL and (optionally) the pairing secret created on the Jira admin page. */
export async function saveSettings(context, input, deps = defaultDeps) {
  await requireAdmin(context, deps);
  const jiraUrl = String(input?.jiraUrl || '').trim();
  if (jiraUrl && !isJiraAppUrl(jiraUrl)) throw new Error('The Jira app URL must be the web trigger URL shown on the Jira admin page "Context Decay settings".');
  const secret = String(input?.secret || '').trim();
  if (secret && !/^[0-9a-f]{64}$/.test(secret)) throw new Error('The pairing secret is the 64-character code shown on the Jira admin page.');
  await deps.saveConfig({ ...(await deps.getConfig()), jiraUrl });
  if (secret) await deps.setSecret(secret);
  return getSettings(context, deps);
}

/** Send a signed ping to the Jira app. */
export async function testConnection(context, deps = defaultDeps) {
  await requireAdmin(context, deps);
  const config = await deps.getConfig();
  const result = await deps.sendToJira({ url: config.jiraUrl, secret: await deps.getSecret() }, { type: MESSAGE_TYPES.PING });
  return result.ok ? { ok: true, message: 'The Jira app answered: the apps are paired.' } : { ok: false, message: result.error || `The Jira app answered ${result.status}.` };
}

const safely = (operation) => async (request) => {
  try {
    return await operation(request);
  } catch (error) {
    return { error: String(error?.message || error).slice(0, 300) };
  }
};

const card = new Resolver();
card.define('getCardState', safely(({ context }) => cardState(context)));
/** The resolver function of the bitbucket:repoPullRequestCard module. */
export const cardHandler = card.getDefinitions();

const settings = new Resolver();
settings.define('getSettings', safely(({ context }) => getSettings(context)));
settings.define('saveSettings', safely(({ context, payload }) => saveSettings(context, payload)));
settings.define('testConnection', safely(({ context }) => testConnection(context)));
/** The resolver function of the bitbucket:workspaceSettingsMenuPage module. */
export const settingsHandler = settings.getDefinitions();
