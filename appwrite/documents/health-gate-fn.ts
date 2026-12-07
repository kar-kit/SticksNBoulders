import { stateFromRows } from "@/lib/legal/consent";
import { healthAllowed } from "@/lib/legal/health-gate";
import { gatedUploadOwner, healthFileVerdictFor, healthVerdictFor, isGatedWrite } from "./health-verdict";
import { clipFilesOf, withholdOne, type HealthRowPort, type SyncCounters } from "./health-sync";
import type { Row } from "./provenance";
import { deleteHealthHold, removeUnconsentedBodyweight, withholdBodyweightEntry } from "./health-write";

/**
 * The health gate as the validate-row Function runs it (docs/health-consent-gate.md).
 *
 * `HEALTH_CONSENT_GATE=on` is the Function's own switch, separate from the
 * app's NEXT_PUBLIC_CONSENT_FLOW because a Function cannot read a Next build
 * variable. Both must be on for the gate to be whole: the app's route moves
 * data on a consent change, this catches a write that went round the browser.
 * Off, which is the deployed default, `gateOn` is false and nothing here runs.
 */

export const gateOn = (env: Record<string, string | undefined>): boolean => env.HEALTH_CONSENT_GATE === "on";

export interface HealthFnPort extends HealthRowPort {
  /** The holds that name this row, whatever their ids. */
  listHolds(sourceId: string): Promise<Row[]>;
  /** The athlete's consent rows. Throws when they cannot be read. */
  listConsents(athleteId: string): Promise<Row[]>;
  deleteFile(bucketId: string, fileId: string): Promise<void>;
}

/** True, false, or null when consent could not be read (never a reason to act). */
export async function consentHeld(port: HealthFnPort, athleteId: string): Promise<boolean | null> {
  try {
    return healthAllowed(stateFromRows((await port.listConsents(athleteId)).filter((r) => r.user_id === athleteId)));
  } catch {
    return null;
  }
}

export type EnforceResult = { action: string; reason: string; done?: boolean };

const counters = (): SyncCounters => ({ bodyweight: 0, holds: 0, files: 0, orphans: 0, kept: 0, failures: 0 });

/** A row event in a table a session writes. `op` is the event's last segment. */
export async function enforceRow(port: HealthFnPort, tableId: string, row: Row, op: string): Promise<EnforceResult> {
  if (op !== "create" && op !== "update") return { action: "allow", reason: `${op || "?"} is not a write` };
  // Judged once without a read, so an ordinary set costs nothing.
  if (!isGatedWrite(tableId, row)) return { action: "allow", reason: `${tableId} write carries no health data` };

  const athleteId = typeof row.athlete_id === "string" ? row.athlete_id : "";
  if (!athleteId) return { action: "allow", reason: "the row names no athlete to check" };
  const held = await consentHeld(port, athleteId);
  if (held === null) return { action: "allow", reason: "consent could not be read" };

  const verdict = healthVerdictFor(tableId, row, op, held);
  const rowId = String(row.$id ?? "");
  try {
    if (verdict.action === "remove-row") {
      await removeUnconsentedBodyweight(port.deps, rowId);
    } else if (verdict.action === "withhold-row") {
      await withholdBodyweightEntry(port.deps, { athleteId, rowId });
    } else if (verdict.action === "hold-fields") {
      const outcome = await withholdOne(port, athleteId, verdict.table, row, counters());
      if (outcome === "left") return { action: verdict.action, reason: verdict.reason, done: false };
    } else {
      return { action: verdict.action, reason: verdict.reason };
    }
    return { action: verdict.action, reason: verdict.reason, done: true };
  } catch (error) {
    return { action: verdict.action, reason: `${verdict.reason}; failed: ${error instanceof Error ? error.message : String(error)}`, done: false };
  }
}

/**
 * A set or a session was deleted. If its note or clip was held, the hold goes
 * with it, and so do the held files: the athlete removed the row, and what
 * they would have removed with it (the clip) is only findable through the
 * hold, because the row no longer names it. Without this a deleted set's note
 * stays in `health_holds` and its clip stays in storage, stamped to the
 * athlete, for ever.
 */
export async function cascadeHeldDelete(port: HealthFnPort, tableId: string, rowId: string): Promise<EnforceResult> {
  if ((tableId !== "sets" && tableId !== "sessions") || !rowId) return { action: "allow", reason: `${tableId} has no holds` };
  try {
    const holds = (await port.listHolds(rowId)).filter((h) => h.source_table === tableId && h.source_id === rowId);
    let files = 0;
    for (const hold of holds) {
      const clipId = typeof hold.video_file_id === "string" ? hold.video_file_id : "";
      if (clipId) {
        for (const file of clipFilesOf(clipId)) {
          await port.deleteFile(file.bucketId, file.fileId);
          files += 1;
        }
      }
      await deleteHealthHold(port.deps, String(hold.$id));
    }
    return { action: "cascade-holds", reason: `${holds.length} hold(s) and ${files} file(s) removed with the ${tableId} row`, done: true };
  } catch (error) {
    return { action: "cascade-holds", reason: `failed: ${error instanceof Error ? error.message : String(error)}`, done: false };
  }
}

/** A file-created event. Clips and posters only; the athlete comes from the file's own stamp. */
export async function enforceFile(port: HealthFnPort, bucketId: string, file: Row): Promise<EnforceResult> {
  const athleteId = gatedUploadOwner(bucketId, file);
  if (!athleteId) return { action: "allow", reason: `${bucketId} upload is not one the gate looks at` };
  const verdict = healthFileVerdictFor(await consentHeld(port, athleteId));
  if (verdict.action !== "remove-file") return { action: verdict.action, reason: verdict.reason };
  try {
    await port.deleteFile(bucketId, String(file.$id ?? ""));
    return { action: verdict.action, reason: verdict.reason, done: true };
  } catch (error) {
    return { action: verdict.action, reason: `${verdict.reason}; failed: ${error instanceof Error ? error.message : String(error)}`, done: false };
  }
}

/** The port over restTables, for the Function. */
export function restPort(
  tables: {
    writer: HealthRowPort["deps"]["writer"];
    listRows(t: string, w: Record<string, string>, n: number, order?: { orderDesc?: string }): Promise<Row[]>;
    getRow(t: string, id: string): Promise<Row | null>;
    setFilePermissions: HealthRowPort["setFilePermissions"];
    deleteFile(b: string, f: string): Promise<void>;
  },
  databaseId: string,
): HealthFnPort {
  return {
    deps: { writer: tables.writer, databaseId, newId: () => "", now: () => new Date() },
    getRow: (t, id) => tables.getRow(t, id),
    setFilePermissions: (b, f, p) => tables.setFilePermissions(b, f, p),
    // Newest first, so the latest word is in the page however many rows there
    // are (docs/health-consent-gate.md).
    listConsents: (athleteId) => tables.listRows("consents", { user_id: athleteId }, 200, { orderDesc: "accepted_at" }),
    listHolds: (sourceId) => tables.listRows("health_holds", { source_id: sourceId }, 25),
    deleteFile: (b, f) => tables.deleteFile(b, f),
  };
}
