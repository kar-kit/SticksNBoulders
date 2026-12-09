import { healthStatus, stateFromRows } from "@/lib/legal/consent";
import { isHealthFieldTable, type HealthFieldTable } from "@/lib/legal/health-gate";
import { CURRENT_VERSIONS } from "@/lib/legal/versions";
import { gatedUploadOwner, healthFileVerdictFor, healthVerdictFor, isGatedWrite } from "./health-verdict";
import { heldFileRefs, newCounters, ownedFile, withholdOne, type HealthRowPort } from "./health-sync";
import { withheldVideoPermissions } from "./policy";
import { isAuthentic, type Row } from "./provenance";
import { deleteHealthHold, removeUnconsentedRow, withholdAthleteComment, withholdBodyweightEntry } from "./health-write";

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
  /**
   * The holds that name this row, whatever their ids. Both columns, in the
   * order of the composite index `idx_source` (source_table, source_id): a
   * query on source_id alone cannot use it.
   */
  listHolds(tableId: string, sourceId: string): Promise<Row[]>;
  /** The athlete's consent rows. Throws when they cannot be read. */
  listConsents(athleteId: string): Promise<Row[]>;
  deleteFile(bucketId: string, fileId: string): Promise<void>;
  /**
   * The health wording the Function judges consent against. The deploying
   * shell sets it (`HEALTH_CONSENT_VERSION`); absent, the bundle's own
   * `CURRENT_VERSIONS.health` is used, which is only right until the app's
   * wording changes (docs/health-consent-gate.md, "Deploy order").
   */
  healthVersion?: string;
}

export interface Standing {
  /**
   * True when the athlete holds the consent, false when they do not (never
   * agreed, or withdrew), null when the Function must not act: the rows could
   * not be read, or the athlete has a grant to a wording this bundle does not
   * know. The second is the version skew case: the bundle bakes in the wording
   * at deploy time, so after a bump and before a redeploy it cannot tell a
   * valid new grant from an outdated one, and it never deletes or withholds
   * on that. The app's sync, which always has the current wording, decides.
   */
  held: boolean | null;
  /**
   * Whether a row or file created at `createdAt` was created while a grant was
   * in force (the latest health row at that instant was a grant, to any
   * wording). A creation time that is unknown or unreadable counts as lawful:
   * unknown age is never grounds to delete.
   *
   * Kept for the callers that ask "was it lawful"; deletion is decided by
   * `removable`, which is narrower: lawful is not the opposite of removable,
   * because an account with no consent row at all is neither.
   */
  lawfulAtCreation: boolean;
  /**
   * Whether the Function may DELETE a row or file created at `createdAt`:
   * only when the athlete's own withdrawal was in force at that instant (the
   * latest health row then was a `granted: false`). An account that had never
   * answered at that instant is not removable, because that is exactly what a
   * live account looks like while the app's flag is still off and the gate is
   * already on (docs/health-consent-gate.md, "Turning it on"): their weigh-ins
   * and clips are ordinary, and are withheld from the circle, never deleted.
   * Unknown creation time is not removable either.
   */
  removable: boolean;
  /** `held` is null because of the wording, not because the rows could not be read. */
  unknownWording?: boolean;
}

/**
 * `accepted_at` is stamped by the app's host and a judged row's `$createdAt` by
 * Appwrite, two clocks (round-2 L6). A weigh-in made a moment before a
 * withdrawal, or after a grant, can carry a `$createdAt` on the wrong side of
 * the consent row by the difference between them. So a row or file is
 * removable only if the athlete's withdrawal was in force at its creation time
 * moved either way by this margin: a creation inside it is withheld, never
 * deleted. The margin leans toward the athlete by construction (the cost of
 * being wrong is a withheld item, not a deleted one).
 *
 * Round-4 N5: the instant a consent row counts from is its own `$createdAt`,
 * Appwrite's clock like the row being judged, not the app-stamped
 * `accepted_at`, so forge's and the app host's clocks no longer have to agree
 * to within the margin (an app host 10 minutes slow used to delete a lawful
 * row made 5 minutes before the real withdrawal). `accepted_at` still orders
 * the consent rows (the latest word per kind, as everywhere else), and stands
 * in only for a row that carries no `$createdAt`. The margin is what is left
 * for Appwrite's own two writes (the consent row, the judged row) landing in
 * a different order from their timestamps; 5 minutes is far past that.
 */
