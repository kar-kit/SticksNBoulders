import { HEALTH_FIELD_COLUMNS, heldValuesOf, isHealthRow, type HealthFieldTable, type HoldColumn } from "@/lib/legal/health-gate";
import { circleCanRead, withheldBodyweightPermissions, withheldCommentPermissions } from "./policy";
import type { Row } from "./provenance";

/**
 * What the validate-row Function does about health data written while its
 * athlete does not hold the health consent (docs/health-consent-gate.md).
 * Pure, like provenance.ts, so the Function is transport and this is what is
 * tested.
 *
 * Why a Function and not a permission. Appwrite decides "may this session
 * create a row" from the table's permissions alone, and every athlete may
 * create a set, a session or a weigh-in. Nothing in a permission can say
 * "only while consent is held", and the browser's own check is a convenience
 * a modified client skips. So a write that went round it is caught here, after
 * the event, and made safe: never visible to a coach, and where it is data
 * that was never lawfully stored, not kept as visible data at all.
 *
 * The verdicts are non-destructive wherever the event cannot say what was
 * there before, because it carries the row as it is now and not as it was:
 *
 *   - a weigh-in, or an athlete's own reply on a clip thread, CREATED while
 *     the athlete's own withdrawal was in force is removed (nothing existed
 *     before). Nothing else is ever removed: one created before a withdrawal
 *     was lawful, and one created by an account that never answered is what
 *     every live account looks like while the app's flag is off and this gate
 *     is on (docs/health-consent-gate.md, "Turning it on"). Both are withheld
 *     from the circle instead, however late this runs (`removable`; a
 *     Function that is behind, or a restore that fires create events for old
 *     rows, must never delete data that was never shown to be unlawful);
 *   - the same rows UPDATED without consent are withheld from the circle (the
 *     row may hold an earlier, consented value, which is not ours to destroy);
 *   - a set, a session or a sick day carrying a note (or a set a clip) is
 *     held: the values move to `health_holds`, where only the athlete reads
 *     them, exactly as the withdrawal sync moves them. A legacy value that
 *     predates the gate and a bypassing write look the same on the row, and
 *     neither is lost.
 *
 * What the Function is never asked to judge: a grant to a wording it does not
 * know. Its bundle bakes in the wording versions at deploy time, so after a
 * bump and before a redeploy it cannot tell a valid new grant from an old one,
 * and it does nothing (health-gate-fn.ts `consentStanding`).
 *
 * Fail-open by construction: with no row to judge, or consent that cannot be
 * read, the Function does nothing. A bug here must never be able to destroy
 * data it cannot show was written around the gate.
 */

export type HealthVerdict =
  | { action: "allow"; reason: string }
  | { action: "remove-row"; reason: string }
  | { action: "withhold-row"; reason: string }
  | { action: "hold-fields"; reason: string; table: HealthFieldTable; columns: HoldColumn[] };

const str = (row: Row, key: string): string => (typeof row[key] === "string" ? (row[key] as string) : "");
const permissionsOf = (row: Row): string[] =>
  Array.isArray(row.$permissions) ? row.$permissions.filter((p): p is string => typeof p === "string") : [];

/** Whether this write is one the gate looks at, decided from the row alone, so ordinary writes cost no read. */
export function isGatedWrite(tableId: string, row: Row): boolean {
  if (isHealthRow(tableId, row)) return true;
  if (!(tableId in HEALTH_FIELD_COLUMNS)) return false;
  return Object.keys(heldValuesOf(tableId, row)).length > 0;
}

