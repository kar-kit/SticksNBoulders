"use client";

import { browserAppwrite } from "../browser-client";
import type { RowWriter } from "./row-writer";

/**
 * The browser's row writer.
 *
 * The first write path the athlete app has: everything before this was reads
 * and scripts. It lives here, inside appwrite/documents, because this is the
 * only directory allowed to touch Appwrite's row mutators -- a component that
 * wanted to write would have to come through the helper to reach it, which is
 * exactly the property the permission model rests on.
 *
 * It carries the signed-in athlete's session, so Appwrite applies their
 * permissions to every write. It is not an admin client and must never become
 * one; `browser-client.ts` has no API key and the guard test checks that.
 *
 * Deliberately thin. It moves rows to Appwrite and decides nothing: which
 * permissions to stamp and which fields to denormalise belong to write.ts, one
 * file over, where they are reviewed together.
 */
export function browserRowWriter(): RowWriter {
  const { tables } = browserAppwrite();
  return {
    createRow: (params) => tables.createRow(params),
    updateRow: (params) => tables.updateRow(params),
    deleteRow: (params) => tables.deleteRow(params),
  };
}

/**
 * The database the browser writes to, alongside the writer that writes to it.
 *
 * Pass `userId` from any call that may carry bodyweight, a note or a clip, so
 * that with the consent flow on the writer holds those back while the athlete
 * does not hold the health consent. Without it, or with the flag off, the
 * writer is the plain one above and nothing is held back.
 */
export function browserWriteDeps(newId: () => string, now: () => Date = () => new Date(), userId?: string) {
  const { databaseId } = browserAppwrite();
  const plain = browserRowWriter();
  // The import is inside the condition, written out inline, so with the flag
  // unset the bundler folds it away and builds no chunk for the gate.
  if (process.env.NEXT_PUBLIC_CONSENT_FLOW === "on" && userId) {
    const gated = () =>
      Promise.all([import("./health-writer"), import("@/lib/legal/health-gate-client"), import("@/lib/legal/health-parking")]).then(
        ([{ gateRowWriter }, client, parking]) =>
          gateRowWriter(plain, { allowed: () => client.healthHeldFor(userId) }, (note) => parking.parkNote(userId, note)),
      );
    const writer: RowWriter = {
      createRow: async (params) => (await gated()).createRow(params),
      updateRow: async (params) => (await gated()).updateRow(params),
      deleteRow: (params) => plain.deleteRow(params),
    };
    return { writer, databaseId, newId, now };
  }
  return { writer: plain, databaseId, newId, now };
}

/**
 * Writes the notes that were parked on this device while the athlete did not
 * hold the health consent (lib/legal/health-parking.ts), now that they do.
 * Returns how many went. Safe to call on every load: with the flag unset it is
 * not in the build, with nothing parked it reads nothing, and with the consent
 * not held it writes nothing.
 *
 * Through the gated writer, so a consent that went again in the meantime parks
 * the note again instead of storing it. A row that is gone is dropped; a
 * different note on the row is joined to it when they fit (`planReplay`).
 */
export async function replayParkedHealth(userId: string): Promise<number> {
  if (process.env.NEXT_PUBLIC_CONSENT_FLOW !== "on") return 0;
  const [{ parkedFor, unpark }, { healthHeldFor }, { planReplay }] = await Promise.all([
    import("@/lib/legal/health-parking"),
    import("@/lib/legal/health-gate-client"),
    import("./health-writer"),
  ]);
  const parked = parkedFor(userId);
  if (parked.length === 0 || !(await healthHeldFor(userId))) return 0;
  const { tables, databaseId } = browserAppwrite();
  const { writer } = browserWriteDeps(() => "", undefined, userId);
  let written = 0;
  for (const note of parked) {
    // A sick day's text is its `note` column; a set's and a session's is `notes`.
    const column = note.tableId === "sick_days" ? "note" : "notes";
    let existing: string | null = null;
    try {
      const row = (await tables.getRow({ databaseId, tableId: note.tableId, rowId: note.rowId })) as Record<string, unknown>;
      const value = row[column];
      existing = typeof value === "string" ? value : null;
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 404) {
        unpark(userId, note.tableId, note.rowId);
        continue;
      }
      return written; // offline or refused: the rest wait for the next load
    }
    const plan = planReplay(note.tableId, existing, note.notes);
    if (plan.action === "keep") continue;
    if (plan.action === "write") {
      try {
        await writer.updateRow({ databaseId, tableId: note.tableId, rowId: note.rowId, data: { [column]: plan.notes } });
        written += 1;
      } catch {
        return written;
      }
    }
    unpark(userId, note.tableId, note.rowId);
  }
  return written;
}
