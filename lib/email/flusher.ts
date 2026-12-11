import { wants, type EmailPrefs, type PrefKind, type PrefTarget } from "./prefs";
import {
  BATCH_SIZE,
  DAILY_CAP,
  MAX_AGE_MS,
  AMBIGUOUS_RETRY_MS,
  DRY_RUN_BUILD_CAP,
  MAX_ATTEMPTS,
  SENDING_TIMEOUT_MS,
  RETENTION_MS,
  isOutboxKind,
  isOutboxStatus,
  retryDelayMs,
  type OutboxKind,
  type OutboxStatus,
  type SkipReason,
} from "./outbox";
import { createLedger, nextUtcMidnight, utcDayStart, PRIORITY_KINDS, WEEKLY_KINDS, type BudgetLedger } from "./budget";
import { consentState, decide, type B2Rule, type Cleared, type GateSetting } from "./consent-policy";
import { isAllowed, type Allowlist } from "./rails";
import { composeOutgoing, type BuiltEmail } from "./mail";
import { signUnsubscribeToken, unsubscribeUrl, type UnsubscribeKey } from "./unsubscribe-token";
import { isSafeEmail } from "@/lib/marketing/leads";
import type { Mailer } from "@/lib/marketing/email/send";

/**
 * The email flusher's engine (design D1, B2; docs/email-notifications.md).
 *
 * One run, `flushOnce`, is pure policy over injected ports: a store of outbox
 * rows, a prefs reader, a consent reader, a content builder and a mailer. It
 * knows no Appwrite, no Resend and no template. That is what lets the tests
 * run it against an in-memory store and a fake mailer, and what makes the
 * dry run the same code as the live run minus every write.
 *
 * THE RAILS (lib/email/rails.ts)
 *   - `live` false (the default): a READ-ONLY dry run. It evaluates every due
 *     row exactly as a live run would, builds the email to prove it renders,
 *     and counts what it would do. It never claims, sends, updates, recovers
 *     or prunes, and never calls the mailer.
 *   - `allowlist`: a recipient outside it is `skipped: not-allowed`. Terminal,
 *     so widening the list later does not release an old backlog.
 *
 * WHAT A ROW GOES THROUGH (each check is made at SEND time, not at enqueue)
 *   1. Not due yet (`due_at` in the future, or unreadable): ignored, never
 *      claimed. The query also filters it out; this is the second lock.
 *   2. Older than its kind's max age: `skipped: late`.
 *   3. Not on the allowlist: `skipped: not-allowed`.
 *   4. The content port's facts: link revoked, nothing left to say, no address:
 *      a skip with that reason.
 *   5. Preferences: the master switch and the kind's switch. Off: `skipped: opted-out`.
 *      (The thank-you has no switch.)
 *   6. B2 consent (lib/email/consent-policy.ts). A withheld athlete: `skipped:
 *      no-consent`. `held: null` or an undeclared gate: not sent, deferred, looked at
 *      again next time, and after MAX_ATTEMPTS looks `skipped: no-consent`.
 *   7. The daily cap: `skipped: capped`.
 *   8. Claim, build, send, record. A send failure is a counted retry, 1, 5
 *      then 30 minutes apart, and `failed` at the fifth.
 *
 * A row left `sending` by a crash is read as pending again after ten minutes
 * and keeps its attempt count, so its idempotency key is unchanged and the
 * provider answers with the first send rather than a second.
 *
 * LOGGING: the summary is counts. No address, no subject, no body, no id.
 */

export interface OutboxRow {
  id: string;
  kind: OutboxKind;
  recipientId: string;
  subjectId: string;
  refId: string | null;
  seq: number;
  status: OutboxStatus;
  dueAt: Date;
  since: Date | null;
  cutoff: Date | null;
  attempts: number;
  claimedAt: Date | null;
  /** When the row was planned (`$createdAt`). Stable for the row's life, so it anchors the unsubscribe token and the row's age. */
  createdAt: Date | null;
}

