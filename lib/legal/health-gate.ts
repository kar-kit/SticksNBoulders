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
  // The call-in is not health data and stays on the row; only its free-text
  // note is (Joey, 8 Dec 2026). The value waits in the hold's `notes` column.
  sick_days: ["note"],
} as const;
export type HealthFieldTable = keyof typeof HEALTH_FIELD_COLUMNS;
export const HEALTH_FIELD_TABLES = Object.keys(HEALTH_FIELD_COLUMNS) as HealthFieldTable[];

/** The columns of `hold` rows, one per held source row. Mirrors schema v30. */
export const HOLD_COLUMNS = ["notes", "video_file_id", "video_poster_id", "video_proxy_id"] as const;
export type HoldColumn = (typeof HOLD_COLUMNS)[number];

/**
 * Where a gated column's value waits in `health_holds`. Identity for every
 * column but one: a sick day's `note` is held in the hold's `notes`.
 */
const HOLD_COLUMN_OF: Partial<Record<HealthFieldTable, Readonly<Record<string, HoldColumn>>>> = {
  sick_days: { note: "notes" },
};

/** The hold column that carries `sourceColumn` of `tableId`. */
export function holdColumnOf(tableId: HealthFieldTable, sourceColumn: string): HoldColumn {
  return HOLD_COLUMN_OF[tableId]?.[sourceColumn] ?? (sourceColumn as HoldColumn);
}

/** The column of `tableId` that a hold column goes back to, or null when that table has none. */
export function sourceColumnOf(tableId: HealthFieldTable, holdColumn: HoldColumn): string | null {
  for (const column of HEALTH_FIELD_COLUMNS[tableId] as readonly string[]) {
    if (holdColumnOf(tableId, column) === holdColumn) return column;
  }
  return null;
}

/**
 * Tables whose rows are health data only when the athlete wrote them: the
 * athlete's own replies on a clip thread (`set_comments`, the author is the
 * athlete). A coach's own comment is the coach's words, not the athlete's
 * data, and is never gated. Hidden from a coach by re-stamping, like a
 * weigh-in, because the body is a required column and cannot be moved out.
 */
export const HEALTH_AUTHORED_ROW_TABLES = ["set_comments"] as const;

/** Whether this row, in this table, is health data that the athlete's consent gates. */
export function isHealthRow(tableId: string, row: Record<string, unknown>): boolean {
  if ((HEALTH_ROW_TABLES as readonly string[]).includes(tableId)) return true;
  if ((HEALTH_AUTHORED_ROW_TABLES as readonly string[]).includes(tableId)) {
    return typeof row.athlete_id === "string" && row.athlete_id !== "" && row.author_id === row.athlete_id;
  }
  return false;
}

export const isHealthFieldTable = (tableId: string): tableId is HealthFieldTable => tableId in HEALTH_FIELD_COLUMNS;

/** Storage buckets whose files are the video feature. */
export const HEALTH_BUCKETS = ["set_videos", "set_video_posters", "set_video_proxies"] as const;

/**
 * What was looked at and deliberately NOT gated, and why. Kept as data so the
 * design note and a test read the same list, and so a reviewer who disagrees
 * changes one line. Each entry is a decision Joey has been asked about.
 */
export const NOT_GATED: ReadonlyArray<{ what: string; where: string; why: string }> = [
  {
    what: "the call-in itself",
    where: "sick_days rows (starts_on, ends_on)",
    why: "The fact that an athlete called in sick, and for which days, is how a coach learns they are out and what makes a prescribed session read as skipped. Only the free-text note is gated (Joey, 8 Dec 2026): it is held in health_holds and cleared from the row.",
  },
  {
    what: "a coach's own comments on a clip",
    where: "set_comments rows whose author is not the athlete",
    why: "The coach's own words and record, not the athlete's data. Gating them would strand a coach's correction. The athlete's own replies are gated (Joey, 8 Dec 2026), by taking the circle's read off the row.",
  },
  {
    what: "sex",
    where: "profiles.sex",
    why: "Needed for DOTS, asked at onboarding (11 Dec 2026) and shown to a linked coach, as an ordinary profile field. Whether it is special category data is a solicitor question (Legal Council Packet, question 3); the Privacy Policy wording on it is on the review list.",
  },
  {
    what: "self-reported maxes",
    where: "reference_maxes rows with source = self_reported",
    why: "Training performance the athlete typed at onboarding, marked as their own unproven word. Not health information, so the coach sees it once linked.",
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
    if (typeof value === "string" && value.trim() !== "") out[holdColumnOf(tableId as HealthFieldTable, column)] = value;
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
