import type { Prescription, ProgramOpInput } from "./program";
import { formatPrescription, parsePrescription } from "./prescription";
import { isPrescribableRpe } from "@/lib/logging/set";

/**
 * One row per set in the program builder, with no new storage.
 *
 * A stored line is "Squat, 3 sets of 5 at 75%". The coach wants to SEE three
 * rows and give set 2 its own load, so the editor expands a line into set rows
 * and writes edits back into the forms the athlete side already reads:
 *
 *   - identical sets stay one compact line (`setCount` 3), exactly as before;
 *   - sets that differ become separate lines of the same exercise, adjacent in
 *     the day. `planDay` groups a day by exercise and `targetsFor` expands each
 *     line into its sets in order, so the logger and the percent and RPE
 *     suggestion paths see the same sets they always did.
 *
 * A run of adjacent lines of one exercise is a GROUP, drawn as one exercise
 * header (video, pause, backoff) over one row per set. Fields
 * that belong to the exercise rather than to a set live on the header and are
 * written to the right line when the group is saved:
 *
 *   warm-up   first line only: each line's warm-ups become blank rows in the
 *             logger, so repeating them would multiply them. In the builder a
 *             warm-up is a tagged row at the top of the exercise, and the
 *             count of them is all that is stored: a warm-up row has no reps,
 *             load or RPE of its own, because the logger never reads any
 *   pause     every line (it rides in each set's snapshot)
 *   video     every line (a flagged line asks for a clip on each of its sets)
 *   backoff   last line only: it runs after the line's own sets
 *
 * Pure. No client, no network.
 */

/** What one set row holds: the fields that can differ between sets. */
export interface SetSpec {
  reps: number | null;
  repMax: number | null;
  load: string | null;
  restSeconds: number | null;
  notes: string | null;
  referenceExerciseId: string | null;
}

/** What belongs to the exercise, shown once on the header row. */
export interface GroupHeader {
  warmupSets: number | null;
  pauseSeconds: number | null;
  videoRequired: boolean;
  backoff: string | null;
}

const clean = (text: string | null | undefined): string | null => text?.trim() || null;

export function specOf(line: Prescription): SetSpec {
  return {
    reps: line.reps,
    repMax: line.repMax,
    load: clean(line.load),
    restSeconds: line.restSeconds,
    notes: clean(line.notes),
    referenceExerciseId: line.referenceExerciseId ?? null,
  };
}

export const sameSet = (a: SetSpec, b: SetSpec): boolean =>
  a.reps === b.reps &&
  a.repMax === b.repMax &&
  clean(a.load) === clean(b.load) &&
  a.restSeconds === b.restSeconds &&
  clean(a.notes) === clean(b.notes) &&
  a.referenceExerciseId === b.referenceExerciseId;

/**
 * Splits a day's lines (in day order) into groups: runs of adjacent lines of
 * one exercise that the header can speak for.
 *
 * A line starts a new group when the one before it has a backoff (the rule
 * ends the exercise's block), when it carries its own warm-up, or when its
 * pause or video differs: the header could not show those without hiding
 * data. `startsGroup` lets the editor keep a just-added line apart.
 */
export function groupLines(
  lines: readonly Prescription[],
  startsGroup: (line: Prescription) => boolean = () => false,
): Prescription[][] {
  const groups: Prescription[][] = [];
  for (const line of lines) {
    const group = groups.at(-1);
    const prev = group?.at(-1);
    const joins =
      group &&
      prev &&
      prev.exerciseId === line.exerciseId &&
      !prev.backoff &&
      line.warmupSets == null &&
      (prev.pauseSeconds ?? null) === (line.pauseSeconds ?? null) &&
      Boolean(prev.videoRequired) === Boolean(line.videoRequired) &&
      !startsGroup(line);
    if (joins) group.push(line);
    else groups.push([line]);
  }
  return groups;
}

export function headerOf(group: readonly Prescription[]): GroupHeader {
  const first = group[0];
  return {
    warmupSets: first.warmupSets ?? null,
    pauseSeconds: first.pauseSeconds ?? null,
    videoRequired: Boolean(first.videoRequired),
    backoff: clean(group.at(-1)?.backoff),
  };
}

