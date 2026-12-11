/**
 * What a producer needs from the email outbox, and nothing more.
 *
 * A producer (signup, program write, the weekly generator) never sends. It
 * writes one small row per planned email: ids and timings, no address, no name,
 * no content (design D0). The flusher resolves the rest at send time.
 *
 * Kept as a port so a producer is tested against an in-memory outbox, and so
 * the Appwrite-backed implementation (appwrite-outbox.ts) is the only place
 * that knows the table's column names.
 */

export type OutboxKind =
  | "access_redeemed"
  | "welcome"
  | "program_updated"
  | "workout_completed"
  | "weekly_summary"
  | "clips_ready"
  | "thread";

/** One planned email, as a producer states it. */
export interface OutboxRowInput {
  kind: OutboxKind;
  /** A user id, never an address. */
  recipientId: string;
  /** What the email is about, by kind: a code hash, a program id, a London Monday. At most 36 characters. */
  subjectId: string;
  /** A second id the wording needs (the athlete who joined, the week published). */
  refId?: string | null;
  /** Batch number within (kind, subject, recipient). */
  seq: number;
  /** Not before. */
  dueAt: Date;
}

export type OutboxStatus = "pending" | "sending" | "sent" | "skipped" | "failed";

export interface OutboxRowStored extends OutboxRowInput {
  id: string;
  status: OutboxStatus;
}

export interface EmailOutbox {
  /**
   * Writes the row under its deterministic id. "exists" is the row already
   * being there (a 409), which is success for a producer: a double event or a
   * retry must not make a second email.
   */
  create(row: OutboxRowInput): Promise<"created" | "exists">;
  /** The highest-`seq` row for the key, or null. */
  newest(kind: OutboxKind, subjectId: string, recipientId: string): Promise<OutboxRowStored | null>;
  /** Moves a still-pending row's window, and optionally its `ref_id`. */
  reschedule(id: string, patch: { dueAt: Date; refId?: string | null }): Promise<void>;
}

export type Log = (message: string, error?: unknown) => void;