const asDate = (value: unknown): Date | null => {
  if (typeof value !== "string" || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};
const asId = (value: unknown): string | null => (typeof value === "string" && value.length >= 1 && value.length <= 36 ? value : null);

/** A stored row as the engine reads it, or null when it is malformed. A malformed row is counted and left alone. */
export function outboxRowOf(raw: Record<string, unknown>): OutboxRow | null {
  const id = asId(raw.$id);
  const recipientId = asId(raw.recipient_id);
  const subjectId = asId(raw.subject_id);
  const dueAt = asDate(raw.due_at);
  if (!id || !recipientId || !subjectId || !dueAt) return null;
  if (!isOutboxKind(raw.kind) || !isOutboxStatus(raw.status)) return null;
  const attempts = typeof raw.attempts === "number" && Number.isInteger(raw.attempts) && raw.attempts >= 0 ? raw.attempts : null;
  const seq = typeof raw.seq === "number" && Number.isInteger(raw.seq) && raw.seq >= 1 ? raw.seq : null;
  if (attempts === null || seq === null) return null;
  return {
    id,
    kind: raw.kind,
    recipientId,
    subjectId,
    refId: raw.ref_id == null ? null : asId(raw.ref_id),
    seq,
    status: raw.status,
    dueAt,
    since: asDate(raw.since),
    cutoff: asDate(raw.cutoff),
    attempts,
    claimedAt: asDate(raw.claimed_at),
    createdAt: asDate(raw.$createdAt),
  };
}

export type Finish =
  | { to: "sent"; at: Date; providerId: string | null }
  | { to: "skipped"; reason: SkipReason }
  | { to: "failed"; attempts: number }
  /** `keepCutoff`: the same window is sent again (an ambiguous failure, an error), so the payload and idempotency key stay identical. */
  | { to: "retry"; attempts: number; dueAt: Date; keepCutoff?: boolean };

export interface OutboxStore {
  /** Pending rows with `due_at <= now`, oldest first, at most `limit`, of these kinds only when given. Raw, unparsed. */
  listDue(now: Date, limit: number, kinds?: readonly OutboxKind[]): Promise<Array<Record<string, unknown>>>;
  /** Rows still `sending` that were claimed at or before `claimedBefore`. */
  listStaleSending(claimedBefore: Date, limit: number): Promise<Array<Record<string, unknown>>>;
  /**
   * Pending to sending, only if it still is pending AND still due (`due_at <= now`: a producer may have moved a debounced row
   * on since it was listed). False when somebody else got there first or the row was rescheduled.
   * `cutoff` (a batch email's upper window bound) is written in the SAME update as the claim, so a
   * producer that opens the next window the moment this row stops being pending sees it.
   */
  claim(row: OutboxRow, now: Date, cutoff?: Date): Promise<boolean>;
  /** Sending back to pending, attempts untouched. */
  release(row: OutboxRow): Promise<void>;
  finish(row: OutboxRow, outcome: Finish): Promise<void>;
  /** Rows to this recipient sent at or after `since`. */
  countSentSince(recipientId: string, since: Date): Promise<number>;
  /** Rows sent at or after `since`, to anyone: what the day's budget has spent. */
  countAllSentSince(since: Date): Promise<number>;
  /** Over rows (sent, skipped, failed) due before `before`. */
  listExpired(before: Date, limit: number): Promise<Array<Record<string, unknown>>>;
  remove(row: OutboxRow): Promise<void>;
}

export interface Facts {
  /** The switch that governs this email, or null for the thank-you, which has none. */
  prefKind: PrefKind | null;
  b2: B2Rule;
  /** Whose health consent B2 asks about (the athlete). Null on a rule other than `always` reads as unknown. */
  consentAthleteId: string | null;
  /**
   * A batch email (clips, a comment thread) reads a window `(since, cutoff]`. The engine fixes the cutoff at the moment of the
   * claim, writes it with the claim, and then builds up to it: nothing that arrives later is lost or sent twice.
   */
  windowed?: boolean;
}
export type Skip = { skip: SkipReason };
export type BuiltForSend = BuiltEmail & { unsubscribe: PrefTarget | null };

export interface ContentPort {
  /** What is needed to decide whether to send, WITHOUT resolving an address or reading comment text. */
  facts(row: OutboxRow): Promise<Facts | Skip>;
  /**
   * The email itself. Takes the proof that B2 was asked, and, for a windowed row, the cutoff the claim fixed
   * (a live run builds AFTER the claim). Deterministic for a given row and cutoff, so a rebuild after a crash or an
   * ambiguous failure produces the same payload and the provider's idempotency key still matches.
   */
  build(row: OutboxRow, cleared: Cleared, cutoff?: Date): Promise<BuiltForSend | Skip>;
}

export interface ConsentPort {
  gate: GateSetting;
  /** `consentHeld`'s answer: true, false, or null for unreadable or an unknown wording. Called only with the gate on. */
  held(athleteId: string): Promise<boolean | null>;
}

export interface FlushDeps {
  store: OutboxStore;
  prefs: (userId: string) => Promise<EmailPrefs>;
  consent: ConsentPort;
  content: ContentPort;
  /** Null is allowed only in a dry run. */
  mailer: Mailer | null;
  live: boolean;
  allowlist: Allowlist;
  /** Signing keys and the site origin, for the one-click link. */
  unsubscribe: { keys: readonly UnsubscribeKey[]; siteUrl: string } | null;
  now: () => Date;
  log: (line: string) => void;
  batchSize?: number;
  /** The day's send budget (EMAIL_DAILY_BUDGET), a UTC calendar day across every recipient. Null or absent: no budget. */
  budget?: { daily: number } | null;
  /** Awaited before each request to the provider, so sends are paced (5 a second). Absent: no pacing. */
  pace?: () => Promise<void>;
}

export interface FlushReport {
  live: boolean;
  /** Rows read and parsed. */
  due: number;
  sent: number;
  /** Dry run only: rows a live run would send. */
  wouldSend: number;
  skipped: Partial<Record<SkipReason, number>>;
  /** Looked at and put off (consent unknown). */
  deferred: number;
  retried: number;
  failed: number;
  /** Returned by the store but not pending and due: never claimed, never touched. */
  ignored: number;
  /** A port threw, or the row was malformed. A thrown row is put back five minutes (same key) so it cannot hold the head of the line. */
  errors: number;
  /** The provider rejected a reused idempotency key with a different payload: the first send almost certainly landed. Never retried. */
  unconfirmed: number;
  /** Rows the day's budget had no room for: put back to the next UTC midnight, attempts unchanged (a dry run only counts them). */
  budgetDeferred: number;
  /** The provider said the daily quota is gone (429 daily_quota_exceeded): the budget is set above what is really left. Needs a person. */
  quota: number;
  /** The budget in use: sends counted today, and the daily limit. Null with no budget. */
  budgetUsed: number | null;
  budgetDaily: number | null;
  /** Dry run only: rows counted as would-send without being built (the build cap). */
  unbuilt: number;
  /** Dry run only: rows built to prove they render, at most the build cap. */
  built: number;
  recovered: number;
  pruned: number;
}

const emptyReport = (live: boolean): FlushReport => ({ live, due: 0, sent: 0, wouldSend: 0, skipped: {}, deferred: 0, retried: 0, failed: 0, ignored: 0, errors: 0, unconfirmed: 0, budgetDeferred: 0, quota: 0, budgetUsed: null, budgetDaily: null, unbuilt: 0, built: 0, recovered: 0, pruned: 0 });

export const summaryLine = (r: FlushReport): string =>
  `email-flush: ${r.live ? "LIVE" : "dry run (nothing is sent or written)"} due=${r.due} ${r.live ? `sent=${r.sent}` : `wouldSend=${r.wouldSend}`} deferred=${r.deferred} retried=${r.retried} failed=${r.failed} ignored=${r.ignored} errors=${r.errors} unconfirmed=${r.unconfirmed} quota=${r.quota}${r.budgetDaily === null ? "" : ` budget=${r.budgetUsed}/${r.budgetDaily} budgetDeferred=${r.budgetDeferred}`}${r.live ? "" : ` unbuilt=${r.unbuilt}`} recovered=${r.recovered} pruned=${r.pruned} skipped=${JSON.stringify(r.skipped)}`;

type Decision = { kind: "skip"; reason: SkipReason } | { kind: "defer" } | { kind: "send"; cleared: Cleared; facts: Facts };

export async function flushOnce(deps: FlushDeps): Promise<FlushReport> {
  const { store, live } = deps;
  if (live && !deps.mailer) throw new Error("email flusher: live without a mailer");
  const report = emptyReport(live);
  const now = deps.now();
  const batch = deps.batchSize ?? BATCH_SIZE;

  // Live only: a crash left these `sending`. Same attempts and same cutoff, so the same idempotency key and the same payload.
  if (live) {
    for (const raw of await store.listStaleSending(new Date(now.getTime() - SENDING_TIMEOUT_MS), batch)) {
      const row = outboxRowOf(raw);
      if (!row || row.status !== "sending") continue;
      try {
        await store.release(row);
        report.recovered += 1;
      } catch {
        report.errors += 1;
      }
    }
  }

  // The day's budget (a UTC calendar day, every recipient). If today's count cannot be read, nothing is sent: a send without knowing
  // what is left could be the one past the provider's quota.
  let ledger: BudgetLedger | null = null;
  if (deps.budget) {
    try {
      ledger = createLedger(deps.budget.daily, await store.countAllSentSince(utcDayStart(now)));
      report.budgetDaily = deps.budget.daily;
      report.budgetUsed = ledger.used;
    } catch {
      report.errors += 1;
      deps.log(summaryLine(report));
      return report;
    }
  }

  // Every kind but the weekly summary first, then the weekly summary: a Sunday burst of weekly emails is the oldest in the queue and
  // would otherwise sit in front of a welcome email or a coach's comment. A row a fake store returns twice is handled once.
  const sentThisRun = new Map<string, number>();
  const seen = new Set<string>();
  for (const kinds of [PRIORITY_KINDS, WEEKLY_KINDS]) {
    for (const raw of await store.listDue(now, batch, kinds)) {
      const row = outboxRowOf(raw);
      if (!row) {
        report.errors += 1;
        continue;
      }
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      // The second lock (the query is the first): a pending row is claimed only when due, whatever the store returned.
      if (row.status !== "pending" || row.dueAt.getTime() > now.getTime()) {
        report.ignored += 1;
        continue;
      }
      report.due += 1;
      try {
        await handle(row, deps, report, now, sentThisRun, ledger);
      } catch {
        // A port threw. Put the row back five minutes with the same attempts (so the same idempotency key): it leaves the
        // head of the list, so rows that keep throwing cannot starve the ones behind them, and it ages out as `late`.
        report.errors += 1;
        if (live) {
          try {
            await store.finish(row, { to: "retry", attempts: row.attempts, dueAt: new Date(now.getTime() + AMBIGUOUS_RETRY_MS), keepCutoff: true });
          } catch {
            // The row stays as it is (pending, or `sending` and recovered after ten minutes).
          }
        }
      }
    }
  }
  if (ledger) report.budgetUsed = ledger.used;

  if (live) {
    for (const raw of await store.listExpired(new Date(now.getTime() - RETENTION_MS), batch)) {
      const row = outboxRowOf(raw);
      if (!row || row.status === "pending" || row.status === "sending") continue;
      try {
        await store.remove(row);
        report.pruned += 1;
      } catch {
        report.errors += 1;
      }
    }
  }

  deps.log(summaryLine(report));
  return report;
}

const bump = (report: FlushReport, reason: SkipReason) => {
  report.skipped[reason] = (report.skipped[reason] ?? 0) + 1;
};

async function handle(row: OutboxRow, deps: FlushDeps, report: FlushReport, now: Date, sentThisRun: Map<string, number>, ledger: BudgetLedger | null): Promise<void> {
  const decision = await evaluate(row, deps, now, sentThisRun);

  if (decision.kind === "skip") {
    bump(report, decision.reason);
    if (deps.live) await deps.store.finish(row, { to: "skipped", reason: decision.reason });
    return;
  }

  if (decision.kind === "defer") {
    const attempts = row.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      // Bounded: still unknown after the last look reads as withheld.
      bump(report, "no-consent");
      if (deps.live) await deps.store.finish(row, { to: "skipped", reason: "no-consent" });
    } else {
      report.deferred += 1;
      if (deps.live) await deps.store.finish(row, { to: "retry", attempts, dueAt: new Date(now.getTime() + retryDelayMs(attempts)) });
    }
    return;
  }

  // The day's budget. A row that would send but has no room goes to the next UTC midnight, attempts unchanged (so the same key if
  // it is retried), not to `skipped`: it is not wrong, only not today. Rows that skip or defer for any other reason cost nothing.
  if (ledger && !ledger.canSpend(row.kind)) {
    report.budgetDeferred += 1;
    if (deps.live) await deps.store.finish(row, { to: "retry", attempts: row.attempts, dueAt: nextUtcMidnight(now), keepCutoff: true });
    return;
  }

  if (!deps.live) {
    sentThisRun.set(row.recipientId, (sentThisRun.get(row.recipientId) ?? 0) + 1);
    // Prove it renders, for the first few only: the same fifty rows would otherwise be rebuilt every minute.
    if (report.built >= DRY_RUN_BUILD_CAP) {
      report.wouldSend += 1;
      ledger?.spend();
      report.unbuilt += 1;
      return;
    }
    report.built += 1;
    const built = await deps.content.build(row, decision.cleared, row.cutoff ?? undefined);
    if ("skip" in built) {
      bump(report, built.skip);
    } else if (!isSafeEmail(built.to)) {
      bump(report, "no-address");
    } else {
      report.wouldSend += 1;
      ledger?.spend();
    }
    return;
  }

  // Live from here. Claim first, so a second run cannot send the same row, and fix a batch window's cutoff AT the claim: the
  // build below reads up to it, and the producer opens the next window from it the moment this row stops being pending.
  const cutoff = row.cutoff ?? (decision.facts.windowed ? deps.now() : undefined);
  if (!(await deps.store.claim(row, now, row.cutoff ? undefined : cutoff))) return;

  const built = await deps.content.build(row, decision.cleared, cutoff);
  if ("skip" in built) {
    bump(report, built.skip);
    await deps.store.finish(row, { to: "skipped", reason: built.skip });
    return;
  }
  if (!isSafeEmail(built.to)) {
    bump(report, "no-address");
    await deps.store.finish(row, { to: "skipped", reason: "no-address" });
    return;
  }

  const failure = await send(row, built, deps, now);
  if (failure === null) {
    report.sent += 1;
    ledger?.spend();
    sentThisRun.set(row.recipientId, (sentThisRun.get(row.recipientId) ?? 0) + 1);
    return;
  }
  switch (failure) {
    case "quota":
      // The provider's own daily quota is gone (it is shared with every other email the team sends), whatever we counted. Nothing
      // more today, and it needs a person: lower EMAIL_DAILY_BUDGET. Same attempts and key; the quota resets at midnight UTC.
      report.quota += 1;
      ledger?.exhaust();
      await deps.store.finish(row, { to: "retry", attempts: row.attempts, dueAt: nextUtcMidnight(now), keepCutoff: true });
      return;
    case "unconfirmed":
      // Never retried: a second send could be the duplicate. The report, the exit code and the alert say so.
      report.unconfirmed += 1;
      await deps.store.finish(row, { to: "skipped", reason: "sent-unconfirmed" });
      return;
    case "ambiguous":
      // The first send may have landed. Same attempts, same cutoff, same key: the provider answers with the first result.
      report.retried += 1;
      await deps.store.finish(row, { to: "retry", attempts: row.attempts, dueAt: new Date(now.getTime() + AMBIGUOUS_RETRY_MS), keepCutoff: true });
      return;
    case "definitive": {
      const attempts = row.attempts + 1;
      if (attempts >= MAX_ATTEMPTS) {
        report.failed += 1;
        await deps.store.finish(row, { to: "failed", attempts });
      } else {
        report.retried += 1;
        await deps.store.finish(row, { to: "retry", attempts, dueAt: new Date(now.getTime() + retryDelayMs(attempts)) });
      }
    }
  }
}