/** A set row and the stored line it lives in. */
export interface SetRow {
  line: Prescription;
  /** 0-based within the line. */
  indexInLine: number;
  /** 0-based within the group: the row's place, and the number the coach reads. */
  index: number;
  spec: SetSpec;
}

export function setRowsOf(group: readonly Prescription[]): SetRow[] {
  const rows: SetRow[] = [];
  for (const line of group) {
    const spec = specOf(line);
    for (let i = 0; i < line.setCount; i++) rows.push({ line, indexInLine: i, index: rows.length, spec });
  }
  return rows;
}

/** The sets after the row count changes to `count`: a new row copies the last, a shorter list drops from the end. */
export function resizeSets(sets: readonly SetSpec[], count: number): SetSpec[] {
  const next = sets.slice(0, count);
  const last = sets.at(-1);
  while (next.length < count && last) next.push({ ...last });
  return next;
}

/** A set's spec with an `updatePrescription` applied: only the per-set fields count. */
export function applySetOp(spec: SetSpec, op: ProgramOpInput): SetSpec {
  if (op.op !== "updatePrescription") return spec;
  return {
    reps: op.reps === undefined ? spec.reps : op.reps,
    repMax: op.repMax === undefined ? spec.repMax : op.repMax,
    load: op.load === undefined ? spec.load : clean(op.load),
    restSeconds: op.restSeconds === undefined ? spec.restSeconds : op.restSeconds,
    notes: op.notes === undefined ? spec.notes : clean(op.notes),
    referenceExerciseId: op.referenceExerciseId === undefined ? spec.referenceExerciseId : op.referenceExerciseId,
  };
}

/* -------------------------------------------------------------------------
 * Writing a group back
 * ---------------------------------------------------------------------- */

type AddOp = Extract<ProgramOpInput, { op: "addPrescription" }>;

/** The stored lines a set of rows compacts to, and what it takes to get there from what is stored. */
export interface GroupPlan {
  /** `updatePrescription` for each kept line that changes, in line order. */
  updates: ProgramOpInput[];
  /** Existing lines no run needs any more. */
  removes: string[];
  /** New lines, in order, after the last kept one. */
  adds: AddOp[];
  /** Ids of the existing lines the runs landed on, in order. */
  kept: string[];
}

interface Run {
  spec: SetSpec;
  count: number;
}

/** Identical adjacent sets, as one run each: the compact form. */
export function compact(sets: readonly SetSpec[]): Run[] {
  const runs: Run[] = [];
  for (const spec of sets) {
    const run = runs.at(-1);
    if (run && sameSet(run.spec, spec)) run.count++;
    else runs.push({ spec, count: 1 });
  }
  return runs;
}

/**
 * The writes that make a group hold `sets` and `header`.
 *
 * Runs of identical sets are one line each (`setCount` = the run). Existing
 * lines are reused in order, so the first line keeps its id through any edit
 * and an untouched group writes nothing. [Inference] Reusing by position
 * rather than by content: it keeps ids stable for the common edit (one set
 * changes in the middle) and the lines are interchangeable by construction.
 */
export function planGroup(group: readonly Prescription[], sets: readonly SetSpec[], header: GroupHeader): GroupPlan {
  const runs = compact(sets);
  const wanted = runs.map((run, i) => ({
    setCount: run.count,
    reps: run.spec.reps,
    repMax: run.spec.repMax,
    load: clean(run.spec.load),
    restSeconds: run.spec.restSeconds,
    notes: clean(run.spec.notes),
    referenceExerciseId: run.spec.referenceExerciseId,
    warmupSets: i === 0 ? header.warmupSets : null,
    pauseSeconds: header.pauseSeconds,
    videoRequired: header.videoRequired,
    backoff: i === runs.length - 1 ? clean(header.backoff) : null,
  }));

  const updates: ProgramOpInput[] = [];
  const kept: string[] = [];
  wanted.slice(0, group.length).forEach((want, i) => {
    const line = group[i];
    kept.push(line.id);
    const have = {
      setCount: line.setCount,
      reps: line.reps,
      repMax: line.repMax,
      load: clean(line.load),
      restSeconds: line.restSeconds,
      notes: clean(line.notes),
      referenceExerciseId: line.referenceExerciseId ?? null,
      warmupSets: line.warmupSets ?? null,
      pauseSeconds: line.pauseSeconds ?? null,
      videoRequired: Boolean(line.videoRequired),
      backoff: clean(line.backoff),
    };
    const changed = (Object.keys(want) as (keyof typeof want)[]).filter((key) => want[key] !== have[key]);
    if (changed.length === 0) return;
    const op: Record<string, unknown> = { op: "updatePrescription", prescriptionId: line.id };
    // A range needs its bottom: send both whenever either moves.
    const touched = new Set<string>(changed);
    if (touched.has("reps") || touched.has("repMax")) {
      touched.add("reps");
      touched.add("repMax");
    }
    for (const key of touched) op[key] = want[key as keyof typeof want];
    updates.push(op as ProgramOpInput);
  });

  const removes = group.slice(wanted.length).map((line) => line.id);
  const base = group[0];
  const adds: AddOp[] = wanted.slice(group.length).map((want) => ({
    op: "addPrescription",
    dayId: base.dayId,
    exerciseId: base.exerciseId,
    ...want,
  }));

  return { updates, removes, adds, kept };
}

