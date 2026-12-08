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
 *   - a weigh-in, or an athlete's own reply on a clip thread, CREATED without
 *     consent is removed (nothing existed before), but only if it was created
 *     while consent was not held. One created before a withdrawal was lawful
 *     and is withheld from the circle instead, however late this runs
 *     (`createdLawfully`; a Function that is behind, or a restore that fires
 *     create events for old rows, must never delete lawful data);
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
  /** The row was created while the athlete's consent was held, so it is never removed. Default: it was not. */
  createdLawfully = false,
): HealthVerdict {
  if (!isGatedWrite(tableId, row)) return { action: "allow", reason: `${tableId} write carries no health data` };
  if (consentHeld) return { action: "allow", reason: "the athlete holds the health consent" };
  const athleteId = str(row, "athlete_id");
  if (!athleteId) return { action: "allow", reason: "the row names no athlete to check" };

  if (isHealthRow(tableId, row)) {
    const what = tableId === "bodyweight_entries" ? "a weigh-in" : "an athlete's reply on a clip";
    if (op === "create" && !createdLawfully) {
      return { action: "remove-row", reason: `${what} created while the athlete does not hold the health consent` };
    }
    // Already out of the circle's sight: nothing to do.
    if (!circleCanRead(athleteId, permissionsOf(row))) {
      return { action: "allow", reason: `${what} is already withheld from the circle` };
    }
    return {
      action: "withhold-row",
      reason:
        op === "create"
          ? `${what} created while the athlete held the health consent, processed after it was withdrawn`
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
 * A clip or poster created while its athlete does not hold the consent is
 * removed: nothing existed before it, and what was uploaded was never
 * lawfully stored. One created while the consent WAS held (the Function ran
 * late, after a withdrawal) is withheld from the circle instead: it was
 * lawful, and deleting it would be the Function destroying data on its own
 * lateness. `consentHeld` null is a consent table that could not be read, or a
 * wording the Function does not know, which is never grounds to act.
 */
export function healthFileVerdictFor(consentHeld: boolean | null, createdLawfully = false): FileVerdict {
  if (consentHeld === null) return { action: "allow", reason: "consent could not be read" };
  if (consentHeld) return { action: "allow", reason: "the athlete holds the health consent" };
  if (createdLawfully) {
    return { action: "withhold-file", reason: "a clip uploaded while the athlete held the health consent, processed after it was withdrawn" };
  }
  return { action: "remove-file", reason: "a clip uploaded while the athlete does not hold the health consent" };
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
