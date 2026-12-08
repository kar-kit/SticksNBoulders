"use client";

/**
 * Notes that could not be written because the athlete does not hold the
 * health consent, kept on this device until they do (docs/health-consent-gate.md).
 *
 * Why. A note typed offline, or while the consent was still held on another
 * device, reaches the write after the consent is gone. Dropping it would be
 * deleting something the athlete wrote, and the rule is that withdrawing
 * deletes nothing. Writing it to Appwrite anyway would store health data
 * without consent. So it waits here, in this browser only, and goes through
 * the ordinary write the moment the consent is back (`replayParkedHealth` in
 * appwrite/documents/browser-writer.ts).
 *
 * One entry per row: a later note replaces an earlier one, because the athlete
 * wrote the later one knowing the first. Per user, so a shared phone never
 * writes one person's note under another's session.
 */

export interface ParkedNote {
  tableId: "sets" | "sessions" | "sick_days";
  rowId: string;
  notes: string;
  /** Epoch ms, for the log and for ordering. */
  at: number;
}

const key = (userId: string) => `snb-health-parked:${userId}`;

function read(userId: string): ParkedNote[] {
  try {
    const raw = window.localStorage.getItem(key(userId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter(
          (p): p is ParkedNote =>
            Boolean(p) &&
            (p.tableId === "sets" || p.tableId === "sessions" || p.tableId === "sick_days") &&
            typeof p.rowId === "string" &&
            typeof p.notes === "string" &&
            typeof p.at === "number",
        )
      : [];
  } catch {
    return [];
  }
}

function write(userId: string, notes: ParkedNote[]): void {
  try {
    if (notes.length === 0) window.localStorage.removeItem(key(userId));
    else window.localStorage.setItem(key(userId), JSON.stringify(notes));
  } catch {
    // Storage full or blocked: nothing more can be done from here.
  }
}

export function parkNote(userId: string, note: { tableId: string; rowId: string; notes: string }): void {
  if (note.tableId !== "sets" && note.tableId !== "sessions" && note.tableId !== "sick_days") return;
  const others = read(userId).filter((p) => !(p.tableId === note.tableId && p.rowId === note.rowId));
  write(userId, [...others, { tableId: note.tableId, rowId: note.rowId, notes: note.notes, at: Date.now() }]);
}

export const parkedFor = (userId: string): ParkedNote[] => read(userId);

/** Drops every parked note for this user: the athlete deleted what was held (`deleteHeldHealth`). */
export function clearParked(userId: string): void {
  write(userId, []);
}

export function unpark(userId: string, tableId: string, rowId: string): void {
  write(userId, read(userId).filter((p) => !(p.tableId === tableId && p.rowId === rowId)));
}
