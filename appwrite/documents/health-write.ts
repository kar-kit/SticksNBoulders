import { createHash } from "node:crypto";
import { HOLD_COLUMNS, sourceColumnOf, type HealthFieldTable, type HoldColumn } from "@/lib/legal/health-gate";
import { bodyweightPermissions, commentPermissions, healthHoldPermissions, withheldBodyweightPermissions, withheldCommentPermissions } from "./policy";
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
  sourceTable: HealthFieldTable;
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

/** The source row's own column for a hold column, which differs only for a sick day's note. */
function sourceData(tableId: HealthFieldTable, columns: readonly HoldColumn[], valueOf: (column: HoldColumn) => unknown): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const column of columns) {
    const source = sourceColumnOf(tableId, column);
    if (source) data[source] = valueOf(column);
  }
  return data;
}

/**
 * Clears health columns on a shared row. Permissions are left as they are
 * (the row stays readable by the circle: its load and reps are not health
 * data, and a sick day's dates are the call-in). Null rather than undefined,
 * so the old value does not survive. `columns` are hold columns; each goes to
 * the row's own column for it.
 */
export async function clearHealthColumns(
  deps: WriteDeps,
  input: { tableId: HealthFieldTable; rowId: string; columns: readonly HoldColumn[] },
) {
  if (input.columns.length === 0) throw new Error("clearHealthColumns: no columns");
  const data = sourceData(input.tableId, input.columns, () => null);
  if (Object.keys(data).length === 0) throw new Error("clearHealthColumns: no column of the row for these");
  return deps.writer.updateRow({ databaseId: deps.databaseId, tableId: input.tableId, rowId: input.rowId, data });
}

/** Puts held values back on their row. Only the columns given are written. */
export async function restoreHealthColumns(
  deps: WriteDeps,
  input: { tableId: HealthFieldTable; rowId: string; values: Partial<Record<HoldColumn, string>> },
) {
  const present = (Object.keys(input.values) as HoldColumn[]).filter((column) => typeof input.values[column] === "string" && input.values[column] !== "");
  const data = sourceData(input.tableId, present, (column) => input.values[column]);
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

/** Takes the circle's read off an athlete's own reply on a clip thread. The words are untouched. */
export async function withholdAthleteComment(deps: WriteDeps, input: { athleteId: string; rowId: string }) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "set_comments",
    rowId: input.rowId,
    permissions: withheldCommentPermissions({ athleteId: input.athleteId, authorId: input.athleteId }),
  });
}

/** Gives the circle its read back, as `commentPermissions` stamps it. */
export async function revealAthleteComment(deps: WriteDeps, input: { athleteId: string; rowId: string }) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "set_comments",
    rowId: input.rowId,
    permissions: commentPermissions({ athleteId: input.athleteId, authorId: input.athleteId }),
  });
}

/** `removeUnconsentedBodyweight` for the other row kind the gate may remove: an athlete's reply created without consent. */
export async function removeUnconsentedRow(deps: WriteDeps, tableId: "bodyweight_entries" | "set_comments", rowId: string) {
  return deps.writer.deleteRow({ databaseId: deps.databaseId, tableId, rowId });
}
