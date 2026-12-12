/**
 * Central settings for the Context Decay app (Jira side).
 *
 * Every threshold of the half-life model lives here, so the model can be tuned in one place.
 * The objects are frozen: other files can read them but cannot change them by accident.
 */

/** Starting half-life of an approval, in hours, before any decay factor (admins can change it). */
export const DEFAULT_BASE_HALF_LIFE_HOURS = 72;

/** The shortest half-life the factors may produce, so a busy repository never shows "0 hours". */
export const MIN_HALF_LIFE_HOURS = 6;

/** The longest base half-life an admin may set (30 days). */
export const MAX_BASE_HALF_LIFE_HOURS = 720;

/**
 * Freshness bands. Freshness is 1.0 at approval and halves every half-life.
 * At or below EXPIRED_AT (one half-life) the context has expired.
 */
export const FRESHNESS = Object.freeze({ DECAYING_BELOW: 0.75, EXPIRED_AT: 0.5 });

/**
 * Decay factors: each multiplies the half-life when its condition holds.
 * A smaller multiplier means the context goes stale faster.
 */
export const FACTORS = Object.freeze({
  /** Commits per day landing on the target branch since approval. */
  TARGET_VELOCITY: Object.freeze([
    Object.freeze({ atLeastPerDay: 10, multiplier: 0.5 }),
    Object.freeze({ atLeastPerDay: 3, multiplier: 0.75 })
  ]),
  /** A linked spec edited at least this many times in the 7 days before approval: it is still moving. */
  SPEC_CHURN_EDITS: 3,
  SPEC_CHURN_MULTIPLIER: 0.75,
  /** At least this many incidents in the related projects in the 7 days before approval. */
  INCIDENT_HISTORY_COUNT: 1,
  INCIDENT_HISTORY_MULTIPLIER: 0.75,
  /** Only one approver: the decision rests on one person's context. */
  SINGLE_APPROVER_MULTIPLIER: 0.85
});

/** Build states that count as a failed check (Bitbucket commit status states). */
export const FAILED_BUILD_STATES = Object.freeze(['FAILED', 'STOPPED']);

/** At most one expiry notice per pull request in this many hours. */
export const NOTICE_MIN_GAP_HOURS = 24;

/** How many open pull requests the hourly job recomputes per run (the rest wait for the next run). */
export const RECOMPUTE_BATCH = 40;

/** Time budget for one hourly recompute run, inside the scheduled trigger limit. */
export const RECOMPUTE_BUDGET_MS = 45000;

/** Most pull request keys kept in the open index and in one issue's index. */
export const MAX_INDEXED_PRS = 500;

/** Closed (merged or declined) pull request records are deleted this many days after closing. */
export const CLOSED_RECORD_TTL_DAYS = 30;

/** Labels and issue types that mark an incident or a postmortem. */
export const INCIDENT_ISSUE_TYPES = Object.freeze(['Incident']);
export const INCIDENT_LABELS = Object.freeze(['incident', 'postmortem']);
export const POSTMORTEM_PAGE_LABELS = Object.freeze(['postmortem', 'incident-review']);

/** Prefix of Teamwork-style operation names in logs. */
export const LOG_PREFIX = '[context-decay]';
