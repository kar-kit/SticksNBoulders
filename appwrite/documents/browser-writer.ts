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
      Promise.all([import("./health-writer"), import("@/lib/legal/health-gate-client")]).then(([{ gateRowWriter }, client]) =>
        gateRowWriter(plain, { allowed: () => client.healthHeldFor(userId) }),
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
