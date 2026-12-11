import { z } from "zod";
import { estimateOneRepMax } from "@/lib/strength/e1rm";
import { isLoggableDuration, isLoggableLevel } from "@/lib/logging/cardio";
import { isSuggestionMode, type SuggestionMode } from "@/lib/coach/suggestion-mode";
import { isOwnAvatarFileId } from "./avatar";
import { circleTeamId } from "./circle";
import { posterIdFor } from "./poster";
import {
  API_PATH_MAX,
  API_REQUESTS_TABLE,
  API_SCOPE,
  API_TOKENS_TABLE,
  isSha256Hex,
  normaliseTokenLabel,
} from "./api-token";
import { PUSH_LABEL_MAX, PUSH_TABLE, isP256dh, isPushAuth, isPushEndpoint, type PushPrefs } from "./push";
import { REACTION_EMOJIS } from "./reaction";
import { isDayKey, normaliseSickNote, sickRangeProblem } from "./sick";
import { CONSENT_TABLE } from "./consent";
import { EMAIL_PREFS_TABLE, emailPrefsColumns, type EmailPrefs } from "@/lib/email/prefs";
import {
  EMAIL_OUTBOX_TABLE,
  ID_MAX,
  MAX_ATTEMPTS,
  PROVIDER_ID_MAX,
  SKIP_REASONS,
  isOutboxKind,
  isOutboxStatus,
  type OutboxKind,
  type OutboxStatus,
  type SkipReason,
} from "@/lib/email/outbox";
import { CURRENT_VERSIONS, isConsentKind, isConsentSource, type ConsentKind, type ConsentSource } from "@/lib/legal/versions";
import {
  bodyweightPermissions,
  exercisePermissions,
  invitePermissions,
  linkPermissions,
  profilePermissions,
  pushSubscriptionPermissions,
  apiRequestPermissions,
  apiTokenPermissions,
  consentPermissions,
  accessCodePermissions,
  earlyAccessPermissions,
  emailPrefsPermissions,
  emailOutboxPermissions,
  commentPermissions,
  reactionPermissions,
  referenceMaxPermissions,
  reviewPermissions,
  rollupPermissions,
  sessionPermissions,
  setPermissions,
  sickDayPermissions,
  threadReadPermissions,
} from "./policy";
import type { CounterWriter, RowWriter } from "./row-writer";

/**
 * The document write helper.
 *
 * Every write in this product goes through this file. Nothing calls createRow,
 * updateRow or deleteRow from a component, a route handler, a hook or a
 * Function -- there is a guard test that fails the build if anything does.
 *
 * It owns two things that must never drift apart, which is exactly why they
 * live together:
 *
 *   1. The permissions stamped on the row.
 *   2. The denormalised fields the row is later filtered by.
 *
 * Appwrite has no joins, so `athlete_id` is copied onto every set. If that copy
 * and the permission stamp were written in different places, one would
 * eventually be right and the other wrong, and the symptom would be a coach
 * seeing somebody else's training.
 */

export interface WriteDeps {
  writer: RowWriter;
  databaseId: string;
  /** Generates row ids. Injected so tests are deterministic. */
  newId: () => string;
  /** Injected so a queued offline write keeps the time it actually happened. */
  now: () => Date;
}

/** The signed-in user on whose behalf the write happens. */
export interface Actor {
  userId: string;
}

const iso = (date: Date) => date.toISOString();

/* -------------------------------------------------------------------------
 * Profiles
 * ---------------------------------------------------------------------- */

export interface CreateProfileInput {
  displayName: string;
  sex?: "male" | "female";
  units?: "kg" | "lb";
}

export async function createProfile(deps: WriteDeps, actor: Actor, input: CreateProfileInput) {
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "profiles",
    // The profile id IS the user id, so a lookup never needs a query.
    rowId: actor.userId,
    data: {
      user_id: actor.userId,
      display_name: input.displayName,
      sex: input.sex,
      units: input.units ?? "kg",
      created_at: iso(deps.now()),
    },
    permissions: profilePermissions({ athleteId: actor.userId }),
  });
}

export async function updateProfile(
  deps: WriteDeps,
  actor: Actor,
  input: Partial<CreateProfileInput>,
) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "profiles",
    rowId: actor.userId,
    data: {
      ...(input.displayName !== undefined && { display_name: input.displayName }),
      ...(input.sex !== undefined && { sex: input.sex }),
      ...(input.units !== undefined && { units: input.units }),
    },
    // Re-stamped on every update: a permission set that is only ever written
    // once is a permission set that drifts when the policy changes.
    permissions: profilePermissions({ athleteId: actor.userId }),
  });
}

/**
 * Points the profile at a picture, or at none.
 *
 * Separate from `updateProfile` for the reason `attachVideo` is separate from
 * `updateSet`: the file is uploaded first, outside this helper, and this is the
 * small fact that follows it.
 *
 * Refuses an id outside the actor's own namespace (avatar.ts). Readers ignore
 * one anyway, so this is not the only line of defence -- it is the one that
 * stops the app itself from ever writing a row a reader will distrust. Null
 * clears, and is null rather than undefined so the old id does not survive.
 */
export async function setProfileAvatar(deps: WriteDeps, actor: Actor, input: { fileId: string | null }) {
  if (input.fileId !== null && !isOwnAvatarFileId(actor.userId, input.fileId)) {
    throw new Error(`setProfileAvatar: ${JSON.stringify(input.fileId)} is not a picture id of ${actor.userId}`);
  }
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "profiles",
    rowId: actor.userId,
    data: { avatar_file_id: input.fileId },
    permissions: profilePermissions({ athleteId: actor.userId }),
  });
}

/* -------------------------------------------------------------------------
 * Exercises
 * ---------------------------------------------------------------------- */

/**
 * Lowercase, collapse whitespace, drop punctuation. "Barbell Row" and
 * "barbell  row" must collide rather than becoming two library entries an
 * athlete has to choose between mid-session.
 */
export function normaliseExerciseName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface CreateExerciseInput {
  name: string;
  /**
   * What a set of it records (F23, schema v21). Written only when "cardio":
   * a strength row writes exactly what it did before the column existed, so
   * creating one never depends on the v21 schema being applied.
   */
  kind?: "strength" | "cardio";
}

/** The `kind` column's value for a new row: cardio only, never an explicit strength. */
const kindColumn = (kind: CreateExerciseInput["kind"]): { kind?: "cardio" } =>
  kind === "cardio" ? { kind: "cardio" } : {};

export async function createExercise(deps: WriteDeps, actor: Actor, input: CreateExerciseInput) {
  const name = input.name.trim();
  if (!name) throw new Error("createExercise: name is required");

  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "exercises",
    rowId: deps.newId(),
    data: {
      name,
      normalised_name: normaliseExerciseName(name),
      // Anything typed during a session belongs to its author. Promoting one
      // into the shared library is a deliberate, separate act.
      is_global: false,
      owner_id: actor.userId,
      // F23: a cardio exercise made from the typeahead or My exercises.
      ...kindColumn(input.kind),
      created_at: iso(deps.now()),
    },
    permissions: exercisePermissions({ athleteId: actor.userId, isGlobal: false }),
  });
}

/**
 * Sets what one of the athlete's own exercises records (F23): strength, or
 * cardio's duration and level. From My exercises.
 *
 * Owner-stamped like `setExerciseBodyweight`, for the same reason, and like
 * it writes the one column and touches nothing logged: every set says for
 * itself whether it is cardio (`sets.duration_seconds`), so a strength set
 * logged before the flip stays a strength set in every total, and a cardio
 * set logged before a flip back stays out of them. Strength is written as
 * "strength" rather than null -- explicit beats a null that means it.
 */
export async function setExerciseKind(
  deps: WriteDeps,
  actor: Actor,
  input: { rowId: string; kind: "strength" | "cardio" },
) {
  if (!input.rowId) throw new Error("setExerciseKind: rowId is required");

  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "exercises",
    rowId: input.rowId,
    data: { kind: input.kind === "cardio" ? "cardio" : "strength" },
    permissions: exercisePermissions({ athleteId: actor.userId, isGlobal: false }),
  });
}

/**
 * Renames one of the athlete's own exercises, from My exercises.
 *
 * Owner-stamped, and only ever for a non-global row: the library's rows are
 * stamped write-to-nobody, so Appwrite refuses this on one anyway, and the
 * stamp here could never be right for it. Sets point at the id, not the name,
 * so every logged set follows the rename.
 *
 * The duplicate check -- "you already have Barbell Row" -- is the caller's,
 * against the loaded library, for the reason resolveOrCreateExercise does it
 * there: this file writes and does not read.
 */
export async function renameExercise(
  deps: WriteDeps,
  actor: Actor,
  input: { rowId: string; name: string },
) {
  const name = input.name.replace(/\s+/g, " ").trim();
  if (!name) throw new Error("renameExercise: name is required");
  if (!input.rowId) throw new Error("renameExercise: rowId is required");

  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "exercises",
    rowId: input.rowId,
    data: { name: name.slice(0, 64), normalised_name: normaliseExerciseName(name).slice(0, 64) },
    permissions: exercisePermissions({ athleteId: actor.userId, isGlobal: false }),
  });
}

/**
 * Flags or unflags one of the athlete's own exercises as bodyweight (F20),
 * from My exercises.
 *
 * Owner-stamped, like `renameExercise` and for the same reason: only a
 * non-global row is the athlete's to change, and the library's rows are
 * write-to-nobody anyway (`setGlobalExerciseBodyweight` is the seed script's
 * path for those). Writes the column alone. Nothing logged is touched: the
 * flag only decides whether the Log accepts a 0 kg set from here on, so a
 * 0 kg set logged while it was on stays exactly as it was if it goes off.
 */
export async function setExerciseBodyweight(
  deps: WriteDeps,
  actor: Actor,
  input: { rowId: string; isBodyweight: boolean },
) {
  if (!input.rowId) throw new Error("setExerciseBodyweight: rowId is required");

  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "exercises",
    rowId: input.rowId,
    data: { is_bodyweight: input.isBodyweight === true },
    permissions: exercisePermissions({ athleteId: actor.userId, isGlobal: false }),
  });
}

/**
 * The refusal an exercise delete gets while anything still points at it.
 */
export const EXERCISE_IN_USE = "exercise-in-use";

export interface DeleteExerciseGuard {
  /** Whether a set, a reference max or a prescription still names it. */
  inUse: () => Promise<boolean>;
}

