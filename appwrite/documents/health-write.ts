import { createHash } from "node:crypto";
import { HOLD_COLUMNS, type HoldColumn } from "@/lib/legal/health-gate";
import { bodyweightPermissions, healthHoldPermissions, withheldBodyweightPermissions } from "./policy";
import type { WriteDeps } from "./write";

const iso = (date: Date) => date.toISOString();

/* -------------------------------------------------------------------------
 * Health-consent gate, server side (schema v30, docs/health-consent-gate.md)
 *
 * These live in their own file, not write.ts, because write.ts is in the
 * browser bundle and none of this is: keeping them apart keeps the shared
 * client chunk the size it was. They are still write-helper code, in
 * appwrite/documents, behind the same guard and lint rule.
 *
 * Everything below runs with the API key: behind POST /api/consent and
 * /api/consent/sync (the withdrawal and re-grant sync), and inside the
 * validate-row Function (a write that skipped the browser's check). None of
 * it is reachable from a session, and none of it deletes an athlete's data
 * except the one case named on `removeUnconsentedBodyweight`.
 * ---------------------------------------------------------------------- */

/**
 * The first hold for a row has the row's own id. A second hold, for a row
 * whose values changed while an earlier hold was still waiting, has an id
 * derived from the row and the values, so a retry writes the same row rather
 * than another, and two holds never overwrite one another.
 */
export const healthHoldRowId = (sourceId: string, values?: Partial<Record<HoldColumn, string>>): string => {
  if (!sourceId) throw new Error("healthHoldRowId: sourceId is required");
  if (!values) return sourceId;
  const digest = createHash("sha1")
    .update(JSON.stringify([sourceId, HOLD_COLUMNS.map((column) => values[column] ?? null)]))
    .digest("hex")
    .slice(0, 30);
  return `h_${digest}`;
};

export interface HealthHoldInput {
  athleteId: string;
  sourceTable: "sets" | "sessions";
  sourceId: string;
  /** Only the columns that hold a value. At least one. */
  values: Partial<Record<HoldColumn, string>>;
  /** Which hold row. Default: the row's own id (`healthHoldRowId(sourceId)`). */
  holdId?: string;
}

/**
 * Keeps a row's health values where only its athlete can read them. Creates
 * the hold; the caller clears the source row afterwards, so a crash between
 * the two leaves the value in both places rather than in neither. A 409 from
 * the database means the hold is already there, and the caller carries on.
 */
export async function createHealthHold(deps: WriteDeps, input: HealthHoldInput) {
  const data: Record<string, unknown> = {
    athlete_id: input.athleteId,
    source_table: input.sourceTable,
    source_id: input.sourceId,
    held_at: iso(deps.now()),
  };
  let held = 0;
  for (const column of HOLD_COLUMNS) {
    const value = input.values[column];
    if (typeof value === "string" && value !== "") {
      data[column] = value;
      held += 1;
    }
  }
  if (held === 0) throw new Error("createHealthHold: nothing to hold");
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "health_holds",
    rowId: input.holdId ?? healthHoldRowId(input.sourceId),
    data,
    permissions: healthHoldPermissions({ athleteId: input.athleteId }),
  });
}

/** Drops a hold once its values are back on the row, or the row is gone. Takes the hold's own id. */
export async function deleteHealthHold(deps: WriteDeps, holdId: string) {
  if (!holdId) throw new Error("deleteHealthHold: holdId is required");
  return deps.writer.deleteRow({ databaseId: deps.databaseId, tableId: "health_holds", rowId: holdId });
}

/**
 * Clears health columns on a shared row. Permissions are left as they are
 * (the row stays readable by the circle: its load and reps are not health
 * data). Null rather than undefined, so the old value does not survive.
 */
export async function clearHealthColumns(
  deps: WriteDeps,
  input: { tableId: "sets" | "sessions"; rowId: string; columns: readonly HoldColumn[] },
) {
  if (input.columns.length === 0) throw new Error("clearHealthColumns: no columns");
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: input.tableId,
    rowId: input.rowId,
    data: Object.fromEntries(input.columns.map((column) => [column, null])),
  });
}

/** Puts held values back on their row. Only the columns given are written. */
export async function restoreHealthColumns(
  deps: WriteDeps,
  input: { tableId: "sets" | "sessions"; rowId: string; values: Partial<Record<HoldColumn, string>> },
) {
  const data = Object.fromEntries(Object.entries(input.values).filter(([, value]) => typeof value === "string" && value !== ""));
  if (Object.keys(data).length === 0) throw new Error("restoreHealthColumns: nothing to restore");
  return deps.writer.updateRow({ databaseId: deps.databaseId, tableId: input.tableId, rowId: input.rowId, data });
}

/** Takes the circle's read off a weigh-in. The data is untouched. */
export async function withholdBodyweightEntry(deps: WriteDeps, input: { athleteId: string; rowId: string }) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "bodyweight_entries",
    rowId: input.rowId,
    permissions: withheldBodyweightPermissions({ athleteId: input.athleteId }),
  });
}

/** Gives the circle its read back, as `bodyweightPermissions` stamps it. */
export async function revealBodyweightEntry(deps: WriteDeps, input: { athleteId: string; rowId: string }) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "bodyweight_entries",
    rowId: input.rowId,
    permissions: bodyweightPermissions({ athleteId: input.athleteId }),
  });
}

/**
 * Removes a weigh-in CREATED while its athlete did not hold the consent: a
 * write that went round the browser's check. The one place the gate deletes
 * data, and it is data that was never lawfully stored, written after the
 * consent was withdrawn or before it was given. An update to a row that
 * already existed is withheld instead (`withholdBodyweightEntry`), because
 * the event does not say what the row held before and the athlete's earlier
 * weigh-ins are not this function's to destroy.
 */
export async function removeUnconsentedBodyweight(deps: WriteDeps, rowId: string) {
  return deps.writer.deleteRow({ databaseId: deps.databaseId, tableId: "bodyweight_entries", rowId });
}