async function evaluate(row: OutboxRow, deps: FlushDeps, now: Date, sentThisRun: Map<string, number>): Promise<Decision> {
  // Age runs from the earlier of planning and due: a row pushed back by retries or a debounce still ages out.
  const born = row.createdAt ? Math.min(row.createdAt.getTime(), row.dueAt.getTime()) : row.dueAt.getTime();
  if (now.getTime() - born > MAX_AGE_MS[row.kind]) return { kind: "skip", reason: "late" };
  if (!isAllowed(deps.allowlist, row.recipientId)) return { kind: "skip", reason: "not-allowed" };

  const facts = await deps.content.facts(row);
  if ("skip" in facts) return { kind: "skip", reason: facts.skip };

  if (facts.prefKind !== null && !wants(await deps.prefs(row.recipientId), facts.prefKind)) return { kind: "skip", reason: "opted-out" };

  // B2, asked now. `always` never reads consent. A gate that is off needs no read.
  let state = consentState(deps.consent.gate, null);
  if (facts.b2 !== "always" && deps.consent.gate === "on") {
    state = consentState("on", facts.consentAthleteId === null ? null : await deps.consent.held(facts.consentAthleteId));
  }
  const verdict = decide(facts.b2, state);
  if (verdict.action === "skip") return { kind: "skip", reason: verdict.reason };
  if (verdict.action === "defer") return { kind: "defer" };

  const sinceDay = new Date(now.getTime() - 24 * 60 * 60_000);
  const already = (await deps.store.countSentSince(row.recipientId, sinceDay)) + (sentThisRun.get(row.recipientId) ?? 0);
  if (already >= DAILY_CAP) return { kind: "skip", reason: "capped" };

  return { kind: "send", cleared: verdict.cleared, facts };
}