/**
 * Deletes one of the athlete's own exercises.
 *
 * Only an unused one. A set, a reference max or a prescription line pointing
 * at a deleted exercise shows its raw id where the name should be -- in
 * History, in Lift Detail, in the coach's program -- and the rollups keyed on
 * it would chart a lift nobody can name. So the guard is checked at the last
 * moment, like deleteSet's: a delete queued offline may run after a set was
 * logged against the same lift.
 */
export async function deleteExercise(
  deps: WriteDeps,
  _actor: Actor,
  rowId: string,
  guard?: DeleteExerciseGuard,
) {
  if (guard && (await guard.inUse())) {
    const refusal = new Error(EXERCISE_IN_USE) as Error & { code: number };
    refusal.code = 412;
    throw refusal;
  }
  return deps.writer.deleteRow({ databaseId: deps.databaseId, tableId: "exercises", rowId });
}

/**
 * A row in the shared library.
 *
 * Server-only, and permanently so: `exercisePermissions` grants a global
 * exercise read to everyone and write to nobody, so once seeded, nothing in
 * the app can correct a typo in one. That is why the seed script reconciles
 * rather than only inserting -- see scripts/seed-exercises.mts.
 */
export async function createGlobalExercise(
  deps: WriteDeps,
  input: CreateExerciseInput & { videoDefault?: boolean; isBodyweight?: boolean },
) {
  const name = input.name.trim();
  if (!name) throw new Error("createGlobalExercise: name is required");
  // A cardio machine with a bodyweight flag is two answers to one question.
  if (input.kind === "cardio" && input.isBodyweight) {
    throw new Error("createGlobalExercise: a cardio exercise is not a bodyweight one");
  }

  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "exercises",
    rowId: deps.newId(),
    data: {
      name,
      normalised_name: normaliseExerciseName(name),
      is_global: true,
      // No owner. The library belongs to the product, not to whoever ran the
      // seed script from their laptop.
      owner_id: undefined,
      // Only when true: a row with no default writes exactly what it did
      // before `video_default` existed, so seeding never depends on the column.
      ...(input.videoDefault ? { video_default: true } : {}),
      // The same rule for the bodyweight flag (v20, F20).
      ...(input.isBodyweight ? { is_bodyweight: true } : {}),
      // And for the kind (v21, F23): only a cardio row writes it.
      ...kindColumn(input.kind),
      created_at: iso(deps.now()),
    },
    // athleteId is required by the policy's signature but unused for a global
    // row, which resolves to a plain read for every signed-in user.
    permissions: exercisePermissions({ athleteId: "library", isGlobal: true }),
  });
}

/** Corrects the display name of a library row. The normalised form follows it. */
export async function renameGlobalExercise(
  deps: WriteDeps,
  input: { rowId: string; name: string },
) {
  const name = input.name.trim();
  if (!name) throw new Error("renameGlobalExercise: name is required");

  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "exercises",
    rowId: input.rowId,
    data: { name, normalised_name: normaliseExerciseName(name) },
    permissions: exercisePermissions({ athleteId: "library", isGlobal: true }),
  });
}

/**
 * Sets whether the Program Editor pre-ticks "video required" for a library row.
 * Only the seed script calls it. Null reads as false, so clearing writes false.
 */
export async function setGlobalExerciseVideoDefault(
  deps: WriteDeps,
  input: { rowId: string; videoDefault: boolean },
) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "exercises",
    rowId: input.rowId,
    data: { video_default: input.videoDefault },
    permissions: exercisePermissions({ athleteId: "library", isGlobal: true }),
  });
}

/**
 * Sets whether a library row is a bodyweight movement (F20), which is what
 * lets the Log accept a 0 kg set of it. Only the seed script calls it. Null
 * reads as false, so clearing writes false.
 */
export async function setGlobalExerciseBodyweight(
  deps: WriteDeps,
  input: { rowId: string; isBodyweight: boolean },
) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "exercises",
    rowId: input.rowId,
    data: { is_bodyweight: input.isBodyweight },
    permissions: exercisePermissions({ athleteId: "library", isGlobal: true }),
  });
}

/**
 * Sets what a library row records (F23): the seed script's path for the
 * cardio machines. Only the seed script calls it. Null reads as strength, and
 * clearing writes "strength" explicitly, like `setExerciseKind`.
 */
export async function setGlobalExerciseKind(
  deps: WriteDeps,
  input: { rowId: string; kind: "strength" | "cardio" },
) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "exercises",
    rowId: input.rowId,
    data: { kind: input.kind === "cardio" ? "cardio" : "strength" },
    permissions: exercisePermissions({ athleteId: "library", isGlobal: true }),
  });
}

/**
 * Re-stamps a library row with today's policy, touching no data.
 *
 * Exists for one migration: library rows seeded before 6 Oct 2026 carried
 * `read("users")` alone, the same stamp a forged one carries. The seed script
 * re-stamps them with the server's mark so readers can tell them apart.
 * Harmless to run on a row already stamped correctly.
 */
export async function restampGlobalExercise(deps: WriteDeps, input: { rowId: string }) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "exercises",
    rowId: input.rowId,
    permissions: exercisePermissions({ athleteId: "library", isGlobal: true }),
  });
}

/* -------------------------------------------------------------------------
 * Sessions
 * ---------------------------------------------------------------------- */

export interface CreateSessionInput {
  /** Generated on the device. Makes a queued write idempotent on retry. */
  clientSessionId: string;
  startedAt?: Date;
  notes?: string;
  /** The prescribed day this was started from. Absent for free logging. */
  programDayId?: string | null;
}

export async function createSession(deps: WriteDeps, actor: Actor, input: CreateSessionInput) {
  if (!input.clientSessionId) throw new Error("createSession: clientSessionId is required");

  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "sessions",
    rowId: deps.newId(),
    data: {
      athlete_id: actor.userId,
      started_at: iso(input.startedAt ?? deps.now()),
      notes: input.notes,
      set_count: 0,
      tonnage_kg: 0,
      client_session_id: input.clientSessionId,
      program_day_id: input.programDayId ?? undefined,
    },
    permissions: sessionPermissions({ athleteId: actor.userId }),
  });
}

export interface FinishSessionInput {
  sessionId: string;
  finishedAt?: Date;
  setCount: number;
  tonnageKg: number;
  notes?: string;
}

export async function finishSession(deps: WriteDeps, actor: Actor, input: FinishSessionInput) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "sessions",
    rowId: input.sessionId,
    data: {
      finished_at: iso(input.finishedAt ?? deps.now()),
      // Totals are stored, not summed on read: there is no GROUP BY.
      set_count: input.setCount,
      tonnage_kg: input.tonnageKg,
      ...(input.notes !== undefined && { notes: input.notes }),
    },
    permissions: sessionPermissions({ athleteId: actor.userId }),
  });
}

/** The `sessions.name` column's size. A name past it is cut, never refused. */
export const SESSION_NAME_MAX = 80;
/** The `sessions.notes` column's size. */
export const SESSION_NOTES_MAX = 1000;
/** The `sets.notes` column's size: the athlete's note on one set (F11). */
export const SET_NOTES_MAX = 500;

/**
 * A typed session name as stored: trimmed, whitespace collapsed, capped to the
 * column. Blank is null, which clears the name and lets the screens fall back
 * to the program day's label or the date.
 */
export function normaliseSessionName(name: string | null | undefined): string | null {
  const cleaned = (name ?? "").replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, SESSION_NAME_MAX) : null;
}

export interface UpdateSessionInput {
  sessionId: string;
  /** Null or blank clears it. Undefined leaves it alone. */
  name?: string | null;
  /** Null or blank clears it. Undefined leaves it alone. */
  notes?: string | null;
  /**
   * The stored totals, recomputed by the caller after a set in this session
   * was corrected or deleted from History. Both or neither: a count from after
   * the edit beside a tonnage from before it is the drift this exists to fix.
   */
  totals?: { setCount: number; tonnageKg: number };
}

/**
 * Edits a finished (or running) session from History: its name, its notes,
 * and the totals the History card reads.
 *
 * The totals are here because `finishSession` was the only thing that ever
 * wrote them. Correcting a weight or deleting a set from History then left the
 * card showing the old numbers for good -- there is no GROUP BY to recompute
 * them on read, so whoever changes the sets has to restate the totals.
 *
 * Never touches `started_at`, `athlete_id` or `program_day_id`. Moving a
 * session's start would move it between History weeks while its sets' own
 * `logged_at` -- which the rollups bucket by -- stayed put, and the two would
 * disagree about which week the work belongs to.
 */
export async function updateSession(deps: WriteDeps, actor: Actor, input: UpdateSessionInput) {
  if (!input.sessionId) throw new Error("updateSession: sessionId is required");
  const { totals } = input;
  if (totals && (!(totals.setCount >= 0) || !(totals.tonnageKg >= 0))) {
    throw new Error("updateSession: totals must be non-negative");
  }

  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "sessions",
    rowId: input.sessionId,
    data: {
      // Null rather than undefined when clearing, so the old value does not
      // survive the update.
      ...(input.name !== undefined && { name: normaliseSessionName(input.name) }),
      ...(input.notes !== undefined && {
        notes: input.notes?.trim() ? input.notes.trim().slice(0, SESSION_NOTES_MAX) : null,
      }),
      ...(totals && { set_count: Math.round(totals.setCount), tonnage_kg: totals.tonnageKg }),
    },
    permissions: sessionPermissions({ athleteId: actor.userId }),
  });
}

/**
 * The refusal a session delete gets while sets still point at it.
 *
 * A string, like SET_HAS_COACH_COMMENTS, so it survives IndexedDB.
 */
export const SESSION_HAS_SETS = "session-has-sets";

export interface DeleteSessionGuard {
  /** Whether any set row still names this session. Read at the last moment. */
  setsRemain: () => Promise<boolean>;
}

/**
 * Removes a whole session, after its sets have gone.
 *
 * The sets are deleted first, each through `deleteSet` and its own guard, by
 * the queue ops in front of this one. A set the coach has commented on refuses
 * its delete -- so by the time this runs, a remaining set means the coach has
 * spoken about this session, and the session stays with it. A session row
 * deleted from under its sets would leave them in History's set query with no
 * card to hang off, and in the coach's view with no date.
 */
export async function deleteSession(
  deps: WriteDeps,
  _actor: Actor,
  sessionId: string,
  guard?: DeleteSessionGuard,
) {
  if (guard && (await guard.setsRemain())) {
    // 412 for the reason deleteSet gives: permanent while the sets exist, and
    // kept by the queue as evidence rather than retried forever.
    const refusal = new Error(SESSION_HAS_SETS) as Error & { code: number };
    refusal.code = 412;
    throw refusal;
  }
  return deps.writer.deleteRow({ databaseId: deps.databaseId, tableId: "sessions", rowId: sessionId });
}

