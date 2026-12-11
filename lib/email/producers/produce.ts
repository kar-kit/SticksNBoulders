import type { Row } from "@/appwrite/documents/provenance";
import type { WriteDeps } from "@/appwrite/documents/write";
import type { NotifyReader } from "@/lib/push/dispatch";
import { classifyEmailEvent, type EmailEvent } from "@/lib/push/email-event";
import { isFreshClip, recipientsFor } from "@/lib/push/notify-event";
import { b2Rule, consentState, decide, type B2Rule, type GateSetting } from "../consent-policy";
import { EMAIL_OUTBOX_TABLE, THREAD_WINDOW_MS, type OutboxKind } from "../outbox";
import { enqueue } from "./enqueue";

/**
 * The notify Function's email half (design F2 step 6, kinds 3, 5, 6 and 7).
 *
 * A producer plans emails and sends none. It writes `email_outbox` rows (ids
 * and timings) and the flusher, on forge, resolves the address, re-checks
 * preferences, link and consent, fetches any comment text at send time and
 * sends. So nothing here reads an address, renders or touches Resend, and the
 * notify Function needs no new scope.
 *
 * Every branch is idempotent. Both event spellings can fire for one write and
 * a Function can run late or twice, so a row id is derived from what the email
 * is about (outbox-row, `eo_` + hash) and a create that finds it is a success.
 *
 * It never throws out of `produceEmails` as a policy of the caller, main.ts,
 * which logs and answers 200 (a failed execution takes validate-row down).
 * It does not swallow errors itself: a test can see them.
 */

export interface EmailReader extends NotifyReader {
  /** As NotifyReader, plus the newest-first read the batch windows need. */
  listRows(
    tableId: string,
    where: Readonly<Record<string, string | readonly string[]>>,
    limit: number,
    order?: { orderDesc?: string; orderAsc?: string },
  ): Promise<Row[]>;
}

export interface EmailProducerDeps {
  reader: EmailReader;
  write: WriteDeps;
  now: () => Date;
  /**
   * The gate as this Function's environment declares it, and `consentHeld`'s
   * answer. The same shape as the flusher's ConsentPort, so both ask
   * `consent-policy.ts` the same question. `held` is called only with the gate on.
   */
  consent: ProducerConsent;
  log?: (message: string) => void;
}

export interface ProducerConsent {
  gate: GateSetting;
  held(athleteId: string): Promise<boolean | null>;
}

export type ProduceResult =
  | { action: "skip"; reason: string }
  | {
      action: "enqueued";
      kind: OutboxKind;
      /** Coaches or the athlete it is for. */
      recipients: number;
      /** New outbox rows, new batch windows opened. */
      created: number;
      /** Already planned (a 409), or a window already open. */
      existing: number;
    };

/** One athlete's coaches at most, as dispatch reads them. */
const LINKS_PAGE = 25;

/**
 * The settle delay after a session finishes (design D3). The offline queue can
 * write a session's sets and clips just after `finishSession`, and the email
 * reads them at flush time.
 */
export const WORKOUT_SETTLE_MS = 10 * 60_000;
/** The quiet period for a clip batch (D2): uploads on gym wifi run long. */
export const CLIPS_QUIET_MS = 10 * 60_000;
// THREAD_WINDOW_MS (15 minutes, D1) is the outbox vocabulary's, in ../outbox.

/**
 * A finish older than this is not "just finished". Every later update to a
 * finished session fires the same event (a rename, a History edit, totals
 * recomputed), so without a limit the first such edit after this ships would
 * email a coach about a workout from months ago. [Inference] 24 hours covers a
 * session finished offline and synced the next day; the design is silent on
 * this and it is Joey's to widen.
 */
export const SESSION_FRESH_MS = 24 * 60 * 60_000;
/** Clock skew between the athlete's device (which stamps `finished_at`) and the instance. */
const SKEW_MS = 5 * 60_000;

const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const at = (ms: number) => new Date(ms);

/** An athlete's active coaches. `recipientsFor` re-checks every row, so a query that dropped a filter cannot widen it. */
async function activeCoaches(reader: EmailReader, athleteId: string): Promise<string[]> {
  const links = await reader.listRows("coach_athlete_links", { athlete_id: athleteId, status: "active" }, LINKS_PAGE);
  return recipientsFor(links, athleteId);
}

/**
 * B2 at enqueue, through the one policy the flusher also uses
 * (lib/email/consent-policy.ts). Only a WITHHELD athlete stops a row: a row is
 * ids and timings, and the flusher asks again at send time, so an unreadable
 * answer or an undeclared gate (`defer` in the policy) is planned and decided
 * there rather than lost here. Fail closed is the flusher's job, and it sends
 * nothing for those states unless the read comes good.
 */
