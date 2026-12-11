import { wants, type EmailPrefs, type PrefKind, type PrefTarget } from "./prefs";
import {
  BATCH_SIZE,
  DAILY_CAP,
  MAX_AGE_MS,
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
  };
}

export type Finish =
  | { to: "sent"; at: Date; providerId: string | null }
  | { to: "skipped"; reason: SkipReason }
  | { to: "failed"; attempts: number }
  | { to: "retry"; attempts: number; dueAt: Date };

export interface OutboxStore {
  /** Pending rows with `due_at <= now`, oldest first, at most `limit`. Raw, unparsed. */
  listDue(now: Date, limit: number): Promise<Array<Record<string, unknown>>>;
  /** Rows still `sending` that were claimed at or before `claimedBefore`. */
  listStaleSending(claimedBefore: Date, limit: number): Promise<Array<Record<string, unknown>>>;
  /**
   * Pending to sending, only if it still is pending. False when somebody else got there first.
   * `cutoff` (a batch email's upper window bound) is written in the SAME update as the claim, so a
   * producer that opens the next window the moment this row stops being pending sees it.
   */
  claim(row: OutboxRow, now: Date, cutoff?: Date): Promise<boolean>;
  /** Sending back to pending, attempts untouched. */
  release(row: OutboxRow): Promise<void>;
  finish(row: OutboxRow, outcome: Finish): Promise<void>;
  /** Rows to this recipient sent at or after `since`. */
  countSentSince(recipientId: string, since: Date): Promise<number>;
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
}
export type Skip = { skip: SkipReason };
export type BuiltForSend = BuiltEmail & {
  unsubscribe: PrefTarget | null;
  /**
   * A batch email's upper window bound (threads and clips): the instant up to which it reads.
   * The window is `(since, cutoff]`. Written on the row with the claim, so the producer starts
   * the next window at it (docs/email-producers.md).
   */
  cutoff?: Date;
};

export interface ContentPort {
  /** What is needed to decide whether to send, WITHOUT resolving an address or reading comment text. */
  facts(row: OutboxRow): Promise<Facts | Skip>;
  /** The email itself. Takes the proof that B2 was asked. */
  build(row: OutboxRow, cleared: Cleared): Promise<BuiltForSend | Skip>;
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
  /** A port threw, or the row was malformed: left alone. */
  errors: number;
  recovered: number;
  pruned: number;
}

const emptyReport = (live: boolean): FlushReport => ({ live, due: 0, sent: 0, wouldSend: 0, skipped: {}, deferred: 0, retried: 0, failed: 0, ignored: 0, errors: 0, recovered: 0, pruned: 0 });

export const summaryLine = (r: FlushReport): string =>
  `email-flush: ${r.live ? "LIVE" : "dry run (nothing is sent or written)"} due=${r.due} ${r.live ? `sent=${r.sent}` : `wouldSend=${r.wouldSend}`} deferred=${r.deferred} retried=${r.retried} failed=${r.failed} ignored=${r.ignored} errors=${r.errors} recovered=${r.recovered} pruned=${r.pruned} skipped=${JSON.stringify(r.skipped)}`;

type Decision = { kind: "skip"; reason: SkipReason } | { kind: "defer" } | { kind: "send"; cleared: Cleared; built: BuiltForSend };

export async function flushOnce(deps: FlushDeps): Promise<FlushReport> {
  const { store, live } = deps;
  if (live && !deps.mailer) throw new Error("email flusher: live without a mailer");
  const report = emptyReport(live);
  const now = deps.now();
  const batch = deps.batchSize ?? BATCH_SIZE;

  // Live only: a crash left these `sending`. Same attempts, so the same idempotency key.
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

  const sentThisRun = new Map<string, number>();
  for (const raw of await store.listDue(now, batch)) {
    const row = outboxRowOf(raw);
    if (!row) {
      report.errors += 1;
      continue;
    }
    // The second lock (the query is the first): a pending row is claimed only when due, whatever the store returned.
    if (row.status !== "pending" || row.dueAt.getTime() > now.getTime()) {
      report.ignored += 1;
      continue;
    }
    report.due += 1;
    try {
      await handle(row, deps, report, now, sentThisRun);
    } catch {
      // A port threw before the row was claimed: leave it pending. Its age bounds how long this can repeat.
      report.errors += 1;
    }
  }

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

async function handle(row: OutboxRow, deps: FlushDeps, report: FlushReport, now: Date, sentThisRun: Map<string, number>): Promise<void> {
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

  if (!deps.live) {
    report.wouldSend += 1;
    sentThisRun.set(row.recipientId, (sentThisRun.get(row.recipientId) ?? 0) + 1);
    return;
  }

  // Live from here. Claim first, so a second run cannot send the same row.
  if (!(await deps.store.claim(row, now, decision.built.cutoff))) return;
  const failure = await send(row, decision.built, deps, now);
  if (failure === null) {
    report.sent += 1;
    sentThisRun.set(row.recipientId, (sentThisRun.get(row.recipientId) ?? 0) + 1);
    return;
  }
  const attempts = row.attempts + 1;
  if (attempts >= MAX_ATTEMPTS) {
    report.failed += 1;
    await deps.store.finish(row, { to: "failed", attempts });
  } else {
    report.retried += 1;
    await deps.store.finish(row, { to: "retry", attempts, dueAt: new Date(now.getTime() + retryDelayMs(attempts)) });
  }
}

async function evaluate(row: OutboxRow, deps: FlushDeps, now: Date, sentThisRun: Map<string, number>): Promise<Decision> {
  const age = now.getTime() - row.dueAt.getTime();
  if (age > MAX_AGE_MS[row.kind]) return { kind: "skip", reason: "late" };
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

  const built = await deps.content.build(row, verdict.cleared);
  if ("skip" in built) return { kind: "skip", reason: built.skip };
  if (!isSafeEmail(built.to)) return { kind: "skip", reason: "no-address" };
  return { kind: "send", cleared: verdict.cleared, built };
}

/** Sends one claimed row. Null on success, otherwise a short failure class (never a provider message). */
async function send(row: OutboxRow, built: BuiltForSend, deps: FlushDeps, now: Date): Promise<string | null> {
  let link: string | null = null;
  if (built.unsubscribe !== null) {
    const u = deps.unsubscribe;
    if (!u || u.keys.length === 0) return "no-unsubscribe-key";
    try {
      link = unsubscribeUrl(u.siteUrl, signUnsubscribeToken({ keys: u.keys, userId: row.recipientId, target: built.unsubscribe, now }));
    } catch {
      return "unsubscribe-token";
    }
  }
  let composed;
  try {
    composed = composeOutgoing(built, row.id, row.attempts, link);
  } catch {
    return "compose";
  }
  if (!composed.ok) return composed.reason;
  let result;
  try {
    result = await (deps.mailer as Mailer)(composed.email);
  } catch {
    return "mailer-threw";
  }
  if (!result.ok) return result.error;
  try {
    await deps.store.finish(row, { to: "sent", at: now, providerId: result.id });
  } catch {
    // The send happened. A row left `sending` is recovered after ten minutes with the same key, which the provider answers with the first send.
    return null;
  }
  return null;
}