/* -------------------------------------------------------------------------
 * Sets
 * ---------------------------------------------------------------------- */

export interface CreateSetInput {
  sessionId: string;
  exerciseId: string;
  setIndex: number;
  loadKg: number;
  reps: number;
  rpe?: number | null;
  isWarmup?: boolean;
  /**
   * The athlete missed the set (F19, schema v19). `reps` is what they
   * completed. Absent is false: a seed or fixture that never failed a set.
   * The logger always passes it (`NewSet.failed` is required).
   */
  failed?: boolean;
  /** Generated on the device. Unique-indexed, so a retry cannot duplicate. */
  clientSetId: string;
  loggedAt?: Date;
  videoFileId?: string;
  notes?: string;
  /** The prescription line this set answers, if one was prescribed. */
  prescriptionId?: string | null;
  /**
   * What the target said when the set was logged. A snapshot, so a coach
   * editing the line afterwards cannot change what this set was an answer to.
   */
  prescribed?: string | null;
  /**
   * A cardio set (F23, schema v21): how long, in whole seconds. Present makes
   * this a cardio set, and then the strength values passed are ignored --
   * see `cardioRow`. Absent on every strength set and every op queued before
   * v21.
   */
  durationSeconds?: number | null;
  /** The machine's level on a cardio set, or null for none. Ignored without a duration. */
  level?: number | null;
}

/**
 * What a cardio set stores in the strength columns, whatever the caller
 * passed for them (F23).
 *
 * Forced here, in the helper that stamps permissions, for the reason e1RM is
 * computed here: a derived value a caller can supply is a value a caller can
 * get wrong. load 0 and reps 0 are the pair every strength reader already
 * treats as nothing (lib/logging/cardio.ts), and a cardio set is never a
 * warm-up, never failed, has no RPE and so no e1RM. Null rather than
 * undefined for the nullable ones, so an update that turns a row cardio
 * clears whatever it held.
 */
function cardioRow(durationSeconds: number, level: number | null | undefined, where: string) {
  if (!isLoggableDuration(durationSeconds)) {
    throw new Error(`${where}: a cardio set needs a duration of 1 second to 24 hours`);
  }
  if (!isLoggableLevel(level)) throw new Error(`${where}: a cardio level is 0 to 99.9`);
  return {
    load_kg: 0,
    reps: 0,
    rpe: null,
    is_warmup: false,
    failed: false,
    e1rm_kg: null,
    duration_seconds: durationSeconds,
    level: level ?? null,
  };
}

const isCardioInput = (input: { durationSeconds?: number | null; level?: number | null }): boolean =>
  (input.durationSeconds !== undefined && input.durationSeconds !== null) ||
  (input.level !== undefined && input.level !== null);

export async function createSet(deps: WriteDeps, actor: Actor, input: CreateSetInput) {
  if (!input.clientSetId) throw new Error("createSet: clientSetId is required");
  if (!input.sessionId) throw new Error("createSet: sessionId is required");
  if (!input.exerciseId) throw new Error("createSet: exerciseId is required");

  // F23. A level with no duration is refused by `cardioRow` rather than
  // quietly written as a strength set: it was meant as cardio.
  if (isCardioInput(input)) {
    return deps.writer.createRow({
      databaseId: deps.databaseId,
      tableId: "sets",
      rowId: deps.newId(),
      data: {
        session_id: input.sessionId,
        athlete_id: actor.userId,
        exercise_id: input.exerciseId,
        set_index: input.setIndex,
        ...cardioRow(input.durationSeconds as number, input.level, "createSet"),
        // Unset rather than null on a create, like a strength set's.
        rpe: undefined,
        e1rm_kg: undefined,
        logged_at: iso(input.loggedAt ?? deps.now()),
        client_set_id: input.clientSetId,
        // No clip on a cardio set in this version: nothing films it, and the
        // coach's Review Queue is for lifts.
        notes: input.notes,
        prescription_id: input.prescriptionId ?? undefined,
        prescribed: input.prescribed ? input.prescribed.slice(0, 160) : undefined,
      },
      permissions: setPermissions({ athleteId: actor.userId }),
    });
  }

  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "sets",
    rowId: deps.newId(),
    data: {
      session_id: input.sessionId,
      // Denormalised here and only here. The caller does not get to supply it:
      // a set always belongs to the person logging it.
      athlete_id: actor.userId,
      exercise_id: input.exerciseId,
      set_index: input.setIndex,
      load_kg: input.loadKg,
      reps: input.reps,
      rpe: input.rpe ?? undefined,
      is_warmup: input.isWarmup ?? false,
      failed: input.failed === true,
      // Computed here rather than by the caller, and deliberately not passable
      // as an argument. It is a derived field, and CLAUDE.md's rule is that
      // derived and denormalised fields are written in the same helper that
      // stamps permissions so they cannot drift -- a caller able to supply its
      // own e1RM is a way for one of them to be wrong. Undefined rather than
      // null where there is no honest estimate, so the column stays unset.
      e1rm_kg:
        estimateOneRepMax({
          loadKg: input.loadKg,
          reps: input.reps,
          rpe: input.rpe ?? null,
          isWarmup: input.isWarmup,
          failed: input.failed,
        }) ?? undefined,
      logged_at: iso(input.loggedAt ?? deps.now()),
      client_set_id: input.clientSetId,
      video_file_id: input.videoFileId,
      notes: input.notes,
      prescription_id: input.prescriptionId ?? undefined,
      // Capped to the column, never rejected: a long freeform target must not
      // be the reason a set fails to log.
      prescribed: input.prescribed ? input.prescribed.slice(0, 160) : undefined,
    },
    permissions: setPermissions({ athleteId: actor.userId }),
  });
}

export interface UpdateSetInput {
  rowId: string;
  /**
   * All five together, always, even the ones the athlete did not touch.
   *
   * e1RM is a function of load, reps, RPE, the warm-up flag and (v19) the
   * failed flag, so a partial
   * update cannot recompute it -- and an edit that changes reps while leaving
   * last week's estimate sitting on the row is exactly the drift that computing
   * it inside createSet exists to prevent. Requiring the full set makes the
   * stale case unrepresentable rather than merely discouraged.
   */
  loadKg: number;
  reps: number;
  rpe: number | null;
  isWarmup: boolean;
  /** F19: the athlete missed it. A failed set stores no e1RM. */
  failed: boolean;
  videoFileId?: string;
  /**
   * The athlete's own note on the set (F11). Undefined leaves the column
   * alone; null or blank clears it, written as null because undefined would
   * leave the old note in place, the same trap as `video_file_id`.
   */
  notes?: string | null;
  /**
   * A cardio correction (F23): the duration, and the level beside it (null
   * clears it). Present makes this a cardio update and the five strength
   * values are ignored for the inert ones (`cardioRow`).
   *
   * Absent leaves both columns alone, and that is deliberate: a strength
   * update that reaches a cardio row -- nothing in the app sends one, but a
   * stale client might -- keeps its duration, so the row stays cardio and
   * stays out of every strength total. It never turns a treadmill block into
   * a 0 x 0 strength set.
   */
  durationSeconds?: number | null;
  level?: number | null;
}

/**
 * Correcting a set from History: a mistyped weight, a set that was really a
 * warm-up, an RPE remembered differently afterwards.
 *
 * Logged work is immutable to the coach's edits, not to the athlete's own
 * corrections -- the constraint is that a coach editing a block never rewrites
 * what an athlete already did, and this is the athlete fixing their own log.
 *
 * The caller is responsible for refreshing the affected rollup afterwards. It
 * is not done here because this helper has no idea which week the set is in
 * without reading the row back, and the queue can order the refresh behind the
 * write far more cheaply.
 */
export async function updateSet(deps: WriteDeps, actor: Actor, input: UpdateSetInput) {
  if (isCardioInput(input)) {
    return deps.writer.updateRow({
      databaseId: deps.databaseId,
      tableId: "sets",
      rowId: input.rowId,
      data: {
        ...cardioRow(input.durationSeconds as number, input.level, "updateSet"),
        ...(input.notes !== undefined && {
          notes: input.notes?.trim() ? input.notes.trim().slice(0, SET_NOTES_MAX) : null,
        }),
      },
      permissions: setPermissions({ athleteId: actor.userId }),
    });
  }

  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "sets",
    rowId: input.rowId,
    data: {
      load_kg: input.loadKg,
      reps: input.reps,
      rpe: input.rpe ?? null,
      is_warmup: input.isWarmup,
      failed: input.failed,
      // Recomputed from the corrected values by the same function createSet
      // uses. Null rather than undefined: an edit that removes the grounds for
      // an estimate -- an RPE cleared, a set flagged as a warm-up -- has to
      // clear the stored one, and undefined would leave it in place.
      e1rm_kg: estimateOneRepMax({
        loadKg: input.loadKg,
        reps: input.reps,
        rpe: input.rpe,
        isWarmup: input.isWarmup,
        failed: input.failed,
      }),
      ...(input.videoFileId !== undefined && { video_file_id: input.videoFileId }),
      // Trimmed and capped here as well as on the device, the way session
      // notes are: the column refuses anything over 500, and a refused update
      // would be a set correction lost for one character too many.
      ...(input.notes !== undefined && {
        notes: input.notes?.trim() ? input.notes.trim().slice(0, SET_NOTES_MAX) : null,
      }),
    },
    permissions: setPermissions({ athleteId: actor.userId }),
  });
}

export interface AttachVideoInput {
  rowId: string;
  /** The storage file id, or null to detach a clip that was removed. */
  videoFileId: string | null;
  /**
   * The clip's poster (F12, schema v17), or null when there is none: a frame
   * grab the phone could not make, or a detach. Optional so an op queued
   * before v17 still runs -- and absent is written as null too, never left
   * alone, because a replaced clip must not keep the previous clip's poster.
   * A poster id that is not this clip's own (`posterIdFor`) is refused here,
   * so the app never writes a row a reader would distrust.
   */
  videoPosterId?: string | null;
}

/**
 * Records the clip on the set it belongs to.
 *
 * Separate from `updateSet` on purpose. That one demands load, reps, RPE and
 * the warm-up flag together so e1RM cannot go stale, which is right for an
 * edit and wrong here: a video changes nothing about what the athlete lifted,
 * and making the caller restate four numbers to attach a clip invites it to
 * restate them wrongly.
 *
 * The upload itself is not a queued write -- it is a large binary transfer
 * that either finishes or does not. This is the small durable fact that
 * follows it, and it goes through the queue like every other row mutation so a
 * clip that uploaded on gym wifi is not lost to a dropped response.
 */