/**
 * How a failed send is read, from the mailer's short error and the provider's error name:
 *   definitive   nothing was sent and a changed request is needed or the row is broken (a 4xx other than the ones below,
 *                or a local failure before the wire): the idempotency key moves on and the attempt counts.
 *   ambiguous    the first send may have landed (a timeout, a network error, a 5xx), or was not processed (429, 408, a
 *                concurrent-request 409): the SAME key is sent again, so a send that did land is answered with the first result.
 *   unconfirmed  409 `invalid_idempotent_request`: the key was seen with a different payload, so the first send landed.
 *   quota        429 `daily_quota_exceeded`: nothing was sent and Resend does not queue it. The row waits for the next UTC midnight
 *                with the same key, the budget is closed for the rest of the run, and the run exits 1 (the budget is set too high).
 */
export type FailureClass = "definitive" | "ambiguous" | "unconfirmed" | "quota";

export function classifySendFailure(error: string, detail?: string | null): FailureClass {
  const http = /^http-(\d{3})$/.exec(error);
  if (http) {
    const status = Number(http[1]);
    if (status === 409) return detail === "invalid_idempotent_request" ? "unconfirmed" : "ambiguous";
    // 429 daily_quota_exceeded: Resend does not queue or retry it, and nothing was sent. Not a retry in five minutes: tomorrow.
    if (status === 429 && detail === "daily_quota_exceeded") return "quota";
    if (status === 408 || status === 429 || status >= 500) return "ambiguous";
    if (status >= 400) return "definitive";
    return "ambiguous";
  }
  if (error === "timeout" || error === "network" || error === "mailer-threw") return "ambiguous";
  // bad-header, no-address, no-unsubscribe-key, unsubscribe-token, compose: nothing reached the provider.
  return "definitive";
}