/** True when the plan is one cell-sized write the editor can show before the server answers. */
export function isSingleUpdate(plan: GroupPlan): plan is GroupPlan & { updates: [ProgramOpInput] } {
  return plan.updates.length === 1 && plan.adds.length === 0 && plan.removes.length === 0;
}

export interface PlanContext {
  send: (op: ProgramOpInput) => Promise<{ rowId: string }>;
  dayId: string;
  /** Every line of the day, in order, as stored. */
  dayLineIds: readonly string[];
}

/**
 * Sends a plan: updates, then removals, then additions, then one reorder if
 * the new lines are not already last (they are appended to the day, so a
 * group in the middle needs putting back where it belongs).
 */
export async function runPlan(plan: GroupPlan, context: PlanContext, group: readonly Prescription[]): Promise<string[]> {
  for (const op of plan.updates) await context.send(op);
  for (const id of plan.removes) await context.send({ op: "removePrescription", prescriptionId: id });
  const added: string[] = [];
  for (const op of plan.adds) added.push((await context.send(op)).rowId);
  if (added.length === 0) return [];

  const inGroup = new Set(group.map((line) => line.id));
  const gone = new Set(plan.removes);
  const first = context.dayLineIds.findIndex((id) => inGroup.has(id));
  const before = context.dayLineIds.slice(0, first).filter((id) => !inGroup.has(id));
  const after = context.dayLineIds.filter((id, at) => at > first && !inGroup.has(id));
  if (after.length === 0) return added;
  const orderedIds = [...before, ...plan.kept.filter((id) => !gone.has(id)), ...added, ...after];
  await context.send({ op: "reorder", level: "prescriptions", parentId: context.dayId, orderedIds });
  return added;
}

/* -------------------------------------------------------------------------
 * The RPE cell, over the load text the athlete side already parses
 * ---------------------------------------------------------------------- */

const trimZero = (value: number): string => (Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2))));

/**
 * A stored load as the two cells read it: the load without its RPE, and the
 * RPE. `@7` is no load and RPE 7; `75% @8` is `75%` and RPE 8. Anything else
 * (a fixed kilo load, freeform words) has no RPE to show, and is returned whole.
 * Nothing is stored apart from the load text: the RPE cell is a view of it.
 */
export function splitRpe(stored: string | null | undefined): { load: string; rpe: number | null } {
  const text = stored?.trim() ?? "";
  const spec = text ? parsePrescription(text) : null;
  if (spec?.kind === "rpe") return { load: "", rpe: spec.rpe };
  if (spec?.kind === "capped") return { load: formatPrescription({ kind: "percent", percent: spec.percent, basis: spec.basis }), rpe: spec.rpe };
  return { load: text, rpe: null };
}

export type Composed = { ok: true; load: string | null } | { ok: false; reason: string };

/**
 * The load text for a load and an RPE: the form `parsePrescription` reads
 * back as the same two things, which is how a set's RPE reaches the logger
 * as its target. Refuses what that grammar cannot hold -- a fixed kilo load or
 * freeform words with an RPE -- rather than store text the logger would show
 * as words and lose the RPE from.
 */