export async function attachVideo(deps: WriteDeps, actor: Actor, input: AttachVideoInput) {
  const poster = input.videoPosterId ?? null;
  if (poster !== null && (input.videoFileId === null || poster !== posterIdFor(input.videoFileId))) {
    throw new Error(`attachVideo: ${poster} is not the poster of clip ${input.videoFileId}`);
  }
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "sets",
    rowId: input.rowId,
    // Null rather than undefined when detaching: undefined would leave the old
    // id in place, pointing at a file that has been deleted. The poster moves
    // with the clip for the same reason.
    data: { video_file_id: input.videoFileId, video_poster_id: poster },
    permissions: setPermissions({ athleteId: actor.userId }),
  });
}

/* -------------------------------------------------------------------------
 * Set reviews
 * ---------------------------------------------------------------------- */

export interface MarkReviewedInput {
  athleteId: string;
  setId: string;
  /**
   * The clip being cleared: the set's `video_file_id` as the coach watched it
   * (v18). A review counts only while the set still carries this file, so a
   * replaced clip comes back to the queue (lib/review/queue.ts
   * `stillReviewed`).
   */
  videoFileId: string;
}

/**
 * Records that this coach has cleared this clip.
 *
 * The id is derived from the coach and the set rather than generated, which is
 * what makes clearing idempotent: a double tap on "Skip", or a request the
 * browser retried, writes the same row twice and the unique index makes the
 * second one a no-op rather than a duplicate the queue then has to dedupe.
 *
 * Because the id names the set and not the clip, clearing a REPLACED clip
 * meets the row left by the old one (v18). That 409 is answered by moving the
 * row onto the new clip -- `video_file_id` and `reviewed_at` only, no
 * permissions, so the stamp the coach wrote the first time stays exactly as
 * it was and `validate-row` has nothing to object to. Any other refusal is
 * thrown as before.
 *
 * The actor is the COACH here, not the athlete -- the one place in this file
 * where that is true. A review is the coach's record of their own work, and
 * the athlete it concerns neither writes it nor can.
 */
export async function markSetReviewed(deps: WriteDeps, actor: Actor, input: MarkReviewedInput) {
  if (!input.videoFileId) throw new Error("markSetReviewed: videoFileId is required");
  const reviewId = `${actor.userId}_${input.setId}`;
  const reviewedAt = iso(deps.now());
  try {
    return await deps.writer.createRow({
      databaseId: deps.databaseId,
      tableId: "set_reviews",
      rowId: reviewId,
      data: {
        coach_id: actor.userId,
        athlete_id: input.athleteId,
        set_id: input.setId,
        reviewed_at: reviewedAt,
        client_review_id: reviewId,
        video_file_id: input.videoFileId,
      },
      permissions: reviewPermissions({ athleteId: input.athleteId, coachId: actor.userId }),
    });
  } catch (error) {
    if ((error as { code?: number } | null)?.code !== 409) throw error;
    return deps.writer.updateRow({
      databaseId: deps.databaseId,
      tableId: "set_reviews",
      rowId: reviewId,
      data: { video_file_id: input.videoFileId, reviewed_at: reviewedAt },
    });
  }
}

/**
 * Puts a clip back in the queue.
 *
 * The undo for a mis-tapped Skip, and the only edit this table has. Deleting
 * the row rather than flagging it: a clip is either cleared or it is not, and
 * a tombstone would mean the queue query has to read and then discard rows
 * whose only purpose is to say they do not count.
 */
export async function unmarkSetReviewed(deps: WriteDeps, actor: Actor, setId: string) {
  return deps.writer.deleteRow({
    databaseId: deps.databaseId,
    tableId: "set_reviews",
    rowId: `${actor.userId}_${setId}`,
  });
}

/* -------------------------------------------------------------------------
 * Set comments
 * ---------------------------------------------------------------------- */

export interface PostCommentInput {
  /** Whose set it is. Not the author, even when the athlete is replying. */
  athleteId: string;
  setId: string;
  body: string;
  /** The comment being replied to, or null for the opening one. */
  parentId?: string | null;
  clientCommentId: string;
}

/**
 * Says something about a set.
 *
 * Written by either party -- the coach opens the thread, the athlete replies --
 * and stamped by whoever called it. `athleteId` names whose set is under
 * discussion and is never the author on a coach's comment, which is the one
 * place those two ids come apart in this file.
 *
 * The client id is the idempotency key, generated where the comment is typed
 * so a retried request cannot post the same correction twice. A coach whose
 * feedback appears twice looks careless to the person being coached.
 */
export async function postComment(deps: WriteDeps, actor: Actor, input: PostCommentInput) {
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "set_comments",
    rowId: input.clientCommentId,
    data: {
      set_id: input.setId,
      athlete_id: input.athleteId,
      author_id: actor.userId,
      body: input.body,
      parent_id: input.parentId ?? null,
      created_at: iso(deps.now()),
      client_comment_id: input.clientCommentId,
    },
    permissions: commentPermissions({ athleteId: input.athleteId, authorId: actor.userId }),
  });
}

/**
 * Removes a comment.
 *
 * Only the author can, and that is enforced by Appwrite rather than here: the
 * row carries a delete for its author alone. A coach cannot withdraw an
 * athlete's reply and an athlete cannot withdraw a coach's correction.
 *
 * Its reactions (F25) go too, but not from here. They were written by the
 * other party and only they may delete them, so this session cannot; the
 * validate-row Function hears the comment's delete and removes them with its
 * key (provenance.ts, `cascadeFor`). Until it has, no reader shows them: a
 * reaction whose comment is not in the thread is dropped on read.
 */
export async function deleteComment(deps: WriteDeps, _actor: Actor, rowId: string) {
  return deps.writer.deleteRow({
    databaseId: deps.databaseId,
    tableId: "set_comments",
    rowId,
  });
}

/* -------------------------------------------------------------------------
 * Comment reactions (F25, schema v23)
 * ---------------------------------------------------------------------- */

/**
 * The write boundary for a reaction, in Zod because the emoji is the one
 * field here whose allowed values are a product decision rather than a type:
 * six, in Joey's order, and anything else refused before a request is made.
 * validate-row refuses the same values after the fact (provenance.ts,
 * `contentProblem`), for a session that skips this file.
 *
 * Ids are bounded at Appwrite's 36 so a malformed one fails here with a
 * message, not at the database as a 400 the store cannot tell from a network
 * blip.
 */
const appwriteId = z.string().min(1).max(36);
const reactionEmoji = z.enum(REACTION_EMOJIS);

const ReactInput = z.object({
  commentId: appwriteId,
  /** Who wrote the message. Needed to refuse a reaction to your own. */
  commentAuthorId: appwriteId,
  setId: appwriteId,
  athleteId: appwriteId,
  emoji: reactionEmoji,
  clientReactionId: appwriteId,
});
export type ReactToCommentInput = z.input<typeof ReactInput>;

const ChangeReactionInput = z.object({
  rowId: appwriteId,
  /** Whose set, for the stamp. Re-stamped on update like every other table. */
  athleteId: appwriteId,
  emoji: reactionEmoji,
});
export type ChangeReactionInput = z.input<typeof ChangeReactionInput>;

/**
 * The refusal for reacting to your own message. A string, like
 * SET_HAS_COACH_COMMENTS, so a caller can recognise it without a class.
 */
export const OWN_MESSAGE = "reaction-on-own-message";

/**
 * Puts one of the six on somebody else's message.
 *
 * Refuses the actor's own message here, because the row cannot: Appwrite has
 * no constraint across two tables, and validate-row sees only the reaction.
 * Readers drop one anyway (lib/review/reactions.ts), so this is what stops
 * the app writing a row nobody will ever be shown, not the only defence.
 *
 * The client id is the row id and the idempotency key, as on a comment. One
 * reaction per person per message is the unique index on (comment_id,
 * author_id); a second create from another tab is a 409, which the store
 * answers by finding the row that won and changing it (changeReaction).
 */
export async function reactToComment(deps: WriteDeps, actor: Actor, raw: ReactToCommentInput) {
  const input = ReactInput.parse(raw);
  if (input.commentAuthorId === actor.userId) {
    const refusal = new Error(OWN_MESSAGE) as Error & { code: number };
    refusal.code = 400;
    throw refusal;
  }
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "comment_reactions",
    rowId: input.clientReactionId,
    data: {
      comment_id: input.commentId,
      set_id: input.setId,
      athlete_id: input.athleteId,
      author_id: actor.userId,
      emoji: input.emoji,
      created_at: iso(deps.now()),
      client_reaction_id: input.clientReactionId,
    },
    permissions: reactionPermissions({ athleteId: input.athleteId, authorId: actor.userId }),
  });
}

/**
 * Swaps the emoji on the actor's own reaction: tapping 🔥 where 👍 was.
 *
 * An update of the same row rather than a delete and a create, so there is
 * never a moment with two reactions -- or none -- from one person, and the
 * unique index never has to arbitrate. Only the emoji moves. `created_at`
 * stays when it was first said, and nothing about who or what it is on can be
 * changed here: re-pointing a reaction at another message is not an edit
 * this product has.
 */
export async function changeReaction(deps: WriteDeps, actor: Actor, raw: ChangeReactionInput) {
  const input = ChangeReactionInput.parse(raw);
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "comment_reactions",
    rowId: input.rowId,
    data: { emoji: input.emoji },
    permissions: reactionPermissions({ athleteId: input.athleteId, authorId: actor.userId }),
  });
}

/**
 * Takes a reaction back: tapping the one you already left.
 *
 * Only its author can, enforced by Appwrite rather than here -- the row
 * carries a delete for its author alone, as a comment does.
 */
export async function removeReaction(deps: WriteDeps, _actor: Actor, rowId: string) {
  return deps.writer.deleteRow({ databaseId: deps.databaseId, tableId: "comment_reactions", rowId });
}

/* -------------------------------------------------------------------------
 * Thread reads (F26, schema v24)
 * ---------------------------------------------------------------------- */

