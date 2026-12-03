import { healthStatus, holds, type ConsentState, type HealthStatus } from "./consent";

/**
 * What the health-data consent gates (docs/health-consent-gate.md). Pure.
 *
 * Joey's rule (B1): bodyweight, session notes and video are stored and shown
 * to the coach only while the athlete holds a current `health` consent.
 * Withdrawing stops those three features and hides what is already stored
 * from the coach. It deletes nothing.
 *
 * This file is the registry of what "those three" means in column terms. The
 * browser helper, the validate-row Function, the withdrawal sync, the
 * notify Function and the tests all read it, so the list of gated data lives
 * in one place and a new column cannot be gated in one path and forgotten in
 * another. A column added here without a matching rule in the sync is caught
 * by health-gate.test.ts.
 *
 * The gate exists only while NEXT_PUBLIC_CONSENT_FLOW is "on" in the app and
 * HEALTH_CONSENT_GATE is "on" in the Functions. With either unset nothing in
 * this file is consulted by a write path and every write, read and push is
 * what it was before B1.
 */

/** The three features, in Joey's words. */
export const HEALTH_FEATURES = ["bodyweight", "notes", "video"] as const;

/**
 * Tables that are health data in their entirety: a weigh-in is nothing else.
 * Hidden from a coach by re-stamping the row, so a coach's own client cannot
 * read it however it asks.
 */
export const HEALTH_ROW_TABLES = ["bodyweight_entries"] as const;

/**
 * Columns inside rows that are otherwise ordinary training data, per table.
 * A set's load and reps are not health data and the coach keeps them; its
 * note and its clip pointers are. Appwrite has no column-level permission, so
 * hiding one of these from a coach means moving the value out of the shared
 * row into `health_holds` (readable by the athlete alone) until consent is
 * held again.
 *
 * `video_poster_id` and `video_proxy_id` travel with `video_file_id`: a frame
 * and a re-encode of the same footage.
 */
export const HEALTH_FIELD_COLUMNS = {
  sets: ["notes", "video_file_id", "video_poster_id", "video_proxy_id"],
  sessions: ["notes"],
} as const;
export type HealthFieldTable = keyof typeof HEALTH_FIELD_COLUMNS;
export const HEALTH_FIELD_TABLES = Object.keys(HEALTH_FIELD_COLUMNS) as HealthFieldTable[];

/** The columns of `hold` rows, one per held source row. Mirrors schema v30. */
export const HOLD_COLUMNS = ["notes", "video_file_id", "video_poster_id", "video_proxy_id"] as const;
export type HoldColumn = (typeof HOLD_COLUMNS)[number];

/** Storage buckets whose files are the video feature. */
export const HEALTH_BUCKETS = ["set_videos", "set_video_posters", "set_video_proxies"] as const;

/**
 * What was looked at and deliberately NOT gated, and why. Kept as data so the
 * design note and a test read the same list, and so a reviewer who disagrees
 * changes one line. Each entry is a decision Joey has been asked about.
 */
export const NOT_GATED: ReadonlyArray<{ what: string; where: string; why: string }> = [
  {
    what: "sick-day note and the call-in itself",
    where: "sick_days.note, sick_days rows",
    why: "Not one of Joey's three features, and the call-in is how a coach learns an athlete is out. The note is the most plainly health-like free text in the product, so this is the first decision to confirm (docs/health-consent-gate.md).",
  },
  {
    what: "coach and athlete comments on a clip",
    where: "set_comments.body",
    why: "A two-way thread the coach starts, not something the athlete records about themselves. Gating it would also strand a coach's own words.",
  },
  {
    what: "sex",
    where: "profiles.sex",
    why: "Needed for DOTS and collected at onboarding as an ordinary profile field. Whether it is special category data is a solicitor question (Legal Council Packet, question 3).",
  },
  {
    what: "RPE, load, reps, failed flag, cardio duration and level",
    where: "sets",
    why: "Training performance, not health information. Hidden notes and clips are the only free text on a set.",
  },
  {
    what: "DOTS and bodyweight-derived charts",
    where: "computed in the browser",
    why: "Nothing is stored. Without a bodyweight row there is nothing to derive from, so the coach's DOTS panel empties by itself.",
  },
  {
    what: "injury or pain fields",
    where: "none exist",
    why: "There is no dedicated column. Injury and pain are written in notes, which are gated.",
  },
  {
    what: "body measurements, photos of the body",
    where: "none exist",
    why: "Not built and out of scope for the MVP (CLAUDE.md).",
  },
  {
    what: "a coach's record of which clip it cleared",
    where: "set_reviews.video_file_id",
    why: "An identifier in the coach's own row, not footage. The clip behind it is withheld, so the id opens nothing.",
  },
  {
    what: "profile picture",
    where: "avatars bucket",
    why: "A face is personal data but is not health information, and it is covered by the Privacy Policy as ordinary data.",
  },
  {
    what: "program notes written by the coach",
    where: "programs, prescriptions notes",
    why: "The coach's own work product, not the athlete's data.",
  },
];

/** True when the three features are open to this person. Granted and to today's wording. */
export function healthAllowed(state: ConsentState): boolean {
  return holds(state, "health");
}

/**
 * Why the features are shut, for the screens: the person never answered, said
 * no, or agreed to older wording. "open" when they are not shut.
 */
export type HealthGateStatus = "open" | Exclude<HealthStatus, "granted">;

export function healthGateStatus(state: ConsentState): HealthGateStatus {
  const status = healthStatus(state);
  return status === "granted" ? "open" : status;
}

/** The gated columns of a row that currently hold a value, or an empty object. */
export function heldValuesOf(tableId: string, row: Record<string, unknown>): Partial<Record<HoldColumn, string>> {
  const columns = (HEALTH_FIELD_COLUMNS as Record<string, readonly string[] | undefined>)[tableId];
  const out: Partial<Record<HoldColumn, string>> = {};
  if (!columns) return out;
  for (const column of columns) {
    const value = row[column];
    if (typeof value === "string" && value.trim() !== "") out[column as HoldColumn] = value;
  }
  return out;
}

export {
  HEALTH_CONSENT_REQUIRED,
  HealthConsentRequiredError,
  isHealthConsentRequired,
  type HealthFeature,
} from "./health-gate-error";

/** What the write helper asks before a health write. */
export interface HealthGate {
  /** True when health data may be written now. Throws when that cannot be known (offline). */
  allowed(): Promise<boolean>;
}