async function consentStops(deps: EmailProducerDeps, rule: B2Rule, athleteId: string): Promise<boolean> {
  // Only a gated email can be stopped here. `degrade` (3 and 6) is planned whatever the consent: the flusher drops the gated part.
  if (rule !== "gated") return false;
  let held: boolean | null = null;
  if (deps.consent.gate === "on") {
    try {
      held = await deps.consent.held(athleteId);
    } catch {
      held = null;
    }
  }
  return decide(rule, consentState(deps.consent.gate, held)).action === "skip";
}

interface Window {
  kind: OutboxKind;
  subjectId: string;
  recipientId: string;
  dueAt: Date;
  /** Where the window opens if no earlier window closed at a known cutoff. Must lie BEFORE the first item. */
  openedBefore: Date;
}

/**
 * Opens a batch window unless one is already open (design D1 and D2).
 *
 * The newest row for (kind, subject, recipient) decides. A `pending` row means
 * the window is open and the flusher will read everything in it, so there is
 * nothing to write. Anything else (none, `sending`, `sent`, `skipped`,
 * `failed`) means the next item opens `seq + 1`, whose lower bound is the
 * previous window's `cutoff` when it recorded one, so each item sits in
 * exactly one window.
 *
 * A duplicate event for an item already emailed opens an empty `seq + 1`
 * whose `since` is that cutoff: the flusher finds nothing in it and skips it
 * as `empty` (D1, step 3). Harmless, and cheaper than a read per item.
 */
async function openWindow(deps: EmailProducerDeps, w: Window): Promise<"created" | "exists"> {
  const [latest] = await deps.reader.listRows(
    EMAIL_OUTBOX_TABLE,
    { kind: w.kind, subject_id: w.subjectId, recipient_id: w.recipientId },
    1,
    { orderDesc: "seq" },
  );
  if (latest && latest.status === "pending") return "exists";
  const cutoff = latest && typeof latest.cutoff === "string" ? new Date(latest.cutoff) : null;
  return enqueue(deps.write, {
    kind: w.kind,
    recipientId: w.recipientId,
    subjectId: w.subjectId,
    seq: latest ? num(latest.seq) + 1 : 1,
    dueAt: w.dueAt,
    since: cutoff && !Number.isNaN(cutoff.getTime()) ? cutoff : w.openedBefore,
  });
}

function summarise(kind: OutboxKind, outcomes: Array<"created" | "exists">): ProduceResult {
  return {
    action: "enqueued",
    kind,
    recipients: outcomes.length,
    created: outcomes.filter((o) => o === "created").length,
    existing: outcomes.filter((o) => o === "exists").length,
  };
}

export async function produceEmails(deps: EmailProducerDeps, event: string, row: Row): Promise<ProduceResult> {
  const classified = classifyEmailEvent(event, row);
  if (classified.kind === "skip") return { action: "skip", reason: classified.reason };
  switch (classified.kind) {
    case "workout":
      return produceWorkout(deps, classified);
    case "clip":
      return produceClips(deps, classified);
    case "thread":
      return produceThread(deps, classified);
  }
}

/** Email 3. Once per session per coach, ever: a later update to the same session is a 409. */
async function produceWorkout(deps: EmailProducerDeps, e: Extract<EmailEvent, { kind: "workout" }>): Promise<ProduceResult> {
  const age = deps.now().getTime() - Date.parse(e.finishedAt);
  if (age > SESSION_FRESH_MS) return { action: "skip", reason: "session finished long ago, an edit is not a finish" };
  if (age < -SKEW_MS) return { action: "skip", reason: "session finish time is in the future" };

  const coaches = await activeCoaches(deps.reader, e.athleteId);
  if (coaches.length === 0) return { action: "skip", reason: "no active coach to tell" };

  // No consent check at enqueue: email 3 degrades rather than drops (B2), and
  // the flusher decides whether the clip line stays when it renders.
  const dueAt = at(deps.now().getTime() + WORKOUT_SETTLE_MS);
  const outcomes: Array<"created" | "exists"> = [];
  for (const coachId of coaches) {
    outcomes.push(await enqueue(deps.write, { kind: "workout_completed", recipientId: coachId, subjectId: e.sessionId, seq: 1, dueAt }));
  }
  return summarise("workout_completed", outcomes);
}