const MarkThreadReadInput = z.object({
  /** Whose set, denormalised so a reader can drop marks for an unlinked athlete. */
  athleteId: appwriteId,
  setId: appwriteId,
  /**
   * The server `$createdAt` of the newest comment the coach had on screen.
   * Appwrite writes offsets ("+00:00"), the browser writes "Z"; both are one
   * instant, and the row stores it the browser's way.
   */
  lastReadAt: z.iso.datetime({ offset: true }),
});
export type MarkThreadReadInput = z.input<typeof MarkThreadReadInput>;

/** `<coachId>_<setId>`: one mark per coach per thread, as `markSetReviewed` derives a review's. */
export const threadReadRowId = (coachId: string, setId: string) => `${coachId}_${setId}`;

/**
 * Records how far into a set's thread the coach has read: opening it in
 * Replies, in Athlete View's clip dialog or on the Review Queue.
 *
 * Created at an id derived from coach and set, and moved forward by an
 * update when the row is already there -- Appwrite has no upsert, and the
 * derived id is what makes the collision mean "already marked" rather than a
 * race to lose (the unique index on (coach_id, set_id) says the same in the
 * database). The 41-character id is the review's length, which
 * docs/review-queue.md records Appwrite accepting.
 *
 * Moves the watermark to whatever it is given, backwards included. The store
 * only calls this with a later one (lib/review/replies-store.ts), and a race
 * between the coach's phone and laptop can at worst set it back to a comment
 * he has also read, which re-lights nothing: unread is "athlete comments
 * after max(mark, his own last comment)" (lib/review/replies.ts), and the
 * newer device's mark lands a moment later anyway.
 *
 * Stamped for the coach alone (policy.ts `threadReadPermissions`), on update
 * as well as create, so an old row is restamped onto the current policy.
 */
export async function markThreadRead(deps: WriteDeps, actor: Actor, raw: MarkThreadReadInput) {
  const input = MarkThreadReadInput.parse(raw);
  const rowId = threadReadRowId(actor.userId, input.setId);
  const lastReadAt = new Date(input.lastReadAt).toISOString();
  const permissions = threadReadPermissions({ coachId: actor.userId });
  try {
    return await deps.writer.createRow({
      databaseId: deps.databaseId,
      tableId: "thread_reads",
      rowId,
      data: {
        coach_id: actor.userId,
        athlete_id: input.athleteId,
        set_id: input.setId,
        last_read_at: lastReadAt,
      },
      permissions,
    });
  } catch (error) {
    if ((error as { code?: number } | null)?.code !== 409) throw error;
    return deps.writer.updateRow({
      databaseId: deps.databaseId,
      tableId: "thread_reads",
      rowId,
      data: { last_read_at: lastReadAt },
      permissions,
    });
  }
}

/* -------------------------------------------------------------------------
 * Bodyweight
 * ---------------------------------------------------------------------- */

/** Appwrite ids allow a-z A-Z 0-9 . - _ up to 36 characters. */
const MAX_ROW_ID = 36;

/**
 * The id of one athlete's weigh-in on one day.
 *
 * Derived rather than generated, which is what makes "one entry per day" true
 * without a read-then-write: logging again on the same morning updates the row
 * that is already there, and the blueprint's whole flow is one tap on a pad
 * prefilled with yesterday's number.
 *
 * Guarded like `circleTeamId`, and for the same reason. Appwrite ids stop at
 * 36 characters; a generated user id is 20, which leaves room, but a custom one
 * would silently push this over and the failure would look like a rejected
 * weigh-in rather than a naming problem.
 */
export function bodyweightRowId(athleteId: string, measuredOn: string): string {
  if (!athleteId) throw new Error("bodyweightRowId: athleteId is required");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(measuredOn)) {
    throw new Error(`bodyweightRowId: measuredOn must be YYYY-MM-DD, got ${JSON.stringify(measuredOn)}`);
  }
  // The dashes go: they are the only characters here that buy nothing, and
  // dropping them is eight characters of headroom.
  const id = `${athleteId}_${measuredOn.replace(/-/g, "")}`;
  if (id.length > MAX_ROW_ID) {
    throw new Error(`bodyweightRowId: "${id}" exceeds Appwrite's ${MAX_ROW_ID}-character limit`);
  }
  return id;
}

export interface RecordBodyweightInput {
  weightKg: number;
  /** The day it refers to, YYYY-MM-DD. */
  measuredOn: string;
}

/**
 * Records a weigh-in, replacing today's if there is one.
 *
 * Created rather than upserted, with the caller falling back to an update on a
 * collision -- Appwrite has no upsert, and the row id makes the collision
 * meaningful rather than a race to lose.
 */
export async function recordBodyweight(
  deps: WriteDeps,
  actor: Actor,
  input: RecordBodyweightInput,
) {
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "bodyweight_entries",
    rowId: bodyweightRowId(actor.userId, input.measuredOn),
    data: {
      athlete_id: actor.userId,
      weight_kg: input.weightKg,
      measured_on: input.measuredOn,
      recorded_at: iso(deps.now()),
    },
    permissions: bodyweightPermissions({ athleteId: actor.userId }),
  });
}

/** Corrects a weigh-in already logged for that day. */
export async function reviseBodyweight(
  deps: WriteDeps,
  actor: Actor,
  input: RecordBodyweightInput,
) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "bodyweight_entries",
    rowId: bodyweightRowId(actor.userId, input.measuredOn),
    data: { weight_kg: input.weightKg, recorded_at: iso(deps.now()) },
    permissions: bodyweightPermissions({ athleteId: actor.userId }),
  });
}

/** Removes one. The undo for a fat-fingered number. */
export async function deleteBodyweight(deps: WriteDeps, actor: Actor, measuredOn: string) {
  return deps.writer.deleteRow({
    databaseId: deps.databaseId,
    tableId: "bodyweight_entries",
    rowId: bodyweightRowId(actor.userId, measuredOn),
  });
}

/* -------------------------------------------------------------------------
 * Sick days (F31, schema v27)
 * ---------------------------------------------------------------------- */

const CallInSickInput = z.object({
  /**
   * Generated on the device and used as the row id as well, so a queued
   * write is idempotent on retry: the second attempt is the same row, and a
   * 409 means the first one landed (lib/offline/queue.ts, `classify`). `sk-`
   * plus Appwrite's 20 unique characters is 23, a legal id.
   */
  sickId: appwriteId,
  /** The athlete's own calendar days, YYYY-MM-DD, both included. */
  startsOn: z.string().refine(isDayKey, "startsOn must be a YYYY-MM-DD day"),
  endsOn: z.string().refine(isDayKey, "endsOn must be a YYYY-MM-DD day"),
  /** Cut to the column and trimmed rather than refused: a note is not worth losing a call-in over. */
  note: z.string().max(10_000).nullish(),
});
export type CallInSickInput = z.input<typeof CallInSickInput>;

/**
 * An athlete calls in sick for a day or a run of days.
 *
 * The range is checked here with the one rule the readers and validate-row
 * share (`sickRangeProblem`), so a row any of them would refuse never gets
 * written. Stamped by `sickDayPermissions`: the athlete and their circle read
 * it, the athlete alone changes it.
 *
 * Created at the client's own id, with no read first and no upsert: a retry
 * is the same row, and two calls in for overlapping days are simply two rows
 * whose union is what "sick" means (lib/sick/sick.ts). Nothing here writes a
 * session, a program day or a prescription: calling in sick pauses and moves
 * nothing, it only changes how a missed day reads.
 */
export async function callInSick(deps: WriteDeps, actor: Actor, raw: CallInSickInput) {
  const input = CallInSickInput.parse(raw);
  const problem = sickRangeProblem(input.startsOn, input.endsOn);
  if (problem) throw new Error(`callInSick: ${problem}`);
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "sick_days",
    rowId: input.sickId,
    data: {
      athlete_id: actor.userId,
      starts_on: input.startsOn,
      ends_on: input.endsOn,
      note: normaliseSickNote(input.note),
      created_at: iso(deps.now()),
      client_sick_id: input.sickId,
    },
    permissions: sickDayPermissions({ athleteId: actor.userId }),
  });
}

const EndSickInput = z.object({
  sickId: appwriteId,
  /** The last day still sick, which must not be before the call-in began. Null cancels it outright. */
  endsOn: z.string().refine(isDayKey, "endsOn must be a YYYY-MM-DD day").nullable(),
});
export type EndSickInput = z.input<typeof EndSickInput>;

/**
 * "I'm better", or "I was never going to be": the athlete ends a call-in.
 *
 * Two shapes. A call-in that began before today is shortened to end
 * yesterday, so the days already spent sick stay a record (and stay skipped
 * rather than missed); one that has not begun, or began today, is deleted,
 * because there is nothing left of it to keep. Which one is the caller's to
 * decide (`planEnd`, lib/sick/sick.ts), from the athlete's own today, which
 * this helper has no way to know.
 *
 * The shortened row is restamped like every other update. `endsOn` is
 * checked against nothing here -- the helper has no read -- so the rule that
 * it must not precede `starts_on` is `planEnd`'s, and validate-row's
 * `sickRangeProblem` is the backstop for a write that skipped it.
 */
export async function endSick(deps: WriteDeps, actor: Actor, raw: EndSickInput) {
  const input = EndSickInput.parse(raw);
  if (input.endsOn === null) {
    return deps.writer.deleteRow({ databaseId: deps.databaseId, tableId: "sick_days", rowId: input.sickId });
  }
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "sick_days",
    rowId: input.sickId,
    data: { ends_on: input.endsOn },
    permissions: sickDayPermissions({ athleteId: actor.userId }),
  });
}

/**
 * The refusal a delete gets when somebody else has already spoken about the set.
 *
 * A string rather than an error class because it has to survive being written
 * into IndexedDB as a queued op's `permanentError` and read back after a reload.
 */
export const SET_HAS_COACH_COMMENTS = "set-has-coach-comments";

export interface DeleteSetGuard {
  /**
   * Whether anyone other than the athlete has commented on this set.
   *
   * Injected because this file writes and does not read. Omitted only by
   * callers that are not the athlete -- the e2e teardown, the admin scripts.
   */
  othersCommented: () => Promise<boolean>;
}

/**
 * Removes a set the athlete logged by mistake.
 *
 * Refused when a coach has already commented on it. Those comments are the
 * coach's record of their own practice, the athlete cannot delete them (the
 * row grants delete to its author alone), and a thread whose set has gone
 * shows the coach a correction about nothing -- no load, no reps, no clip.
 * A wrongly entered number on a commented set is a correction for History,
 * which keeps the thread attached; see docs/offline.md.
 *
 * The check is a read immediately before the delete, not a transaction.
 * Appwrite has none; the window is one round trip, and a comment written
 * inside it is left orphaned rather than lost -- comment threading already
 * promotes an orphan instead of dropping it.
 *
 * The caller refreshes the rollup afterwards, as with updateSet.
 */
