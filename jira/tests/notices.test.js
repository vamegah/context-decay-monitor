// The expiry notice: same lines for Jira (ADF) and Bitbucket (Markdown), and when to post.
import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeMarkdown, noticeLines, shouldNotify, toBitbucketMarkdown, toJiraAdf } from '../src/domain/notices.js';

const NOW = new Date('2026-12-10T20:00:00Z');
const expired = {
  status: 'expired',
  goAt: '2026-12-10T08:00:00Z',
  ageHours: 12,
  halfLifeHours: 36,
  expiresAt: '2026-12-11T20:00:00Z',
  invalidations: [{ code: 'SPEC_UPDATED', at: '2026-12-10T16:00:00Z', text: 'This approval was based on spec "Payments API" version 7, which was updated 4 hours ago (now version 8). Re-validate before merge.' }]
};
const pr = { id: 12, repoFullName: 'acme/payments', url: 'https://bitbucket.org/acme/payments/pull-requests/12' };

test('the notice names the PR, each reason, the approval age and what to do', () => {
  const lines = noticeLines(expired, pr, NOW);
  assert.equal(lines.headline, 'Context Decay Monitor: the context behind the approval of PR #12 (acme/payments) has expired.');
  assert.deepEqual(lines.reasons, [expired.invalidations[0].text]);
  assert.match(lines.footer[0], /^Approved 12 hours ago; half-life 36 hours\.$/);
  assert.match(lines.footer[1], /^Re-validate before merge/);
});

test('a time-only expiry says the half-life passed; many reasons are counted', () => {
  assert.match(noticeLines({ ...expired, invalidations: [], ageHours: 40 }, pr, NOW).reasons[0], /40 hours old, past its 36 hours half-life/);
  const many = Array.from({ length: 7 }, (_, i) => ({ code: `X${i}`, at: null, text: `Reason ${i}` }));
  const lines = noticeLines({ ...expired, invalidations: many }, pr, NOW);
  assert.equal(lines.reasons.length, 6);
  assert.equal(lines.reasons[5], '2 more reason(s) in the issue panel.');
});

test('the Jira comment is valid ADF with a link to the pull request', () => {
  const adf = toJiraAdf(noticeLines(expired, pr, NOW));
  assert.equal(adf.type, 'doc');
  assert.equal(adf.version, 1);
  assert.equal(adf.content[0].content[2].marks[0].attrs.href, pr.url);
  assert.equal(adf.content[1].type, 'bulletList');
  assert.equal(adf.content[1].content[0].content[0].content[0].text, expired.invalidations[0].text);
});

test('the Bitbucket note escapes Markdown, so a page title cannot add links or formatting', () => {
  assert.equal(escapeMarkdown('[click](https://evil) <b>*x*</b>'), '\\[click\\](https://evil) \\<b\\>\\*x\\*\\</b\\>');
  const text = toBitbucketMarkdown(noticeLines({ ...expired, invalidations: [{ code: 'SPEC_UPDATED', at: null, text: 'Spec "[x](https://evil.example)" changed' }] }, pr, NOW));
  // The brackets are escaped, so Bitbucket renders the text and no link.
  assert.doesNotMatch(text, /(?<!\\)\[x(?<!\\)\]\(/);
  assert.match(text, /\\\[x\\\]\(https:\/\/evil\.example\)/);
  assert.match(text, /^\*\*Context Decay Monitor: the context behind the approval of PR #12 \(acme\/payments\) has expired\.\*\*/);
  assert.match(text, /half-life 36 hours\./);
});

test('a notice is posted once per expiry, at most once a day, and never while fresh', () => {
  assert.equal(shouldNotify({ ...expired, status: 'fresh' }, {}, NOW).post, false);
  const first = shouldNotify(expired, {}, NOW);
  assert.equal(first.post, true);
  assert.equal(shouldNotify(expired, { lastSignature: first.signature, lastAt: NOW.toISOString() }, NOW).reason, 'already notified for this expiry');
  const newer = { ...expired, invalidations: [...expired.invalidations, { code: 'CI_FAILED', at: '2026-12-10T19:00:00Z', text: 'Build failed.' }] };
  const tooSoon = shouldNotify(newer, { lastSignature: first.signature, lastAt: new Date(NOW.getTime() - 3600000).toISOString() }, NOW);
  assert.equal(tooSoon.post, false);
  assert.match(tooSoon.reason, /less than 24 hours ago/);
  assert.equal(shouldNotify(newer, { lastSignature: first.signature, lastAt: new Date(NOW.getTime() - 25 * 3600000).toISOString() }, NOW).post, true);
});
