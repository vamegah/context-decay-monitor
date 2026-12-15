// The manifest and the code agree: handlers exist, the agent and MCP offer the same read-only
// tools, every input is read, the only outbound host is the Bitbucket app, and the only Jira
// write in the code is the expiry comment.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import yaml from 'js-yaml';
import * as handlers from '../src/index.js';
import { BITBUCKET_APP_ID } from '../src/services/bitbucket-app.js';
import { INBOUND_TRIGGER_KEY } from '../src/handlers/admin.js';
import { QUEUE_KEY } from '../src/services/jobs.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = yaml.load(read('manifest.yml'));
const actions = manifest.modules.action;
const functions = manifest.modules.function;

test('every module function exists and is exported by src/index.js', () => {
  const keys = new Set(functions.map((fn) => fn.key));
  const referenced = [
    ...actions.map((action) => action.function),
    ...manifest.modules.webtrigger.map((entry) => entry.function),
    ...manifest.modules.scheduledTrigger.map((entry) => entry.function),
    ...manifest.modules.consumer.map((entry) => entry.function),
    ...manifest.modules['jira:issuePanel'].map((entry) => entry.resolver.function),
    ...manifest.modules['jira:adminPage'].map((entry) => entry.resolver.function)
  ];
  for (const key of referenced) assert.ok(keys.has(key), `unknown function ${key}`);
  for (const fn of functions) {
    const [file, name] = fn.handler.split('.');
    assert.equal(file, 'index');
    assert.equal(typeof handlers[name], 'function', fn.handler);
  }
  assert.deepEqual(new Set(referenced), keys, 'no function is declared without a module using it');
});

test('the agent and the MCP server offer the same three read-only tools', () => {
  const tools = ['explain-context-expiry', 'get-context-half-life', 'list-expiring-context'];
  assert.deepEqual([...manifest.modules['rovo:agent'][0].actions].sort(), tools);
  assert.deepEqual([...manifest.modules['rovo:mcp'][0].tools].sort(), tools);
  assert.deepEqual(actions.map((action) => action.key).sort(), tools);
  for (const action of actions) assert.equal(action.actionVerb, 'GET', action.key);
});

test('every action input is read by the code, and descriptions fit the 255-character limit', () => {
  const code = read('src/handlers/actions.js');
  for (const action of actions) {
    assert.ok(action.description.length <= 255, action.key);
    for (const [name, input] of Object.entries(action.inputs)) {
      assert.ok(code.includes(`payload?.${name}`), `${action.key}.${name} is read`);
      assert.ok(input.description.length <= 255, `${action.key}.${name}`);
    }
  }
});

test('the consumer listens to the queue the code pushes to, with a long timeout', () => {
  const [consumer] = manifest.modules.consumer;
  assert.equal(consumer.queue, QUEUE_KEY);
  assert.ok(functions.find((fn) => fn.key === consumer.function).timeoutSeconds >= 120);
});

test('the prompt resource exists; the web trigger key matches the admin page', () => {
  const resource = manifest.resources.find((entry) => entry.key === 'agent-prompts');
  assert.ok(read(`${resource.path}/prompt.txt`).includes('Context Decay Agent'));
  assert.equal(manifest.modules.webtrigger[0].key, INBOUND_TRIGGER_KEY);
});

test('the only outbound host is the Bitbucket app web trigger', () => {
  const hosts = manifest.permissions.external.fetch.backend.map((entry) => entry.address || entry);
  assert.deepEqual(hosts, [`${BITBUCKET_APP_ID}.hello.atlassian-dev.net`]);
  const bitbucketManifest = yaml.load(readFileSync(new URL('../../bitbucket/manifest.yml', import.meta.url), 'utf8'));
  assert.equal(bitbucketManifest.app.id, `ari:cloud:ecosystem::app/${BITBUCKET_APP_ID}`);
});

test('the scopes are the minimal list', () => {
  assert.deepEqual([...manifest.permissions.scopes].sort(), [
    'read:confluence-content.all',
    'read:jira-user',
    'read:jira-work',
    'read:page:confluence',
    'search:confluence',
    'storage:app',
    'write:jira-work'
  ]);
});

test('the only product write in src/ is the Jira comment, and no code calls asApp from a UI or action handler', () => {
  const files = readdirSync(new URL('../src/', import.meta.url), { recursive: true }).filter((file) => String(file).endsWith('.js'));
  const writes = [];
  for (const file of files) {
    const code = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    for (const match of code.matchAll(/request(?:Jira|Confluence)\(([^;]+?)\);/gs)) {
      if (/method:\s*'(POST|PUT|DELETE|PATCH)'/.test(match[1])) writes.push(`${file}: ${match[1].slice(0, 80)}`);
    }
  }
  assert.equal(writes.length, 1, writes.join('\n'));
  assert.match(writes[0], /comment/);
  for (const file of ['handlers/actions.js', 'handlers/panel.js', 'handlers/admin.js']) {
    assert.doesNotMatch(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), /asApp\(/, file);
  }
});

test('Forge calls each action as handler(payload, context): the context never replaces the readers', async () => {
  // A Forge-like context. If it reached the handler as `deps`, the call would fail with
  // "deps.visibleIssueKeys is not a function" before any validation message.
  const forgeContext = { principal: { accountId: 'x' }, installContext: 'ari:cloud:jira::site/1', cloudId: 'c' };
  for (const name of ['getContextHalfLife', 'explainContextExpiry', 'listExpiringContext']) {
    assert.equal(handlers[name].length, 1, `${name} takes the payload only`);
    await assert.rejects(handlers[name]({ issueKey: 'not a key', projectKey: '' }, forgeContext), (error) => !/is not a function/.test(error.message), name);
  }
});