export async function deleteSet(deps: WriteDeps, _actor: Actor, rowId: string, guard?: DeleteSetGuard) {
  if (guard && (await guard.othersCommented())) {
    // 412, not 409: a 409 is read by the queue as "already done". This is a
    // request that will never succeed as long as the thread exists, which the
    // queue files as permanent and keeps as evidence.
    const refusal = new Error(SET_HAS_COACH_COMMENTS) as Error & { code: number };
    refusal.code = 412;
    throw refusal;
  }
  return deps.writer.deleteRow({ databaseId: deps.databaseId, tableId: "sets", rowId });
}

/* -------------------------------------------------------------------------
 * Server-only writes
 *
 * These run inside an Appwrite Function with an API key, which bypasses
 * permissions entirely. They still route through here so the stamped
 * permissions come from the same policy as everything else.
 * ---------------------------------------------------------------------- */

export interface UpsertRollupInput {
  athleteId: string;
  exerciseId: string;
  weekStart: Date;
  setCount: number;
  volumeReps: number;
  tonnageKg: number;
  bestE1rmKg?: number | null;
  bestSingleKg?: number | null;
  bestSingleReps?: number | null;
  bestReps?: number | null;
  bestRepsLoadKg?: number | null;
  /** Supplied when updating an existing rollup rather than creating one. */
  rowId?: string;
}

export async function writeRollup(deps: WriteDeps, input: UpsertRollupInput) {
  const data = {
    athlete_id: input.athleteId,
    exercise_id: input.exerciseId,
    week_start: iso(input.weekStart),
    set_count: input.setCount,
    volume_reps: input.volumeReps,
    tonnage_kg: input.tonnageKg,
    // Null, never undefined. An update ignores an undefined field, so a week
    // that lost the only set carrying an e1RM -- deleted, or edited to "Not
    // sure" -- would keep reporting the estimate of a set that no longer
    // exists. Lift Detail's best, the estimated reference max and DOTS all
    // read this column; null is what clears it.
    best_e1rm_kg: input.bestE1rmKg ?? null,
    best_single_kg: input.bestSingleKg ?? null,
    best_single_reps: input.bestSingleReps ?? null,
    best_reps: input.bestReps ?? null,
    best_reps_load_kg: input.bestRepsLoadKg ?? null,
    rebuilt_at: iso(deps.now()),
  };
  const permissions = rollupPermissions({ athleteId: input.athleteId });

  if (input.rowId) {
    return deps.writer.updateRow({
      databaseId: deps.databaseId,
      tableId: "stats_rollups",
      rowId: input.rowId,
      data,
      permissions,
    });
  }
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "stats_rollups",
    rowId: deps.newId(),
    data,
    permissions,
  });
}

/* -------------------------------------------------------------------------
 * Reference maxes
 * ---------------------------------------------------------------------- */

export interface CreateReferenceMaxInput {
  athleteId: string;
  exerciseId: string;
  kind: "tested" | "training";
  valueKg: number;
  /**
   * The date the number applies from, which is not the date it was typed --
   * a coach entering Monday's test on Wednesday means Monday. Defaults to now.
   */
  effectiveFrom?: Date;
  /**
   * v33: the athlete's own unproven word, written at onboarding. Only ever
   * sent for a self-reported row, so a coach's write is byte-identical to what
   * it was before the column existed and works before it is applied.
   */
  source?: "self_reported";
}

/**
 * Records what a percentage is a percentage OF.
 *
 * Append-only: there is no updateReferenceMax, and the policy stamps no update
 * permission. A new number is a new row with a new effective date, so a block
 * written in August still resolves to the max it was written against.
 *
 * The coach is this table's author, which is the one place the product's usual
 * rule inverts -- but the write still runs with the API key, not from their
 * browser. Appwrite can police who reads a row and not what the row claims, so
 * a client able to create one could create it carrying somebody else's
 * `athlete_id`. reference-max-admin.ts is the only caller, and it checks the
 * caller is the athlete or actively coaches them. `recorded_by` keeps who
 * decided the number auditable afterwards.
 *
 * Note there is no "estimated" kind. That one is the best e1RM already sitting
 * in stats_rollups, and storing a second copy would give the rollup rebuild
 * script only half the data to repair.
 */
export async function createReferenceMax(
  deps: WriteDeps,
  actor: Actor,
  input: CreateReferenceMaxInput,
) {
  const now = deps.now();
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "reference_maxes",
    rowId: deps.newId(),
    data: {
      athlete_id: input.athleteId,
      exercise_id: input.exerciseId,
      kind: input.kind,
      value_kg: input.valueKg,
      effective_from: iso(input.effectiveFrom ?? now),
      recorded_by: actor.userId,
      created_at: iso(now),
      ...(input.source ? { source: input.source } : {}),
    },
    permissions: referenceMaxPermissions({ athleteId: input.athleteId }),
  });
}

/**
 * The undo for a typo. Deleting the row that was wrong is the only edit.
 *
 * Takes no actor on purpose: there is no permission check to make here that
 * would mean anything, because this runs with the API key and bypasses row
 * permissions entirely. The check that decides it lives in
 * reference-max-admin.ts, which reads the row to find whose it is.
 */
export async function deleteReferenceMax(deps: WriteDeps, rowId: string) {
  return deps.writer.deleteRow({
    databaseId: deps.databaseId,
    tableId: "reference_maxes",
    rowId,
  });
}

export interface CreateInviteCodeInput {
  /** The code itself, which is also the row id. Generated by the caller. */
  code: string;
  coachId: string;
}

/**
 * Writes a coach's invite code.
 *
 * The code is the row id, so Appwrite's primary key is what enforces
 * uniqueness -- and that inverts the rule this codebase otherwise runs on. A
 * 409 everywhere else means a queued write already landed and is success; here
 * it means the code is taken, and the caller must generate another and try
 * again. See appwrite/documents/invite-admin.ts, which is the only caller.
 */
export async function createInviteCode(deps: WriteDeps, input: CreateInviteCodeInput) {
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "invite_codes",
    rowId: input.code,
    data: {
      coach_id: input.coachId,
      created_at: iso(deps.now()),
    },
    permissions: invitePermissions({ coachId: input.coachId }),
  });
}

/* -------------------------------------------------------------------------
 * Early-access codes (schema v29)
 *
 * Server-only, and server-only harder than invite codes: no row grants anyone
 * a read. Every function here runs with the API key, from
 * appwrite/documents/access-code-admin.ts, which is the only caller. The
 * signup route and the tailnet dashboard reach these only through it.
 * ---------------------------------------------------------------------- */

/** The writer the claim needs: rows, plus the atomic counter. */
export interface CounterWriteDeps extends WriteDeps {
  writer: RowWriter & CounterWriter;
}

export interface CreateAccessCodeInput {
  /** The code itself, which is also the row id. Generated by the caller. */
  code: string;
  /** The coach a claiming athlete is linked to, or null for a code that links nobody. */
  coachId: string | null;
  /** The issuer's note. Already normalised by the caller. */
  label: string | null;
  expiresAt: Date;
}

/**
 * Writes a new, unclaimed code.
 *
 * As with invite codes, a 409 here is NOT success: the code is the row id, so
 * a conflict means it is taken and the caller generates another. Optional
 * columns are left out rather than written as null, so the row Appwrite stores
 * is exactly what was asked for.
 */
export async function createAccessCode(deps: WriteDeps, input: CreateAccessCodeInput) {
  if (!(input.expiresAt.getTime() > deps.now().getTime())) {
    // A code that is born expired is a bug in the caller, never a request.
    throw new Error("createAccessCode: expiresAt must be in the future");
  }
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "access_codes",
    rowId: input.code,
    data: {
      ...(input.coachId !== null && { coach_id: input.coachId }),
      ...(input.label !== null && { label: input.label }),
      created_at: iso(deps.now()),
      expires_at: iso(input.expiresAt),
      status: "active",
      uses: 0,
    },
    permissions: accessCodePermissions(),
  });
}

/**
 * Marks a code revoked. The status and nothing else: whether it may be revoked
 * (not once claimed) is access-code-admin.ts's decision, made against a fresh
 * read, because this function cannot see the row.
 */
export async function setAccessCodeRevoked(deps: WriteDeps, code: string) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "access_codes",
    rowId: code,
    data: { status: "revoked" },
    permissions: accessCodePermissions(),
  });
}

/**
 * The claim itself: `uses` from 0 to 1, atomically, and refused by the
 * database if it is already 1.
 *
 * `max: 1` is what makes this race-safe. Two requests with the same code both
 * read `uses = 0`, both pass every check in the admin module, and both reach
 * here; the database applies the increments one after the other and the
 * second would take the value to 2, which it refuses. Without the bound the
 * second would succeed and one code would open two accounts. The column's own
 * max of 1 is the backstop if this call ever loses the argument.
 *
 * Throws on a refused claim; access-code-admin.ts decides which errors mean
 * "lost the race" and which mean "something is broken".
 */
export async function claimAccessCodeUse(deps: CounterWriteDeps, code: string) {
  return deps.writer.incrementRowColumn({
    databaseId: deps.databaseId,
    tableId: "access_codes",
    rowId: code,
    column: "uses",
    value: 1,
    max: 1,
  });
}

/**
 * The compensating write for a claim whose account was never created: `uses`
 * back to 0, never below it.
 *
 * Only ever for an UNRECORDED claim (no claimed_by). Releasing a recorded one
 * would hand a spent code to a second person; access-code-admin.ts checks the
 * row before calling this.
 */
export async function releaseAccessCodeUse(deps: CounterWriteDeps, code: string) {
  return deps.writer.decrementRowColumn({
    databaseId: deps.databaseId,
    tableId: "access_codes",
    rowId: code,
    column: "uses",
    value: 1,
    min: 0,
  });
}

/** Who spent a claimed code, and when. The second step, after the account exists. */
export async function recordAccessCodeClaimant(deps: WriteDeps, input: { code: string; userId: string }) {
  if (!input.userId) throw new Error("recordAccessCodeClaimant: userId is required");
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "access_codes",
    rowId: input.code,
    data: { claimed_by: input.userId, claimed_at: iso(deps.now()) },
    permissions: accessCodePermissions(),
  });
}

export interface CreateLinkInput {
  coachId: string;
  athleteId: string;
}