export const CLOCK_SKEW_MS = 5 * 60_000;

/** When a consent row counts from: Appwrite's own stamp, else the app's (a row with no `$createdAt`). */
const countedFrom = (row: Row): number => {
  const created = typeof row.$createdAt === "string" ? Date.parse(row.$createdAt) : Number.NaN;
  if (!Number.isNaN(created)) return created;
  return typeof row.accepted_at === "string" ? Date.parse(row.accepted_at) : Number.NaN;
};

export async function consentStanding(port: HealthFnPort, athleteId: string, createdAt: unknown): Promise<Standing> {
  let rows: Row[];
  try {
    rows = (await port.listConsents(athleteId)).filter((r) => r.user_id === athleteId);
  } catch {
    return { held: null, lawfulAtCreation: true, removable: false };
  }
  const versions = { ...CURRENT_VERSIONS, health: port.healthVersion || CURRENT_VERSIONS.health };
  const status = healthStatus(stateFromRows(rows), versions);
  const held = status === "granted" ? true : status === "outdated" ? null : false;
  const at = typeof createdAt === "string" ? Date.parse(createdAt) : Number.NaN;
  const unknown = status === "outdated" ? { unknownWording: true } : {};
  if (Number.isNaN(at)) return { held, lawfulAtCreation: true, removable: false, ...unknown };
  const inForceAt = (instant: number) => stateFromRows(rows.filter((r) => countedFrom(r) <= instant));
  const withdrawnAt = (instant: number): boolean => {
    const then = inForceAt(instant);
    return then.health !== null && then.health.granted === false;
  };
  const atCreation = inForceAt(at);
  return {
    held,
    lawfulAtCreation: atCreation.health?.granted === true,
    // A withdrawal, and only a withdrawal, in force at the instant and a skew
    // either side of it.
    removable: withdrawnAt(at - CLOCK_SKEW_MS) && withdrawnAt(at) && withdrawnAt(at + CLOCK_SKEW_MS),
    ...unknown,
  };
}

/** True, false, or null when consent could not be read or is for a wording the bundle does not know (never a reason to act). */
export async function consentHeld(port: HealthFnPort, athleteId: string): Promise<boolean | null> {
  return (await consentStanding(port, athleteId, null)).held;
}

export type EnforceResult = { action: string; reason: string; done?: boolean };

/** A row event in a table a session writes. `op` is the event's last segment. */
export async function enforceRow(port: HealthFnPort, tableId: string, row: Row, op: string): Promise<EnforceResult> {
  if (op !== "create" && op !== "update") return { action: "allow", reason: `${op || "?"} is not a write` };
  // Judged once without a read, so an ordinary set costs nothing.
  if (!isGatedWrite(tableId, row)) return { action: "allow", reason: `${tableId} write carries no health data` };

  const athleteId = typeof row.athlete_id === "string" ? row.athlete_id : "";
  if (!athleteId) return { action: "allow", reason: "the row names no athlete to check" };
  const standing = await consentStanding(port, athleteId, row.$createdAt);
  if (standing.held === null) {
    return { action: "allow", reason: standing.unknownWording ? "consent is for a wording this deploy does not know; the app's sync decides" : "consent could not be read" };
  }

  const verdict = healthVerdictFor(tableId, row, op, standing.held, standing.removable);
  const rowId = String(row.$id ?? "");
  try {
    if (verdict.action === "remove-row") {
      await removeUnconsentedRow(port.deps, tableId === "set_comments" ? "set_comments" : "bodyweight_entries", rowId);
    } else if (verdict.action === "withhold-row") {
      if (tableId === "set_comments") await withholdAthleteComment(port.deps, { athleteId, rowId });
      else await withholdBodyweightEntry(port.deps, { athleteId, rowId });
    } else if (verdict.action === "hold-fields") {
      const outcome = await withholdOne(port, athleteId, verdict.table, row, newCounters());
      if (outcome === "left") return { action: verdict.action, reason: verdict.reason, done: false };
      if (outcome === "foreign") return { action: "allow", reason: `${tableId} row does not prove it is the athlete's, so it is not held` };
    } else {
      return { action: verdict.action, reason: verdict.reason };
    }
    return { action: verdict.action, reason: verdict.reason, done: true };
  } catch (error) {
    return { action: verdict.action, reason: `${verdict.reason}; failed: ${error instanceof Error ? error.message : String(error)}`, done: false };
  }
}

