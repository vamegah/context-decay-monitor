/**
 * Test helper: an in-memory stand-in for @forge/kvs with the methods this app uses
 * (get, set with an optional TTL, delete, getSecret, setSecret).
 * It records the options each key was written with, so tests can check TTLs.
 */
export function fakeKvs() {
  const data = new Map();
  const secrets = new Map();
  const options = new Map();
  return {
    data,
    options,
    async get(key) { return data.has(key) ? structuredClone(data.get(key)) : undefined; },
    async set(key, value, opts) { data.set(key, structuredClone(value)); options.set(key, opts); },
    async delete(key) { data.delete(key); },
    async getSecret(key) { return secrets.get(key); },
    async setSecret(key, value) { secrets.set(key, value); }
  };
}