/**
 * Links a coach to an athlete. The caller is responsible for adding the coach
 * to the athlete's circle team in the same Function -- the link row records the
 * fact, the membership is what Appwrite enforces. `circleTeamId` is exported
 * here so that call site cannot invent its own naming.
 */
export async function createCoachLink(deps: WriteDeps, input: CreateLinkInput) {
  if (input.coachId === input.athleteId) {
    throw new Error("createCoachLink: a coach cannot be linked to themselves");
  }
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "coach_athlete_links",
    rowId: deps.newId(),
    data: {
      coach_id: input.coachId,
      athlete_id: input.athleteId,
      status: "active",
      linked_at: iso(deps.now()),
    },
    permissions: linkPermissions(input),
  });
}

/**
 * Brings a revoked link back, reusing its row.
 *
 * The unique index on (coach_id, athlete_id) means a pair that was linked once
 * cannot be created again, so this is the only shape Appwrite accepts for a
 * coach returning to an athlete they used to coach.
 *
 * `revoked_at` is cleared rather than left beside an active status: a row that
 * says active and carries a revocation date is a row nobody can read with
 * confidence, and this table is the one the whole permission model trusts.
 */
export async function reactivateCoachLink(
  deps: WriteDeps,
  input: CreateLinkInput & { rowId: string },
) {
  if (input.coachId === input.athleteId) {
    throw new Error("reactivateCoachLink: a coach cannot be linked to themselves");
  }
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "coach_athlete_links",
    rowId: input.rowId,
    data: { status: "active", linked_at: iso(deps.now()), revoked_at: null },
    // Re-stamped rather than trusting what the row carried: a permission set
    // written once is a permission set that drifts when the policy changes.
    permissions: linkPermissions(input),
  });
}

export async function revokeCoachLink(
  deps: WriteDeps,
  input: CreateLinkInput & { rowId: string },
) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "coach_athlete_links",
    rowId: input.rowId,
    data: { status: "revoked", revoked_at: iso(deps.now()) },
    permissions: linkPermissions(input),
  });
}

/**
 * Order 28: the coach's switch for whether this athlete sees next-set load
 * suggestions.
 *
 * Writes the one column and nothing else, so it can never move a link's status
 * or dates -- the fields the whole permission model trusts. Permissions are
 * re-stamped from the policy rather than trusted from the row, as every other
 * link write does: still read for the two parties, write for nobody.
 *
 * Runs with the API key. suggestion-mode-admin.ts is the only caller, and it
 * has already checked the caller is the coach on an ACTIVE link -- never the
 * athlete, whose screen this controls.
 */
export async function setLinkSuggestionMode(
  deps: WriteDeps,
  input: CreateLinkInput & { rowId: string; mode: SuggestionMode },
) {
  if (!isSuggestionMode(input.mode)) {
    throw new Error(`setLinkSuggestionMode: unknown mode ${JSON.stringify(input.mode)}`);
  }
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "coach_athlete_links",
    rowId: input.rowId,
    data: { suggestions_mode: input.mode },
    permissions: linkPermissions(input),
  });
}

/* -------------------------------------------------------------------------
 * Push subscriptions (F27)
 *
 * Server-only, like reference maxes: every function here runs with the API
 * key, behind /api/push or inside the notify Function. The user is always the
 * caller the route resolved from the JWT, never an id from a request body.
 * ---------------------------------------------------------------------- */

export interface SavePushSubscriptionInput {
  /** Derived from the endpoint (push-admin.ts), so one device is one row. */
  rowId: string;
  endpoint: string;
  endpointHash: string;
  p256dh: string;
  auth: string;
  label: string | null;
  prefs: PushPrefs;
}

function pushData(input: SavePushSubscriptionInput) {
  if (!isPushEndpoint(input.endpoint)) throw new Error("push subscription: endpoint is not a known push service");
  if (!isP256dh(input.p256dh) || !isPushAuth(input.auth)) throw new Error("push subscription: malformed keys");
  if (!/^[a-f0-9]{64}$/.test(input.endpointHash)) throw new Error("push subscription: endpointHash must be sha256 hex");
  return {
    endpoint: input.endpoint,
    endpoint_hash: input.endpointHash,
    p256dh: input.p256dh,
    auth: input.auth,
    label: input.label ? input.label.slice(0, PUSH_LABEL_MAX) : null,
    notify_clips: input.prefs.clips,
    notify_replies: input.prefs.replies,
  };
}

export async function createPushSubscription(deps: WriteDeps, actor: Actor, input: SavePushSubscriptionInput) {
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: PUSH_TABLE,
    rowId: input.rowId,
    data: { user_id: actor.userId, ...pushData(input), created_at: iso(deps.now()) },
    permissions: pushSubscriptionPermissions({ userId: actor.userId }),
  });
}

/** The same device subscribing again: fresh keys, same row. Re-stamped, so the owner cannot drift. */
export async function updatePushSubscription(deps: WriteDeps, actor: Actor, input: SavePushSubscriptionInput) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: PUSH_TABLE,
    rowId: input.rowId,
    data: { user_id: actor.userId, ...pushData(input) },
    permissions: pushSubscriptionPermissions({ userId: actor.userId }),
  });
}

export async function setPushPrefs(deps: WriteDeps, actor: Actor, input: { rowId: string; prefs: PushPrefs }) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: PUSH_TABLE,
    rowId: input.rowId,
    data: { notify_clips: input.prefs.clips === true, notify_replies: input.prefs.replies === true },
    permissions: pushSubscriptionPermissions({ userId: actor.userId }),
  });
}

/** The push service took a message for this device. */
export async function markPushDelivered(deps: WriteDeps, input: { rowId: string; userId: string }) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: PUSH_TABLE,
    rowId: input.rowId,
    data: { last_success_at: iso(deps.now()) },
    permissions: pushSubscriptionPermissions({ userId: input.userId }),
  });
}

/**
 * Gone: the owner turned the device off, signed out on it, or the push
 * service answered 404/410 (the browser dropped the subscription).
 */
export async function deletePushSubscription(deps: WriteDeps, rowId: string) {
  return deps.writer.deleteRow({ databaseId: deps.databaseId, tableId: PUSH_TABLE, rowId });
}

/* -------------------------------------------------------------------------
 * Read API tokens and their audit trail (F29)
 *
 * Server-only, like push subscriptions: every function here runs with the
 * API key, behind /api/tokens or /api/v1. The owner is always the caller the
 * route resolved from the JWT (minting) or from a verified token (the trail),
 * never an id from a request body. The rows carry no permissions at all
 * (policy.ts apiTokenPermissions), so the stamp is `[]`, passed explicitly.
 * ---------------------------------------------------------------------- */

export interface CreateApiTokenInput {
  rowId: string;
  /** sha256 hex of the token. The token itself never reaches this module. */
  tokenHash: string;
  label: string;
  expiresAt: Date;
}

export async function createApiToken(deps: WriteDeps, actor: Actor, input: CreateApiTokenInput) {
  if (!isSha256Hex(input.tokenHash)) throw new Error("api token: tokenHash must be sha256 hex");
  const label = normaliseTokenLabel(input.label);
  if (!label) throw new Error("api token: a label is required");
  const now = deps.now();
  if (!(input.expiresAt.getTime() > now.getTime())) throw new Error("api token: expiry must be in the future");
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: API_TOKENS_TABLE,
    rowId: input.rowId,
    data: {
      owner_id: actor.userId,
      token_hash: input.tokenHash,
      label,
      scope: API_SCOPE,
      created_at: iso(now),
      expires_at: iso(input.expiresAt),
      last_used_at: null,
      revoked_at: null,
    },
    permissions: apiTokenPermissions({ ownerId: actor.userId }),
  });
}

/** Revoked for good. The route checks the caller owns it first. */
export async function revokeApiToken(deps: WriteDeps, actor: Actor, input: { rowId: string }) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: API_TOKENS_TABLE,
    rowId: input.rowId,
    data: { revoked_at: iso(deps.now()) },
    permissions: apiTokenPermissions({ ownerId: actor.userId }),
  });
}

/** The token was just used. Shown on Connections as "last used". */
export async function touchApiToken(deps: WriteDeps, input: { rowId: string; ownerId: string }) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: API_TOKENS_TABLE,
    rowId: input.rowId,
    data: { last_used_at: iso(deps.now()) },
    permissions: apiTokenPermissions({ ownerId: input.ownerId }),
  });
}

export interface RecordApiRequestInput {
  tokenId: string;
  ownerId: string;
  method: string;
  /** Already reduced to the path and the allowed parameters by the route. */
  path: string;
  status: number;
}

/** One line of the audit trail. Created, never updated. */
export async function recordApiRequest(deps: WriteDeps, input: RecordApiRequestInput) {
  if (!Number.isInteger(input.status) || input.status < 100 || input.status > 599) {
    throw new Error("api request: status must be an HTTP status");
  }
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: API_REQUESTS_TABLE,
    rowId: deps.newId(),
    data: {
      token_id: input.tokenId,
      owner_id: input.ownerId,
      method: input.method.toUpperCase().slice(0, 8),
      path: input.path.slice(0, API_PATH_MAX),
      status: input.status,
      at: iso(deps.now()),
    },
    permissions: apiRequestPermissions({ ownerId: input.ownerId }),
  });
}

/* -------------------------------------------------------------------------
 * Consent evidence (schema v28)
 *
 * Server-only and append-only: this is the one function that writes the
 * table, it only ever creates, and it runs with the API key behind
 * /api/consent. The user is the caller the route resolved from the JWT. The
 * version must be the one in force today (lib/legal/versions.ts), and the
 * time is the server's: evidence whose date the browser chose is not evidence.
 * ---------------------------------------------------------------------- */

export interface RecordConsentInput {
  kind: ConsentKind;
  version: string;
  granted: boolean;
  source: ConsentSource;
}

export async function recordConsent(deps: WriteDeps, actor: Actor, input: RecordConsentInput) {
  if (!isConsentKind(input.kind)) throw new Error("consent: unknown kind");
  if (!isConsentSource(input.source)) throw new Error("consent: unknown source");
  if (input.version !== CURRENT_VERSIONS[input.kind]) throw new Error("consent: not the current version");
  if (typeof input.granted !== "boolean") throw new Error("consent: granted must be a boolean");
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: CONSENT_TABLE,
    rowId: deps.newId(),
    data: {
      user_id: actor.userId,
      kind: input.kind,
      version: input.version,
      granted: input.granted,
      source: input.source,
      accepted_at: iso(deps.now()),
    },
    permissions: consentPermissions({ userId: actor.userId }),
  });
}