/** Sends one claimed row. Null on success, otherwise how the failure is read (never a provider message). */
async function send(row: OutboxRow, built: BuiltForSend, deps: FlushDeps, now: Date): Promise<FailureClass | null> {
  let link: string | null = null;
  if (built.unsubscribe !== null) {
    const u = deps.unsubscribe;
    if (!u || u.keys.length === 0) return "definitive";
    try {
      // Issued at the row's creation, not at this attempt: the token is in the payload, and a rebuild of the same row (after a
      // crash or an ambiguous failure) must produce the same bytes or the provider rejects the reused idempotency key.
      link = unsubscribeUrl(u.siteUrl, signUnsubscribeToken({ keys: u.keys, userId: row.recipientId, target: built.unsubscribe, now: row.createdAt ?? row.dueAt }));
    } catch {
      return "definitive";
    }
  }
  let composed;
  try {
    composed = composeOutgoing(built, row.id, row.attempts, link);
  } catch {
    return "definitive";
  }
  if (!composed.ok) return "definitive";
  let result;
  try {
    await deps.pace?.();
    result = await (deps.mailer as Mailer)(composed.email);
  } catch {
    return "ambiguous";
  }
  if (!result.ok) return classifySendFailure(result.error, result.detail);
  try {
    await deps.store.finish(row, { to: "sent", at: now, providerId: result.id });
  } catch {
    // The send happened. A row left `sending` is recovered after ten minutes with the same key, which the provider answers with the first send.
    return null;
  }
  return null;
}
