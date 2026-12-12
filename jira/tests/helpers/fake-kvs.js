/**
 * Test helper: an in-memory stand-in for @forge/kvs with the methods this app uses
 * (get, set with an optional TTL, delete, getSecret, setSecret).
 * It records the options each key was written with, so tests can check TTLs, and it refuses
 * keys the real store refuses (INVALID_KEY), so a bad key fails here and not live.
 */
const KEY_PATTERN = /^(?!\s+$)[a-zA-Z0-9:._\s#-]+$/;
function checkKey(key) {
  if (!KEY_PATTERN.test(key)) throw Object.assign(new Error(`Field 'key' must match pattern (got "${key}")`), { code: 'INVALID_KEY' });
}

export function fakeKvs() {
  const data = new Map();
  const secrets = new Map();
  const options = new Map();
  return {
    data,
    options,
    async get(key) { checkKey(key); return data.has(key) ? structuredClone(data.get(key)) : undefined; },
    async set(key, value, opts) { checkKey(key); data.set(key, structuredClone(value)); options.set(key, opts); },
    async delete(key) { data.delete(key); },
    async getSecret(key) { return secrets.get(key); },
    async setSecret(key, value) { secrets.set(key, value); }
  };
}