/**
 * A set, a session or a sick day was deleted. If its note or clip was held,
 * the hold goes with it, and so do the held files: the athlete removed the
 * row, and what they would have removed with it (the clip) is only findable
 * through the hold, because the row no longer names it. Without this a deleted
 * set's note stays in `health_holds` and its clip stays in storage, stamped to
 * the athlete, for ever.
 *
 * Acts with the API key, so it is told whose row it was (`athleteId`, from the
 * event's row, which the caller has already shown to be authentic) and touches
 * only that athlete's holds, and only files stamped as that athlete's. A hold
 * names its files in columns that began as the athlete's own writes; the name
 * alone is never enough to delete.
 */
export async function cascadeHeldDelete(port: HealthFnPort, tableId: string, rowId: string, athleteId: string): Promise<EnforceResult> {
  if (!isHealthFieldTable(tableId) || !rowId) return { action: "allow", reason: `${tableId} has no holds` };
  if (!athleteId) return { action: "allow", reason: "the row names no athlete to check" };
  try {
    const holds = (await port.listHolds(tableId, rowId)).filter(
      (h) => h.source_table === tableId && h.source_id === rowId && h.athlete_id === athleteId,
    );
    let files = 0;
    for (const hold of holds) {
      for (const file of heldFileRefs(hold)) {
        if ((await ownedFile(port, athleteId, file.bucketId, file.fileId)) !== "mine") continue;
        await port.deleteFile(file.bucketId, file.fileId);
        files += 1;
      }
      await deleteHealthHold(port.deps, String(hold.$id));
    }
    return { action: "cascade-holds", reason: `${holds.length} hold(s) and ${files} file(s) removed with the ${tableId} row`, done: true };
  } catch (error) {
    return { action: "cascade-holds", reason: `failed: ${error instanceof Error ? error.message : String(error)}`, done: false };
  }
}

/** Whether a delete event's row proves its athlete wrote it. A forged row's deletion is not an athlete deleting their data. */
export function deletedRowIsAuthentic(tableId: string, row: Row): boolean {
  return isHealthFieldTable(tableId) && isAuthentic(tableId as HealthFieldTable, row);
}

/** A file-created event. Clips and posters only; the athlete comes from the file's own stamp. */
export async function enforceFile(port: HealthFnPort, bucketId: string, file: Row): Promise<EnforceResult> {
  const athleteId = gatedUploadOwner(bucketId, file);
  if (!athleteId) return { action: "allow", reason: `${bucketId} upload is not one the gate looks at` };
  const standing = await consentStanding(port, athleteId, file.$createdAt);
  const verdict = healthFileVerdictFor(standing.held, standing.removable);
  if (verdict.action === "allow") return { action: verdict.action, reason: verdict.reason };
  try {
    if (verdict.action === "withhold-file") {
      await port.setFilePermissions(bucketId, String(file.$id ?? ""), withheldVideoPermissions({ athleteId }));
    } else {
      await port.deleteFile(bucketId, String(file.$id ?? ""));
    }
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
    getFilePermissions: HealthRowPort["getFilePermissions"];
    deleteFile(b: string, f: string): Promise<void>;
  },
  databaseId: string,
  healthVersion?: string,
): HealthFnPort {
  return {
    deps: { writer: tables.writer, databaseId, newId: () => "", now: () => new Date() },
    getRow: (t, id) => tables.getRow(t, id),
    setFilePermissions: (b, f, p) => tables.setFilePermissions(b, f, p),
    getFilePermissions: (b, f) => tables.getFilePermissions(b, f),
    healthVersion,
    // Newest first, so the latest word is in the page however many rows there
    // are (docs/health-consent-gate.md).
    listConsents: (athleteId) => tables.listRows("consents", { user_id: athleteId }, 200, { orderDesc: "accepted_at" }),
    listHolds: (tableId, sourceId) => tables.listRows("health_holds", { source_table: tableId, source_id: sourceId }, 25),
    deleteFile: (b, f) => tables.deleteFile(b, f),
  };
}