export function composeRpe(load: string | null | undefined, rpe: number | null): Composed {
  const text = load?.trim() ?? "";
  if (rpe === null) return { ok: true, load: text || null };
  if (!text) return { ok: true, load: `@${trimZero(rpe)}` };
  const spec = parsePrescription(text);
  if (spec?.kind === "percent") return { ok: true, load: `${formatPrescription(spec)} @${trimZero(rpe)}` };
  return { ok: false, reason: "An RPE goes with a percentage or no load, like 75% @8. Clear the RPE to type a weight" };
}

/**
 * Why a row's RPE cell is switched off, or null when it takes one. The RPE
 * rides inside the load text (`75% @8`, `@7`), and that grammar has no form
 * for a fixed weight or words with an RPE, so the cell is disabled rather than
 * left to refuse after the coach has typed.
 */
export function rpeBlockedReason(stored: string | null | undefined): string | null {
  const text = splitRpe(stored).load;
  const spec = text ? parsePrescription(text) : null;
  if (spec?.kind === "fixed") return "RPE does not apply to a fixed weight";
  if (spec?.kind === "freeform") return "RPE does not apply to a load written as words";
  return null;
}

/**
 * What a typed load cell becomes: an RPE typed with it (`75% @8`, `@7`) wins,
 * else the row keeps the RPE it had. A fixed weight or words cannot carry one,
 * so typing one over a row that had an RPE leaves the row with the weight and
 * no RPE; its RPE cell then shows as off, with the reason.
 */
export function mergeLoad(typed: string | null | undefined, currentRpe: number | null): Composed {
  const split = splitRpe(typed);
  if (split.rpe !== null) return composeRpe(split.load, split.rpe);
  const kept = composeRpe(split.load, currentRpe);
  return kept.ok ? kept : composeRpe(split.load, null);
}

/** `7`, `7.5`, `@7`, `rpe 7`, or empty for none. The coach's scale: 6 to 10 in halves. */
export function parseRpeCell(text: string): { ok: true; value: number | null } | { ok: false; reason: string } {
  const trimmed = text.trim().replace(/^(?:@|rpe\s*)/i, "").trim();
  if (!trimmed) return { ok: true, value: null };
  const value = /^\d+(?:\.\d+)?$/.test(trimmed) ? Number(trimmed) : NaN;
  if (!isPrescribableRpe(value)) return { ok: false, reason: "RPE is 6 to 10, in halves, like 7 or 7.5" };
  return { ok: true, value };
}

/* -------------------------------------------------------------------------
 * Warm-up tags
 * ---------------------------------------------------------------------- */

/** True when a set row holds something a coach typed: reps, a load, an RPE, a rest or a note. */
export const hasContent = (spec: SetSpec): boolean =>
  spec.reps !== null || spec.load !== null || spec.restSeconds !== null || spec.notes !== null;

/**
 * Tags working row `index` as a warm-up. Warm-ups are stored as a count on the
 * first line and sit above the working sets, so the row leaves the working
 * list and the count grows by one: it lands at the bottom of the warm-up
 * block. Null when it is the last working row (an exercise keeps one).
 */
export function tagWarmup(
  sets: readonly SetSpec[],
  header: GroupHeader,
  index: number,
): { sets: SetSpec[]; header: GroupHeader } | null {
  if (sets.length < 2 || index < 0 || index >= sets.length) return null;
  return { sets: sets.filter((_, i) => i !== index), header: { ...header, warmupSets: (header.warmupSets ?? 0) + 1 } };
}

/**
 * Takes a warm-up row back to a working set, at the first working position,
 * as a copy of the set that was first. Null when there is no warm-up to take.
 */
export function untagWarmup(
  sets: readonly SetSpec[],
  header: GroupHeader,
): { sets: SetSpec[]; header: GroupHeader } | null {
  const count = header.warmupSets ?? 0;
  if (count < 1 || sets.length === 0) return null;
  return { sets: [{ ...sets[0] }, ...sets], header: { ...header, warmupSets: count > 1 ? count - 1 : null } };
}

/** One fewer warm-up row. */
export function dropWarmup(header: GroupHeader): GroupHeader | null {
  const count = header.warmupSets ?? 0;
  return count < 1 ? null : { ...header, warmupSets: count > 1 ? count - 1 : null };
}