/* -------------------------------------------------------------------------
 * Early-access requests (schema v32)
 *
 * Server-only, like access codes. Written by POST /api/request-access and the
 * tailnet dashboard through appwrite/documents/early-access-admin.ts, which is
 * the only caller. Nobody's session reads or writes the table.
 * ---------------------------------------------------------------------- */

export type EarlyAccessEmailStatus = "pending" | "sent" | "failed";

export interface CreateEarlyAccessInput {
  /** Derived from the address by earlyAccessRowId, so one address is one row. */
  rowId: string;
  /** Already normalised and validated by parseLead. */
  email: string;
  athletes: "1-5" | "6-15" | "16-30" | "30+" | null;
  source: string;
  /** The version id and words the form showed (lib/marketing/leads.ts). */
  consentVersion: string;
  consentText: string;
}

const EARLY_ACCESS_SOURCE = /^[a-z][a-z-]{0,23}$/;

/**
 * Stores a request. A 409 here is NOT a failure: the row id comes from the
 * address, so a conflict means this address has asked before, and the caller
 * reads the existing row instead (early-access-admin.ts). Optional columns are
 * left out rather than written as null, so the row is exactly what was asked
 * for. Both email states start as "pending"; they move only through
 * setEarlyAccessEmailState.
 */
export async function createEarlyAccessRequest(deps: WriteDeps, input: CreateEarlyAccessInput) {
  if (input.email.length === 0 || input.email.length > 254) throw new Error("createEarlyAccessRequest: bad email length");
  if (!EARLY_ACCESS_SOURCE.test(input.source)) throw new Error("createEarlyAccessRequest: bad source");
  if (input.consentVersion.length === 0 || input.consentVersion.length > 16) {
    throw new Error("createEarlyAccessRequest: bad consent version");
  }
  if (input.consentText.length === 0 || input.consentText.length > 300) {
    throw new Error("createEarlyAccessRequest: bad consent text");
  }
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: "early_access_requests",
    rowId: input.rowId,
    data: {
      email: input.email,
      ...(input.athletes !== null && { athletes: input.athletes }),
      source: input.source,
      created_at: iso(deps.now()),
      consent_version: input.consentVersion,
      consent_text: input.consentText,
      reply_status: "pending",
      notify_status: "pending",
      email_attempts: 0,
    },
    permissions: earlyAccessPermissions(),
  });
}

export interface EarlyAccessEmailPatch {
  reply?: EarlyAccessEmailStatus;
  notify?: EarlyAccessEmailStatus;
  /** A short class of the last failure, or null once nothing is failing. */
  error?: string | null;
  attempts?: number;
}

/**
 * Records where the two emails got to. A status moving to "sent" stamps its own
 * time. Only the columns named are touched.
 */
export async function setEarlyAccessEmailState(deps: WriteDeps, rowId: string, patch: EarlyAccessEmailPatch) {
  const at = iso(deps.now());
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: "early_access_requests",
    rowId,
    data: {
      ...(patch.reply !== undefined && { reply_status: patch.reply }),
      ...(patch.reply === "sent" && { reply_at: at }),
      ...(patch.notify !== undefined && { notify_status: patch.notify }),
      ...(patch.notify === "sent" && { notify_at: at }),
      ...(patch.error !== undefined && { email_error: patch.error === null ? null : patch.error.slice(0, 40) }),
      ...(patch.attempts !== undefined && { email_attempts: patch.attempts }),
    },
    permissions: earlyAccessPermissions(),
  });
}

/** Deletes a request: the erasure route for a person who asks to come off the list. */
export async function deleteEarlyAccessRequest(deps: WriteDeps, rowId: string) {
  return deps.writer.deleteRow({ databaseId: deps.databaseId, tableId: "early_access_requests", rowId });
}

/* -------------------------------------------------------------------------
 * Email preferences (schema v34)
 *
 * Server-only, like push subscriptions: every function here runs with the API
 * key, behind /api/email-prefs or the unsubscribe route. The user is the one
 * the route resolved from the JWT (or from a verified unsubscribe token),
 * never an id from a request body. The row id IS the user id, so one user is
 * one row, and every switch is written explicitly so a stored row never leans
 * on a column default.
 * ---------------------------------------------------------------------- */

export type EmailPrefsVia = "settings" | "link" | "admin";

function emailPrefsData(actor: Actor, prefs: EmailPrefs, via: EmailPrefsVia, now: Date) {
  return { user_id: actor.userId, ...emailPrefsColumns(prefs), updated_at: iso(now), updated_via: via };
}

export async function createEmailPrefs(deps: WriteDeps, actor: Actor, input: { prefs: EmailPrefs; via: EmailPrefsVia }) {
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: EMAIL_PREFS_TABLE,
    rowId: actor.userId,
    data: emailPrefsData(actor, input.prefs, input.via, deps.now()),
    permissions: emailPrefsPermissions({ userId: actor.userId }),
  });
}

/** Re-stamped on every write, so the owner cannot drift. */
export async function updateEmailPrefs(deps: WriteDeps, actor: Actor, input: { prefs: EmailPrefs; via: EmailPrefsVia }) {
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: EMAIL_PREFS_TABLE,
    rowId: actor.userId,
    data: emailPrefsData(actor, input.prefs, input.via, deps.now()),
    permissions: emailPrefsPermissions({ userId: actor.userId }),
  });
}

/* -------------------------------------------------------------------------
 * The email outbox (schema v34)
 *
 * Server-only in every direction: a producer (the notify Function, a route)
 * or the flusher, always with the API key. A row names a recipient by id,
 * never by address, and carries no name and no text, so there is nothing here
 * to leak. The stamp is empty (policy.ts emailOutboxPermissions).
 * ---------------------------------------------------------------------- */

export interface CreateEmailOutboxInput {
  /** From outboxRowId (lib/email/outbox-id.ts): deterministic, so a replay is a 409. */
  rowId: string;
  kind: OutboxKind;
  recipientId: string;
  subjectId: string;
  refId?: string | null;
  seq: number;
  dueAt: Date;
  since?: Date | null;
}

const idOk = (value: string) => value.length > 0 && value.length <= ID_MAX;

/**
 * Plans one email: a `pending` row, no attempts, due at `dueAt`. A create with
 * an id that already exists fails with 409, which the producer reads as
 * "already enqueued" and counts as success.
 */
export async function createEmailOutboxRow(deps: WriteDeps, input: CreateEmailOutboxInput) {
  if (!isOutboxKind(input.kind)) throw new Error("email outbox: unknown kind");
  if (!idOk(input.recipientId) || !idOk(input.subjectId) || (input.refId != null && !idOk(input.refId))) {
    throw new Error("email outbox: recipient, subject and ref must be ids of 1 to 36 characters");
  }
  if (!Number.isInteger(input.seq) || input.seq < 1) throw new Error("email outbox: seq starts at 1");
  if (!/^eo_[a-f0-9]{30}$/.test(input.rowId)) throw new Error("email outbox: rowId must come from outboxRowId");
  return deps.writer.createRow({
    databaseId: deps.databaseId,
    tableId: EMAIL_OUTBOX_TABLE,
    rowId: input.rowId,
    data: {
      kind: input.kind,
      recipient_id: input.recipientId,
      subject_id: input.subjectId,
      ...(input.refId != null && { ref_id: input.refId }),
      seq: input.seq,
      status: "pending",
      due_at: iso(input.dueAt),
      ...(input.since != null && { since: iso(input.since) }),
      attempts: 0,
    },
    permissions: emailOutboxPermissions(),
  });
}

/** What the flusher may change on an outbox row. Every field optional; `null` clears a datetime. */
export interface EmailOutboxPatch {
  status?: OutboxStatus;
  attempts?: number;
  dueAt?: Date;
  claimedAt?: Date | null;
  sentAt?: Date;
  /** `null` clears it (a retry reads its window afresh). */
  cutoff?: Date | null;
  skipReason?: SkipReason;
  providerId?: string | null;
}

/**
 * The flusher's only mutation of an outbox row (claim, release, finish). It
 * names the row by id, so it can change a row that exists and nothing else,
 * and it refuses a value the schema or the state machine would not allow: an
 * unknown status or reason, attempts beyond the cap. A provider id is cut to
 * its column. Re-stamps the empty permission set, like every server-only write.
 */
export async function updateEmailOutboxRow(deps: WriteDeps, rowId: string, patch: EmailOutboxPatch) {
  if (!/^eo_[a-f0-9]{30}$/.test(rowId)) throw new Error("email outbox: rowId must come from outboxRowId");
  if (patch.status !== undefined && !isOutboxStatus(patch.status)) throw new Error("email outbox: unknown status");
  if (patch.attempts !== undefined && !(Number.isInteger(patch.attempts) && patch.attempts >= 0 && patch.attempts <= MAX_ATTEMPTS)) {
    throw new Error("email outbox: attempts must be 0 to the cap");
  }
  if (patch.skipReason !== undefined && !(SKIP_REASONS as readonly string[]).includes(patch.skipReason)) throw new Error("email outbox: unknown skip reason");
  return deps.writer.updateRow({
    databaseId: deps.databaseId,
    tableId: EMAIL_OUTBOX_TABLE,
    rowId,
    data: {
      ...(patch.status !== undefined && { status: patch.status }),
      ...(patch.attempts !== undefined && { attempts: patch.attempts }),
      ...(patch.dueAt !== undefined && { due_at: iso(patch.dueAt) }),
      ...(patch.claimedAt !== undefined && { claimed_at: patch.claimedAt === null ? null : iso(patch.claimedAt) }),
      ...(patch.sentAt !== undefined && { sent_at: iso(patch.sentAt) }),
      ...(patch.cutoff !== undefined && { cutoff: patch.cutoff === null ? null : iso(patch.cutoff) }),
      ...(patch.skipReason !== undefined && { skip_reason: patch.skipReason }),
      ...(patch.providerId !== undefined && { provider_id: patch.providerId === null ? null : patch.providerId.slice(0, PROVIDER_ID_MAX) }),
    },
    permissions: emailOutboxPermissions(),
  });
}

/** The retention prune: a row that is over, after 90 days. Never a pending or sending one. */
export async function deleteEmailOutboxRow(deps: WriteDeps, rowId: string) {
  if (!/^eo_[a-f0-9]{30}$/.test(rowId)) throw new Error("email outbox: rowId must come from outboxRowId");
  return deps.writer.deleteRow({ databaseId: deps.databaseId, tableId: EMAIL_OUTBOX_TABLE, rowId });
}

export { circleTeamId };