/** Email 5. One batch per workout per coach, only while consent is held or the gate is off. */
async function produceClips(deps: EmailProducerDeps, e: Extract<EmailEvent, { kind: "clip" }>): Promise<ProduceResult> {
  const coaches = await activeCoaches(deps.reader, e.athleteId);
  if (coaches.length === 0) return { action: "skip", reason: "no active coach to tell" };

  if (await consentStops(deps, b2Rule("clips_ready"), e.athleteId)) {
    return { action: "skip", reason: "athlete does not hold the health consent" };
  }

  // An update carries the row as it is now and nothing about how it was: only
  // a clip file made in the last few minutes is an upload.
  let clipAt: string | null = null;
  if (e.needsFreshFile) {
    clipAt = await deps.reader.fileCreatedAt("set_videos", e.videoFileId);
    if (!isFreshClip(clipAt, deps.now())) return { action: "skip", reason: "set updated, clip is not new" };
  }

  const dueAt = at(deps.now().getTime() + CLIPS_QUIET_MS);
  const openedBefore = windowOpensBefore(clipAt ?? e.changedAt, deps.now());
  const outcomes: Array<"created" | "exists"> = [];
  for (const coachId of coaches) {
    outcomes.push(await openWindow(deps, { kind: "clips_ready", subjectId: e.sessionId, recipientId: coachId, dueAt, openedBefore }));
  }
  return summarise("clips_ready", outcomes);
}

/** Emails 6, 7a and 7b. One batch per set thread per recipient. */
async function produceThread(deps: EmailProducerDeps, e: Extract<EmailEvent, { kind: "thread" }>): Promise<ProduceResult> {
  // The comment's own athlete_id is the author's claim. The set says whose it
  // really is, and validate-row does not compare the two: a comment that names
  // one athlete on another's set must not email either of them.
  const set = await deps.reader.getRow("sets", e.setId);
  if (!set) return { action: "skip", reason: "comment is on a set that is not there" };
  if (set.athlete_id !== e.athleteId) return { action: "skip", reason: "comment names an athlete who does not own the set" };

  let recipients: string[];
  let rule: B2Rule;
  if (e.authorId === e.athleteId) {
    // 7a. The athlete's own words and the fact of a reply are gated. A
    // self-coached athlete is linked to their own account and is dropped by
    // recipientsFor, so they never email themselves.
    rule = b2Rule("thread", "athlete-reply");
    recipients = await activeCoaches(deps.reader, e.athleteId);
    if (recipients.length === 0) return { action: "skip", reason: "no active coach to tell" };
  } else {
    // 6 and 7b. The athlete hears from a coach, and only a coach who is
    // linked NOW: a revoked coach's late comment sends nothing. The link row
    // must say what was asked for, as `recipientsFor` insists. A coach's reply
    // (7b) is gated like 7a; an opening comment (6) degrades, so it is enqueued
    // whatever the consent state and the flusher drops the text if need be.
    rule = b2Rule("thread", e.isReply ? "coach-reply" : "comment");
    const links = await deps.reader.listRows(
      "coach_athlete_links",
      { athlete_id: e.athleteId, coach_id: e.authorId, status: "active" },
      LINKS_PAGE,
    );
    const linked = links.some((l) => l.status === "active" && l.athlete_id === e.athleteId && l.coach_id === e.authorId);
    if (!linked) return { action: "skip", reason: "author has no active link to the athlete" };
    recipients = [e.athleteId];
  }
  // Nobody is emailed about their own words, whatever the link table says.
  recipients = recipients.filter((id) => id !== e.authorId);
  if (recipients.length === 0) return { action: "skip", reason: "comment would email its own author" };

  if (await consentStops(deps, rule, e.athleteId)) return { action: "skip", reason: "athlete does not hold the health consent" };

  const dueAt = at(deps.now().getTime() + THREAD_WINDOW_MS);
  const openedBefore = windowOpensBefore(e.createdAt, deps.now());
  const outcomes: Array<"created" | "exists"> = [];
  for (const recipientId of recipients) {
    outcomes.push(await openWindow(deps, { kind: "thread", subjectId: e.setId, recipientId, dueAt, openedBefore }));
  }
  return summarise("thread", outcomes);
}

/**
 * The flusher reads a window as `(since, cutoff]`, exclusive below, so the
 * opener must sit strictly after `since`. One millisecond before the item
 * (falling back to now when the item has no usable time) keeps the opening
 * comment or clip inside its own window.
 */
function windowOpensBefore(itemAt: string, now: Date): Date {
  const t = Date.parse(itemAt);
  return at((Number.isNaN(t) ? now.getTime() : t) - 1);
}
