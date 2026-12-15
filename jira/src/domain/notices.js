/**
 * The expiry notice: the Jira comment and the Bitbucket PR note posted when a pull request's
 * context expires.
 *
 * Both are built from the same lines, so they always say the same thing. Example:
 *
 *   Context Decay Monitor: the context behind the approval of PR #12 (payments/api) has expired.
 *   - This approval was based on spec "Payments API" version 7, which was updated 4 hours ago
 *     (now version 8). Re-validate before merge.
 *   Approved 30 hours ago; half-life 36 hours.
 *   Re-validate before merge: re-run checks and ask the reviewers to confirm.
 *
 * The lines contain only text the app wrote plus page titles, build names and issue keys. Commit
 * messages, PR titles and descriptions are never copied into a notice. Every reason line passes
 * the guardrail pipeline (injection, jailbreak, PII), because a notice is read by people and by
 * any AI assistant that summarises the issue or the pull request later.
 *
 * This file is pure logic. It makes no API calls.
 */
import { ago, formatHours } from './decay.js';
import { NOTICE_MIN_GAP_HOURS } from '../config.js';
import { expirySignature } from './decay.js';
import { screenText } from './guardrails.js';

/** Most invalidation lines in one notice; the rest are counted. */
const MAX_REASONS = 5;

/** Longest single line, so a long page title cannot make a huge comment. */
const MAX_LINE_CHARS = 400;

/** Screen a source-derived line (guardrails 1-3), then cut it to MAX_LINE_CHARS. */
const clip = (raw) => {
  const text = screenText(raw).text;
  return text.length > MAX_LINE_CHARS ? `${text.slice(0, MAX_LINE_CHARS - 1)}\u2026` : text;
};

/**
 * The notice as plain lines.
 * @param {object} result computeContext result (status "expired").
 * @param {{id: number, repoFullName?: string, url?: string}} pr The pull request.
 * @param {Date} now The current time.
 * @returns {{headline: string, reasons: string[], footer: string[], url: string|null}}
 */
export function noticeLines(result, pr, now = new Date()) {
  const where = pr.repoFullName ? ` (${pr.repoFullName})` : '';
  const headline = `Context Decay Monitor: the context behind the approval of PR #${pr.id}${where} has expired.`;
  const invalidations = result.invalidations || [];
  const reasons = invalidations.slice(0, MAX_REASONS).map((entry) => clip(entry.text));
  if (invalidations.length > MAX_REASONS) reasons.push(`${invalidations.length - MAX_REASONS} more reason(s) in the issue panel.`);
  if (!invalidations.length) {
    reasons.push(`The approval is ${formatHours(result.ageHours)} old, past its ${formatHours(result.halfLifeHours)} half-life.`);
  }
  const footer = [
    `Approved ${ago(result.goAt, now)}; half-life ${formatHours(result.halfLifeHours)}.`,
    'Re-validate before merge: re-run the checks and ask the reviewers to confirm the approval still holds.'
  ];
  return { headline, reasons, footer, url: pr.url || null };
}

/**
 * The Jira comment body, in Atlassian Document Format (Jira REST v3 requires ADF).
 * @param {ReturnType<typeof noticeLines>} lines
 * @returns {object} ADF document.
 */
export function toJiraAdf(lines) {
  const text = (value) => ({ type: 'text', text: value });
  const paragraph = (...content) => ({ type: 'paragraph', content });
  const headline = lines.url
    ? paragraph({ ...text(lines.headline), marks: [{ type: 'strong' }] }, text(' '), { ...text('Open the pull request'), marks: [{ type: 'link', attrs: { href: lines.url } }] })
    : paragraph({ ...text(lines.headline), marks: [{ type: 'strong' }] });
  return {
    type: 'doc',
    version: 1,
    content: [
      headline,
      { type: 'bulletList', content: lines.reasons.map((reason) => ({ type: 'listItem', content: [paragraph(text(reason))] })) },
      ...lines.footer.map((line) => paragraph(text(line)))
    ]
  };
}

/**
 * Escape text for Bitbucket's Markdown, so a page title cannot add links, images, HTML or
 * formatting. Only the characters that start such syntax are escaped, so the note stays readable.
 * @param {string} value
 * @returns {string}
 */
export function escapeMarkdown(value) {
  return String(value).replace(/([\\`*_[\]<>|~])/g, '\\$1');
}

/**
 * The Bitbucket PR note, in Bitbucket Markdown.
 * @param {ReturnType<typeof noticeLines>} lines
 * @returns {string}
 */
export function toBitbucketMarkdown(lines) {
  return [
    `**${escapeMarkdown(lines.headline)}**`,
    '',
    ...lines.reasons.map((reason) => `* ${escapeMarkdown(reason)}`),
    '',
    ...lines.footer.map((line) => escapeMarkdown(line))
  ].join('\n');
}

/**
 * Decide whether a notice should be posted now.
 * Rules: only for an expired context; only once per distinct expiry (same reasons = same
 * signature); and never more than once per NOTICE_MIN_GAP_HOURS for the same pull request.
 *
 * @param {object} result computeContext result.
 * @param {{lastSignature?: string|null, lastAt?: string|null}} previous What was last posted.
 * @param {Date} now The current time.
 * @returns {{post: boolean, signature: string|null, reason: string}}
 */
export function shouldNotify(result, previous = {}, now = new Date()) {
  const signature = expirySignature(result);
  if (!signature) return { post: false, signature: null, reason: 'not expired' };
  if (previous.lastSignature === signature) return { post: false, signature, reason: 'already notified for this expiry' };
  const lastAt = previous.lastAt ? new Date(previous.lastAt) : null;
  if (lastAt && !Number.isNaN(lastAt.valueOf()) && now.getTime() - lastAt.getTime() < NOTICE_MIN_GAP_HOURS * 3600000) {
    return { post: false, signature, reason: `a notice was posted less than ${NOTICE_MIN_GAP_HOURS} hours ago` };
  }
  return { post: true, signature, reason: 'expired' };
}
