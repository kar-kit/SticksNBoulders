import { hashLabel } from "./appwrite-outbox";
import type { EmailOutbox, Log, OutboxRowInput } from "./ports";

/**
 * Emails 1a and 1b, from the signup route (design A1 rows 1a and 1b, D5).
 *
 *   1b  welcome            to the new athlete, every time an account is created
 *   1a  access_redeemed    to the coach the code was issued under, only when the
 *                          athlete is linked so that the coach can see them
 *
 * 1a is skipped when the code names no coach, when the link failed, and when
 * the link ended `linked-not-visible` (the coach cannot see the athlete yet, and
 * the template has no variant for it). Only the raw link status can tell the
 * last case apart, which is why the event carries it and not the route's
 * `linked` boolean.
 *
 * The rows hold ids and timings. The code is stored only as a hash, so a DSAR
 * export of the outbox never reveals a spendable code.
 */

export interface SignupCreatedEvent {
  /** The new account. */
  userId: string;
  /** The coach the code was issued under, or null for a code that names none. */
  coachId: string | null;
  /** The normalised code, hashed here and never stored. */
  code: string;
  /** How the link ended, as `redeemInviteCode` reports it. Null when no link was tried or it threw. */
  linkStatus: string | null;
  now: Date;
}

export function signupEmailRows(event: SignupCreatedEvent): OutboxRowInput[] {
  const subjectId = hashLabel("access", event.code);
  const seesAthlete = event.linkStatus === "linked" || event.linkStatus === "already-linked";
  const rows: OutboxRowInput[] = [
    {
      kind: "welcome",
      recipientId: event.userId,
      subjectId,
      // The coach the welcome names, only when they can see the athlete.
      refId: seesAthlete && event.coachId !== null ? event.coachId : null,
      seq: 1,
      dueAt: event.now,
    },
  ];
  if (event.coachId !== null && event.coachId !== event.userId && event.linkStatus === "linked") {
    rows.push({
      kind: "access_redeemed",
      recipientId: event.coachId,
      subjectId,
      // Who joined. The flusher reads the name from the profile at send time.
      refId: event.userId,
      seq: 1,
      dueAt: event.now,
    });
  }
  return rows;
}

/**
 * Writes the rows. Never throws: a signup that has made an account must not
 * fail, or be retried into "email taken", because a notification could not be
 * queued. Each row is tried on its own, so one failure does not cost the other.
 */
export async function enqueueSignupEmails(outbox: EmailOutbox, event: SignupCreatedEvent, log: Log): Promise<void> {
  let rows: OutboxRowInput[];
  try {
    rows = signupEmailRows(event);
  } catch (error) {
    log("[signup] could not plan the signup emails", error);
    return;
  }
  for (const row of rows) {
    try {
      await outbox.create(row);
    } catch (error) {
      log(`[signup] could not queue the ${row.kind} email for ${row.recipientId}`, error);
    }
  }
}
