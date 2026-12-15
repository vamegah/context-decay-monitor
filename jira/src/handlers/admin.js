/**
 * Resolver of the Jira admin page "Context Decay settings": pairing with the Bitbucket app and
 * the base half-life.
 *
 * PAIRING, once per installation:
 *   1. Here: "Create pairing secret". The secret is shown once and stored encrypted.
 *   2. In Bitbucket (workspace settings > Context Decay): paste this page's Jira URL and the secret.
 *   3. Copy the Bitbucket app's URL from that page and paste it here. "Test connection".
 *
 * ACCESS: every resolver call checks, AS THE CALLER, that they are a Jira administrator. The
 * admin page itself is only listed for admins, but the check does not rely on that.
 */
import resolverPackage from '@forge/resolver';
import { webTrigger } from '@forge/api';
import { randomBytes } from 'node:crypto';
import { userIsJiraAdmin } from '../services/jira.js';
import { getConfig, getSecret, saveConfig, setSecret } from '../storage/records.js';
import { isWebTriggerUrl, sendToBitbucket } from '../services/bitbucket-app.js';
import { MESSAGE_TYPES } from '../shared/protocol.js';
import { DEFAULT_BASE_HALF_LIFE_HOURS, MAX_BASE_HALF_LIFE_HOURS, MIN_HALF_LIFE_HOURS } from '../config.js';

// @forge/resolver is CommonJS: under ES modules its class is on `.default`.
const Resolver = resolverPackage.default ?? resolverPackage;

/** The key of the web trigger module the Bitbucket app calls (manifest.yml). */
export const INBOUND_TRIGGER_KEY = 'bitbucket-inbound';

/** The real dependencies. */
export const defaultDeps = Object.freeze({
  userIsJiraAdmin,
  getConfig,
  saveConfig,
  getSecret,
  setSecret,
  sendToBitbucket,
  getUrl: (key) => webTrigger.getUrl(key),
  newSecret: () => randomBytes(32).toString('hex')
});

/** Refuse unless the caller is a Jira admin. */
async function requireAdmin(deps) {
  if (!(await deps.userIsJiraAdmin())) {
    const error = new Error('Only Jira administrators can change Context Decay settings.');
    error.status = 403;
    throw error;
  }
}

/** The settings as the page shows them (the secret itself is never returned here). */
export async function getSettings(deps = defaultDeps) {
  await requireAdmin(deps);
  const config = await deps.getConfig();
  return {
    jiraUrl: await deps.getUrl(INBOUND_TRIGGER_KEY),
    paired: Boolean(await deps.getSecret()),
    bitbucketUrl: config.bitbucketUrl || '',
    baseHalfLifeHours: Number(config.baseHalfLifeHours) || DEFAULT_BASE_HALF_LIFE_HOURS,
    limits: { min: MIN_HALF_LIFE_HOURS, max: MAX_BASE_HALF_LIFE_HOURS }
  };
}

/** Create (or replace) the pairing secret. Returned ONCE so the admin can copy it to Bitbucket. */
export async function createSecret(deps = defaultDeps) {
  await requireAdmin(deps);
  const secret = deps.newSecret();
  await deps.setSecret(secret);
  return { secret, note: 'Copy this secret into the Bitbucket app now. It is not shown again; creating a new one replaces it on this side.' };
}

/**
 * Save the Bitbucket app URL and the base half-life.
 * @param {{bitbucketUrl?: string, baseHalfLifeHours?: number|string}} input
 */
export async function saveSettings(input, deps = defaultDeps) {
  await requireAdmin(deps);
  const config = await deps.getConfig();
  const next = { ...config };
  if (input?.bitbucketUrl !== undefined) {
    const url = String(input.bitbucketUrl || '').trim();
    if (url && !isWebTriggerUrl(url)) throw new Error('The Bitbucket app URL must be the Forge web trigger URL shown on the Bitbucket settings page.');
    next.bitbucketUrl = url;
  }
  if (input?.baseHalfLifeHours !== undefined) {
    const hours = Number(input.baseHalfLifeHours);
    if (!Number.isFinite(hours) || hours < MIN_HALF_LIFE_HOURS || hours > MAX_BASE_HALF_LIFE_HOURS) {
      throw new Error(`The base half-life must be between ${MIN_HALF_LIFE_HOURS} and ${MAX_BASE_HALF_LIFE_HOURS} hours.`);
    }
    next.baseHalfLifeHours = Math.round(hours);
  }
  await deps.saveConfig(next);
  return getSettings(deps);
}

/** Send a signed ping to the Bitbucket app. */
export async function testConnection(deps = defaultDeps) {
  await requireAdmin(deps);
  const config = await deps.getConfig();
  const result = await deps.sendToBitbucket({ url: config.bitbucketUrl, secret: await deps.getSecret() }, { type: MESSAGE_TYPES.PING });
  return result.ok
    ? { ok: true, message: 'The Bitbucket app answered: the apps are paired.' }
    : { ok: false, message: result.error || `The Bitbucket app answered ${result.status}.` };
}

/** Wrap a resolver call so a refusal or a validation error comes back as a message, not a crash. */
const safely = (operation) => async (request) => {
  try {
    return await operation(request);
  } catch (error) {
    return { error: String(error?.message || error).slice(0, 300) };
  }
};

const resolver = new Resolver();
resolver.define('getSettings', safely(() => getSettings()));
resolver.define('createSecret', safely(() => createSecret()));
resolver.define('saveSettings', safely(({ payload }) => saveSettings(payload)));
resolver.define('testConnection', safely(() => testConnection()));

/** The resolver function of the jira:adminPage module. */
export const adminHandler = resolver.getDefinitions();
