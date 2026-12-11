import { OUTBOX_KINDS, type OutboxKind } from "./outbox";

/**
 * The send budget and the send pace (docs/email-notifications.md, "Send budget and pace").
 *
 * Two limits the provider enforces, and one rule about who goes first:
 *
 *   EMAIL_DAILY_BUDGET   the most emails this flusher sends in one UTC calendar day, whoever they go to. Resend's own daily quota
 *                        is a UTC calendar day that resets at midnight UTC (free plan: 100 a day) and is shared with every other
 *                        email the team sends (password resets, the waiting-list emails, mail received on the domain). The budget
 *                        is set BELOW that, so the flusher stops before the provider does.
 *   SENDS_PER_SECOND     the pace, 5 a second. Resend's default is 10 requests a second per team, across every key; half of it is
 *                        left for everything else.
 *   priority             the weekly summary is a bulk send (a burst on Sunday evening) and never worth starving a welcome email,
 *                        a coach's "workout completed" or a comment for. The flusher lists and sends every other kind first, and
 *                        weekly emails may use only part of the day's budget (the rest is held for the others).
 *
 * A row the budget has no room for is not failed and not skipped: it is put back to the next UTC midnight with its attempts
 * unchanged (so the same idempotency key). A row due at midnight is not "due" now, so it is also out of the stale-heartbeat's
 * sight, and it is not retried every minute. It still ages out as `late` from its creation, so a Sunday email never arrives on
 * Tuesday.
 */

/** Sends per second. Never changed from the environment. */
export const SENDS_PER_SECOND = 5;

/** The weekly summary may use at most this much of the day's budget less the share kept for the other kinds. */
export const WEEKLY_RESERVE_FRACTION = 0.2;

export const WEEKLY_KINDS: readonly OutboxKind[] = ["weekly_summary"];
/** Everything else: sent first, and allowed the whole budget. */
export const PRIORITY_KINDS: readonly OutboxKind[] = OUTBOX_KINDS.filter((k) => !WEEKLY_KINDS.includes(k));

export const EMAIL_DAILY_BUDGET_ENV = "EMAIL_DAILY_BUDGET";
const MAX_BUDGET = 1_000_000;

/** Midnight UTC at the start of the day `at` falls in. */
export const utcDayStart = (at: Date): Date => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
/** The next midnight UTC strictly after `at`: when the budget resets. */
export const nextUtcMidnight = (at: Date): Date => new Date(utcDayStart(at).getTime() + 24 * 60 * 60_000);

/**
 * `EMAIL_DAILY_BUDGET`: a whole number of 1 or more, digits only. Anything else (empty, 0, 1.5, -3, "100/day", "unlimited") is not
 * a budget and returns null.
 */
export function parseDailyBudget(raw: string | undefined | null): number | null {
  if (raw == null) return null;
  const text = raw.trim();
  if (!/^[0-9]{1,7}$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= MAX_BUDGET ? n : null;
}

/** What the weekly summary may spend: the budget less the share held for every other kind (at least one send). */
export const weeklyCeiling = (daily: number): number => Math.max(0, daily - Math.max(1, Math.ceil(daily * WEEKLY_RESERVE_FRACTION)));

/** The day's spending, counted in one run. */
export interface BudgetLedger {
  readonly daily: number;
  readonly used: number;
  canSpend(kind: OutboxKind): boolean;
  spend(): void;
  /** The provider says the day's quota is gone whatever we counted: nothing more today. */
  exhaust(): void;
}

export function createLedger(daily: number, usedAlready: number): BudgetLedger {
  let used = Math.max(0, usedAlready);
  const weekly = weeklyCeiling(daily);
  return {
    daily,
    get used() {
      return used;
    },
    canSpend: (kind) => used < (WEEKLY_KINDS.includes(kind) ? weekly : daily),
    spend: () => {
      used += 1;
    },
    exhaust: () => {
      used = Math.max(used, daily);
    },
  };
}

/**
 * A pacer: `await pace()` before each request returns no sooner than 1/perSecond after the one before. The clock and the sleep are
 * injected, so a test runs it on a fake clock and the real run uses `Date.now` and `setTimeout`.
 */
export function createPacer(options: { perSecond: number; now: () => number; sleep: (ms: number) => Promise<void> }): () => Promise<void> {
  const interval = 1000 / options.perSecond;
  let next = Number.NEGATIVE_INFINITY;
  return async () => {
    const wait = next - options.now();
    if (wait > 0) await options.sleep(wait);
    next = Math.max(options.now(), next) + interval;
  };
}