export function healthVerdictFor(
  tableId: string,
  row: Row,
  op: "create" | "update",
  consentHeld: boolean,
  /**
   * The athlete's own withdrawal was in force when the row was created, so
   * removing it is the right answer. Default: it was not, so the row is
   * withheld and never removed (`removable` in health-gate-fn.ts).
   */
  removable = false,
): HealthVerdict {
  if (!isGatedWrite(tableId, row)) return { action: "allow", reason: `${tableId} write carries no health data` };
  if (consentHeld) return { action: "allow", reason: "the athlete holds the health consent" };
  const athleteId = str(row, "athlete_id");
  if (!athleteId) return { action: "allow", reason: "the row names no athlete to check" };

  if (isHealthRow(tableId, row)) {
    const what = tableId === "bodyweight_entries" ? "a weigh-in" : "an athlete's reply on a clip";
    if (op === "create" && removable) {
      return { action: "remove-row", reason: `${what} created after the athlete withdrew the health consent` };
    }
    // Already out of the circle's sight: nothing to do.
    if (!circleCanRead(athleteId, permissionsOf(row))) {
      return { action: "allow", reason: `${what} is already withheld from the circle` };
    }
    return {
      action: "withhold-row",
      reason:
        op === "create"
          ? `${what} created while no withdrawal was in force, processed while the athlete does not hold the health consent`
          : `${what} changed while the athlete does not hold the health consent`,
    };
  }

  const table = tableId as HealthFieldTable;
  const columns = Object.keys(heldValuesOf(table, row)) as HoldColumn[];
  return {
    action: "hold-fields",
    table,
    columns,
    reason: `${table} row carries ${columns.join(", ")} while the athlete does not hold the health consent`,
  };
}

/** The buckets whose newly created files the gate looks at. Proxies are the worker's, not the athlete's. */
export const GATED_UPLOAD_BUCKETS = ["set_videos", "set_video_posters"] as const;

/**
 * The athlete a clip or poster belongs to, from its own stamp.
 *
 * `delete("user:<id>")` is the athlete's alone: a session may only stamp a
 * role it holds, so whoever created the file holds that role (the same proof
 * provenance.ts reads on a row). A file with no such stamp names nobody and
 * is not judged.
 */
export function athleteOfFile(permissions: readonly string[]): string | null {
  for (const permission of permissions) {
    const match = /^delete\("user:([^"]+)"\)$/.exec(permission);
    if (match) return match[1];
  }
  return null;
}

/** The athlete whose upload this is, when it is one the gate looks at; null for everything else. */
export function gatedUploadOwner(bucketId: string, file: Row): string | null {
  if (!(GATED_UPLOAD_BUCKETS as readonly string[]).includes(bucketId)) return null;
  return athleteOfFile(permissionsOf(file));
}

export type FileVerdict =
  | { action: "allow"; reason: string }
  | { action: "remove-file"; reason: string }
  | { action: "withhold-file"; reason: string };

/**
 * A clip or poster is removed only when it was created while the athlete's own
 * WITHDRAWAL was in force (`removable`): the athlete had said no, so nothing
 * existed before it and what was uploaded was never lawfully stored. Anything
 * else is withheld from the circle, not deleted: a clip created while the
 * consent WAS held (the Function ran late, after a withdrawal), and a clip
 * created by an account with no consent row at all, which is every live
 * account while the app's flag is off and the Function's gate is on. Deleting
 * either would be the Function destroying data on its own lateness or on the
 * order of a deploy. `consentHeld` null is a consent table that could not be
 * read, or a wording the Function does not know, which is never grounds to act.
 */
export function healthFileVerdictFor(consentHeld: boolean | null, removable = false): FileVerdict {
  if (consentHeld === null) return { action: "allow", reason: "consent could not be read" };
  if (consentHeld) return { action: "allow", reason: "the athlete holds the health consent" };
  if (removable) return { action: "remove-file", reason: "a clip uploaded after the athlete withdrew the health consent" };
  return { action: "withhold-file", reason: "a clip uploaded while no withdrawal was in force, processed while the athlete does not hold the health consent" };
}

/**
 * The one other stamp a row may legitimately carry (docs/health-consent-gate.md):
 * a weigh-in, or an athlete's own reply on a clip, whose athlete does not hold
 * the health consent has the circle's read taken off. The audit's stamp scan accepts it beside `expectedStamp`,
 * so a withheld row is not reported as drift, and nothing else is accepted:
 * a row with the circle's read missing for any other reason still is.
 * Null for every table the gate does not re-stamp.
 */
export function withheldStamp(tableId: string, row: Row): string[] | null {
  try {
    if (tableId === "bodyweight_entries") return withheldBodyweightPermissions({ athleteId: str(row, "athlete_id") });
    if (tableId === "set_comments" && isHealthRow(tableId, row)) {
      return withheldCommentPermissions({ athleteId: str(row, "athlete_id"), authorId: str(row, "author_id") });
    }
    return null;
  } catch {
    return null;
  }
}
