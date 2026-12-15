// The queue helper: batches of 50, the concurrency setting, the cap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CONCURRENCY, PUSH_BATCH, enqueue } from '../src/services/jobs.js';
import { MAX_INDEXED_PRS } from '../src/config.js';

test('jobs are pushed in batches of 50, each with the concurrency limit, and capped', async () => {
  const pushes = [];
  const queue = { push: async (events) => { pushes.push(events); return { jobId: 'j' }; } };
  assert.equal(await enqueue(Array.from({ length: 120 }, (_, i) => ({ kind: 'recompute', key: `k${i}` })), { queue }), 120);
  assert.deepEqual(pushes.map((batch) => batch.length), [PUSH_BATCH, PUSH_BATCH, 20]);
  assert.deepEqual(pushes[0][0], { body: { kind: 'recompute', key: 'k0' }, concurrency: CONCURRENCY });
  pushes.length = 0;
  assert.equal(await enqueue(Array.from({ length: MAX_INDEXED_PRS + 5 }, () => ({ kind: 'recompute' })), { queue }), MAX_INDEXED_PRS);
  assert.equal(await enqueue([], { queue }), 0);
});
