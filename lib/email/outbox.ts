/**
 * The email outbox (schema v34): the vocabulary, pure.
 *
 * One row is one planned email to one recipient. Producers write a row and
 * nothing else; the flusher (lib/email/flusher.ts, a later PR) does the rest.
 * This file is what every side shares: the kinds and states a row can be in,
 * the reasons a row is skipped, and the limits that bound it. No client, no
 * clock, no network, no node:crypto, so the write helper (which the browser
 * bundles) can import it. The row id derivation needs a hash and lives in
 * ./outbox-id.ts.
 */

export const EMAIL_OUTBOX_TABLE = "email_outbox";

/** Matches the `kind` enum in schema v34. Order is the design's A1 table, not a priority. */
export const OUTBOX_KINDS = [
  "access_redeemed",
  "welcome",
  "program_updated",
  "workout_completed",
  "weekly_summary",
  "clips_ready",
  "thread",
] as const;
export type OutboxKind = (typeof OUTBOX_KINDS)[number];

/** Matches the `status` enum. A row only ever moves pending -> sending -> sent | skipped | failed, or back to pending on a retry. */
export const OUTBOX_STATUSES = ["pending", "sending", "sent", "skipped", "failed"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

/** A row in one of these is over. Only the retention prune ever touches it again. */
export const TERMINAL_STATUSES: readonly OutboxStatus[] = ["sent", "skipped", "failed"];

/**
 * Why a row was not sent. Short classes, never a provider message (those can
 * quote an address). The column holds 40 characters.
 */
export const SKIP_REASONS = [
  "opted-out",
  "no-consent",
  "unlinked",
  "empty",
  "late",
  "capped",
  "not-allowed",
  "no-address",
  "no-content",
  // The provider answered an idempotency key we reused with a DIFFERENT payload (409 invalid_idempotent_request): the first send
  // almost certainly landed and this one differs only because the rebuilt email did. Never retried, and always alerted.
  "sent-unconfirmed",
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

/** The flusher gives up on a row after this many failed sends. */
export const MAX_ATTEMPTS = 5;

/** Backoff before a retry, by the attempt that just failed: 1, 5, then 30 minutes (design D1). */
export const RETRY_DELAYS_MS: readonly number[] = [1, 5, 30].map((m) => m * 60_000);

/**
 * After an ambiguous failure (a timeout, a network error, a 5xx, a 429) the row waits this long and is sent again with the SAME
 * idempotency key, so a send that did land is answered with the first result. It is bounded by the row's age (`MAX_AGE_MS`).
 */
export const AMBIGUOUS_RETRY_MS = 5 * 60_000;

/** A dry run proves emails render by building this many; the rest are counted, not built (it would rebuild the same rows every minute). */
export const DRY_RUN_BUILD_CAP = 5;

/** A send that was claimed and never recorded is read as pending again after this long (design D1). */
export const SENDING_TIMEOUT_MS = 10 * 60_000;

/** Rows that are over are deleted after this long (design D0, data minimisation). */
export const RETENTION_MS = 90 * 24 * 60 * 60_000;

/** At most this many emails to one recipient in 24 hours, whatever the kind (design D1). */
export const DAILY_CAP = 20;

/** Comment and reply emails batch for this long from the first comment (design D1). */
export const THREAD_WINDOW_MS = 15 * 60_000;

/**
 * How long past `due_at` a row may still be sent. Older than this it is
 * `skipped: late`, so turning the live switch on, or catching up after an
 * outage, never sends a backlog and a Monday email never says "Sunday"
 * (design D4: the weekly summary is 12 hours, the rest 24).
 */
export const MAX_AGE_MS: Readonly<Record<OutboxKind, number>> = {
  access_redeemed: 24 * 60 * 60_000,
  welcome: 24 * 60 * 60_000,
  program_updated: 24 * 60 * 60_000,
  workout_completed: 24 * 60 * 60_000,
  weekly_summary: 12 * 60 * 60_000,
  clips_ready: 24 * 60 * 60_000,
  thread: 24 * 60 * 60_000,
};

/** Rows one run looks at. A backlog drains over several runs, oldest first. */
export const BATCH_SIZE = 50;

/** The wait before the next try, after `attempts` tries have already failed or been deferred. 30 minutes from the third on. */
export const retryDelayMs = (attempts: number): number => RETRY_DELAYS_MS[Math.min(Math.max(attempts, 1), RETRY_DELAYS_MS.length) - 1];

/** Column sizes, so a writer can refuse a value the database would. */
export const ID_MAX = 36;
export const SKIP_REASON_MAX = 40;
export const PROVIDER_ID_MAX = 64;

export const isOutboxKind = (value: unknown): value is OutboxKind =>
  typeof value === "string" && (OUTBOX_KINDS as readonly string[]).includes(value);
export const isOutboxStatus = (value: unknown): value is OutboxStatus =>
  typeof value === "string" && (OUTBOX_STATUSES as readonly string[]).includes(value);
