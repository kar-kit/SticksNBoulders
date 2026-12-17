import { createHash } from "node:crypto";
import type { Prescription } from "../lib/programming/program";
import { parsePrescriptionRow } from "../lib/programming/program";
import {
  formatPrescription,
  parsePerSetList,
  parsePrescription,
  type PrescriptionSpec,
} from "../lib/programming/prescription";
import { isPrescribableRpe } from "../lib/logging/set";
import { planDay, prescribedPercentOf, repsLabel, targetRpeOf, targetsFor } from "../lib/programming/session-plan";
import { headerOf, planGroup, specOf, type GroupPlan, type SetSpec } from "../lib/programming/set-rows";

/**
 * Moves programme lines from "one cell listing a value per set" to the NEW
 * STANDARD: one stored line (row) per run of identical sets, each with its own
 * load text. That is exactly what the programme builder writes (see
 * lib/programming/set-rows.ts, "One row per set in the program builder, with no
 * new storage"), so nothing downstream has to parse a list in a cell.
 *
 * This file is pure: classification, planning, rendering and argument handling.
 * The reads and writes live in migrate-per-set-run.ts, which takes them as an
 * injected `ProgramTables`, so every behaviour here is testable without Appwrite.
 *
 * Nothing in this tree prints an athlete's name, email or id beyond `hash8`.
 */

/** The production Appwrite project. A run that resolves to it needs `--production`. */
export const PRODUCTION_PROJECT_ID = "6a9863c5001f32855e65";

export type RawRow = Record<string, unknown> & { $id: string };

/** First 8 hex characters of a domain-separated sha256: the only form an id is ever printed in. */
export function hash8(id: string): string {
  return createHash("sha256").update(`snb-migrate-per-set:${id}`).digest("hex").slice(0, 8);
}

/* -------------------------------------------------------------------------
 * Arguments and the production guard
 * ---------------------------------------------------------------------- */

export interface Flags {
  /** The athlete's user id. Never a name or an email: both are personal data. */
  athlete: string | null;
  /** Optional: only programs written by this coach id. */
  coach: string | null;
  apply: boolean;
  typedGo: boolean;
  production: boolean;
  backupDir: string | null;
  rollback: string | null;
  bareRpe: boolean;
}

export function parseArgs(argv: readonly string[]): { ok: true; flags: Flags } | { ok: false; error: string } {
  const flags: Flags = {
    athlete: null,
    coach: null,
    apply: false,
    typedGo: false,
    production: false,
    backupDir: null,
    rollback: null,
    bareRpe: false,
  };
  const takesValue = new Set(["--athlete", "--coach", "--backup-dir", "--rollback"]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (takesValue.has(arg)) {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) return { ok: false, error: `${arg} needs a value` };
      i++;
      if (arg === "--athlete") flags.athlete = value;
      else if (arg === "--coach") flags.coach = value;
      else if (arg === "--backup-dir") flags.backupDir = value;
      else flags.rollback = value;
    } else if (arg === "--apply") flags.apply = true;
    else if (arg === "--i-have-a-typed-go") flags.typedGo = true;
    else if (arg === "--production") flags.production = true;
    else if (arg === "--bare-slash-is-rpe") flags.bareRpe = true;
    else return { ok: false, error: `unknown argument ${arg}` };
  }
  if (flags.rollback === null && !flags.athlete) return { ok: false, error: "--athlete <user id> is required" };
  if (flags.rollback !== null && flags.athlete) {
    return { ok: false, error: "--rollback reads the athlete from the backup file; do not pass --athlete" };
  }
  if (flags.apply !== flags.typedGo) {
    return { ok: false, error: "writes need both --apply and --i-have-a-typed-go; pass both or neither (neither is a dry run)" };
  }
  return { ok: true, flags };
}

/**
 * Called before any Appwrite client exists. Production is refused, dry run
 * included, unless `--production` was given, so even a read-only run against
 * the real project is a deliberate act.
 */
export function projectGuard(
  projectId: string,
  production: boolean,
): { ok: true; label: "production" | "non-production" } | { ok: false; reason: string } {
  if (projectId !== PRODUCTION_PROJECT_ID) return { ok: true, label: "non-production" };
  if (production) return { ok: true, label: "production" };
  return {
    ok: false,
    reason: "the configured Appwrite project is the PRODUCTION project. Nothing was read or written. Add --production to run against it on purpose.",
  };
}

/** A stable fingerprint of a project id, stored in a backup so a rollback cannot be pointed at another project. */
export const projectFingerprint = (projectId: string): string =>
  createHash("sha256").update(`snb-migrate-per-set-project:${projectId}`).digest("hex").slice(0, 16);

/* -------------------------------------------------------------------------
 * Classifying one line
 * ---------------------------------------------------------------------- */

export type Verdict =
  | { kind: "convert"; specs: PrescriptionSpec[]; loads: string[]; sets: SetSpec[]; runs: { setCount: number; load: string }[] }
  | { kind: "unchanged"; reason: string }
  | { kind: "human"; reason: string };

/** A line with a load cell holding a list, however many entries, for the wrong-count message. */
function listLength(load: string): number | null {
  for (let count = 2; count <= 50; count++) {
    if (parsePerSetList(load, count)) return count;
  }
  return null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The fields a coach can edit on a line. */
export const LINE_FIELDS = ["exerciseId", "setCount", "reps", "repMax", "load", "restSeconds", "notes", "backoff", "videoRequired", "referenceExerciseId", "warmupSets", "pauseSeconds"] as const;

const cleaned = (value: unknown) => (typeof value === "string" ? value.trim() || null : (value ?? null));

/** One editable field of a line, normalised the way the builder compares them. */
export const fieldOf = (line: Prescription, key: (typeof LINE_FIELDS)[number]) =>
  key === "videoRequired" ? Boolean(line.videoRequired) : cleaned((line as unknown as Record<string, unknown>)[key]);

export const lineSignature = (line: Prescription): string => JSON.stringify(LINE_FIELDS.map((key) => fieldOf(line, key)));

/**
 * What to do with one stored line. Conservative: anything the app's own
 * `parsePerSetList` does not accept at exactly the set count is left alone.
 */
export interface ClassifyOptions {
  /**
   * `--bare-slash-is-rpe` (default off, tool only, the app's own parser is not
   * changed): a bare slash list whose every value is a coach RPE (6 to 10 in
   * halves) is read as one RPE per set, as `@8/9/10` is.
   */
  bareRpe?: boolean;
}

const BARE_SLASH_LIST = /^\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)+$/;

/** "8/9/10" on three sets as three RPE specs, or why not. Slash separated only; every value must be 6 to 10 in halves. */
function parseBareRpeList(load: string, setCount: number): { specs: PrescriptionSpec[]; values: number[] } | { problem: string } | null {
  if (!BARE_SLASH_LIST.test(load)) return null;
  const values = load.split("/").map((part) => Number(part.trim()));
  if (values.length !== setCount) return { problem: `bare list of ${values.length} values but the line has ${setCount} set(s)` };
  if (!values.every((value) => isPrescribableRpe(value))) return { problem: "bare list with a value outside RPE 6 to 10 (kilos or reps?), left for a person" };
  return { specs: values.map((rpe) => ({ kind: "rpe", rpe }) as PrescriptionSpec), values };
}

export function classifyLine(line: Prescription, options: ClassifyOptions = {}): Verdict {
  const load = line.load?.trim() ?? "";
  if (!load) return { kind: "unchanged", reason: "no load cell" };
  const whole = parsePrescription(load);
  if (whole && whole.kind !== "freeform") {
    return { kind: "unchanged", reason: `already one ${whole.kind} prescription (the compact standard)` };
  }

  let specs = parsePerSetList(load, line.setCount);
  // What the app reads the cell as today: the cell itself, or, for a bare list read as RPE, its "@8/9/10" spelling.
  let reading: Prescription = line;
  if (!specs && options.bareRpe) {
    const bare = parseBareRpeList(load, line.setCount);
    if (bare && "problem" in bare) return { kind: "human", reason: bare.problem };
    if (bare) {
      specs = bare.specs;
      reading = { ...line, load: `@${bare.values.join("/")}` };
    }
  }
  if (!specs) {
    const entries = listLength(load);
    return {
      kind: "human",
      reason:
        entries !== null
          ? `lists ${entries} entries but the line has ${line.setCount} set(s)`
          : "freeform text, not a per-set list the app reads",
    };
  }

  // Splitting this line would change what other readers see. Left for a person.
  if (line.backoff?.trim()) {
    return { kind: "human", reason: "has a backoff rule: its top set is taken from the line's own sets, so a split would move its anchor" };
  }
  if (line.notes?.trim()) {
    return { kind: "human", reason: "has a note: a split would repeat the note on every row" };
  }

  const loads = specs.map((spec) => formatPrescription(spec));
  // The load text must parse back to the same spec, or the split would lose something.
  for (let i = 0; i < specs.length; i++) {
    if (!same(parsePrescription(loads[i]), specs[i])) {
      return { kind: "human", reason: `entry ${i + 1} does not survive being written back as text` };
    }
  }

  const base = specOf(line);
  const sets: SetSpec[] = loads.map((entry) => ({ ...base, load: entry }));
  // Runs, as the builder would store them: identical neighbouring sets merge.
  const runs: { setCount: number; load: string }[] = [];
  for (const entry of loads) {
    const last = runs.at(-1);
    if (last && last.load === entry) last.setCount++;
    else runs.push({ setCount: 1, load: entry });
  }

  // The split must read exactly as the list did: the same slots, in the same order.
  const after = afterLines(line, runs);
  const mismatch = equivalenceProblem(reading, after);
  if (mismatch) return { kind: "human", reason: mismatch };

  return { kind: "convert", specs, loads, sets, runs };
}

/** The lines the builder's plan would leave, built in memory (ids are placeholders for the new ones). */
export function afterLines(line: Prescription, runs: readonly { setCount: number; load: string }[]): Prescription[] {
  return runs.map((run, i) => ({
    ...line,
    id: i === 0 ? line.id : `${line.id}+${i}`,
    position: line.position + i,
    setCount: run.setCount,
    load: run.load,
    loadKind: null,
    warmupSets: i === 0 ? (line.warmupSets ?? null) : null,
    backoff: null,
    notes: null,
  }));
}

/**
 * The same questions the logger asks, asked of the list line and of its
 * replacement: every set must come out with the same kind, RPE, percentage
 * label, kilos, display and snapshot, with and without a max on file.
 */
export function equivalenceProblem(before: Prescription, after: readonly Prescription[]): string | null {
  for (const maxes of [{}, { training: 200 }]) {
    const a = targetsFor(planDay([before])[0], maxes);
    const b = targetsFor(planDay([...after])[0], maxes);
    if (a.length !== b.length) return `set count would change (${a.length} to ${b.length})`;
    for (let i = 0; i < a.length; i++) {
      const left = [a[i].kind, a[i].rpe, a[i].loadKg, a[i].display, a[i].snapshot, a[i].unresolved, prescribedPercentOf(a[i]), targetRpeOf(a[i]), a[i].reps, a[i].repMax];
      const right = [b[i].kind, b[i].rpe, b[i].loadKg, b[i].display, b[i].snapshot, b[i].unresolved, prescribedPercentOf(b[i]), targetRpeOf(b[i]), b[i].reps, b[i].repMax];
      if (!same(left, right)) return `set ${i + 1} would read differently after the split`;
    }
  }
  return null;
}

/* -------------------------------------------------------------------------
 * Planning a whole athlete
 * ---------------------------------------------------------------------- */

export interface DayRef {
  id: string;
  programId: string;
  weekPosition: number;
  position: number;
  /** Sessions that point at this day: how many, and whether any is still open. */
  sessions: { total: number; open: number; newest: string | null };
}

export interface ProgramRef {
  id: string;
  coachId: string;
  status: string;
}

export interface LineLabel {
  program: string;
  status: string;
  week: number;
  day: number;
  exercise: string;
  line: number;
}

export interface Conversion {
  programId: string;
  dayId: string;
  coachId: string;
  lineId: string;
  /** Every editable field as read (not position, not updated_at: our own reorders touch those), so the write can tell the line was edited meanwhile. */
  signature: string;
  label: LineLabel;
  before: { setCount: number; reps: string; load: string };
  after: { setCount: number; reps: string; load: string }[];
  plan: GroupPlan;
}

export interface HumanItem {
  label: LineLabel;
  load: string;
  reason: string;
}

export interface SkippedDay {
  program: string;
  week: number;
  day: number;
  open: boolean;
  sessions: number;
  /** Lines on that day that WOULD have been converted. */
  lines: number;
}

export interface Plan {
  athlete: string;
  programs: number;
  lines: number;
  unchanged: number;
  conversions: Conversion[];
  needsHuman: HumanItem[];
  skippedDays: SkippedDay[];
}

export interface PlanInput {
  athleteId: string;
  programs: readonly ProgramRef[];
  days: readonly DayRef[];
  /** Parsed lines for every program. */
  lines: readonly Prescription[];
  /** Exercise id to display name. Missing means unnamed. */
  exerciseNames: ReadonlyMap<string, string>;
  /** Only these programs' coach, when given. */
  coachFilter?: string | null;
  classify?: ClassifyOptions;
}

export function planMigration(input: PlanInput): Plan {
  const programs = input.programs.filter((p) => !input.coachFilter || p.coachId === input.coachFilter);
  const plan: Plan = { athlete: hash8(input.athleteId), programs: programs.length, lines: 0, unchanged: 0, conversions: [], needsHuman: [], skippedDays: [] };
  const exercise = (id: string) => input.exerciseNames.get(id) ?? `exercise#${hash8(id)}`;

  for (const program of [...programs].sort((a, b) => a.id.localeCompare(b.id))) {
    const days = input.days
      .filter((d) => d.programId === program.id)
      .sort((a, b) => a.weekPosition - b.weekPosition || a.position - b.position || a.id.localeCompare(b.id));
    for (const day of days) {
      const dayLines = input.lines
        .filter((l) => l.dayId === day.id)
        .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
      const converting: Conversion[] = [];
      dayLines.forEach((line, index) => {
        plan.lines++;
        const label: LineLabel = {
          program: `program#${hash8(program.id)}`,
          status: program.status,
          week: day.weekPosition + 1,
          day: day.position + 1,
          exercise: exercise(line.exerciseId),
          line: index + 1,
        };
        const verdict = classifyLine(line, input.classify);
        if (verdict.kind === "unchanged") plan.unchanged++;
        else if (verdict.kind === "human") plan.needsHuman.push({ label, load: clip(line.load ?? ""), reason: verdict.reason });
        else {
          const reps = repsLabel(line.reps, line.repMax) || "-";
          converting.push({
            programId: program.id,
            dayId: day.id,
            coachId: program.coachId,
            lineId: line.id,
            signature: lineSignature(line),
            label,
            before: { setCount: line.setCount, reps, load: clip(line.load ?? "") },
            after: verdict.runs.map((run) => ({ setCount: run.setCount, reps, load: run.load })),
            plan: planGroup([line], verdict.sets, headerOf([line])),
          });
        }
      });
      if (converting.length === 0) continue;
      if (day.sessions.total > 0) {
        plan.skippedDays.push({
          program: `program#${hash8(program.id)}`,
          week: day.weekPosition + 1,
          day: day.position + 1,
          open: day.sessions.open > 0,
          sessions: day.sessions.total,
          lines: converting.length,
        });
        continue;
      }
      plan.conversions.push(...converting);
    }
  }
  return plan;
}

const clip = (text: string): string => (text.length > 60 ? `${text.slice(0, 57)}...` : text);

/* -------------------------------------------------------------------------
 * Rendering (anonymised: labels and values only)
 * ---------------------------------------------------------------------- */

const where = (l: LineLabel) => `${l.program} (${l.status}) W${l.week} D${l.day} line ${l.line} · ${l.exercise}`;
const row = (r: { setCount: number; reps: string; load: string }) => `${r.setCount} × ${r.reps} · "${r.load}"`;

export function renderPlan(plan: Plan, mode: "dry run" | "apply"): string {
  const out: string[] = [];
  out.push(`${mode === "dry run" ? "DRY RUN (nothing is written)" : "APPLY"}: athlete ${plan.athlete}, ${plan.programs} program(s), ${plan.lines} line(s)`);
  out.push("");
  out.push(`TO CONVERT (${plan.conversions.length}):`);
  if (plan.conversions.length === 0) out.push("  none");
  for (const c of plan.conversions) {
    out.push(`  ${where(c.label)}`);
    out.push(`    before: ${row(c.before)}`);
    c.after.forEach((a, i) => out.push(`    ${i === 0 ? "after: " : "       "} ${row(a)}`));
  }
  out.push("");
  out.push(`NEEDS A HUMAN, left untouched (${plan.needsHuman.length}):`);
  if (plan.needsHuman.length === 0) out.push("  none");
  for (const h of plan.needsHuman) out.push(`  ${where(h.label)}: "${h.load}" (${h.reason})`);
  out.push("");
  out.push(`SKIPPED ON PURPOSE, the day already has a session (${plan.skippedDays.length} day(s)). These stay as a list in a cell for good, because the sets already logged point at these lines. They read correctly once #208 is live:`);
  if (plan.skippedDays.length === 0) out.push("  none");
  for (const s of plan.skippedDays) {
    out.push(`  ${s.program} W${s.week} D${s.day}: ${s.open ? "A SESSION IS IN PROGRESS" : "logged session(s)"} (${s.sessions}), ${s.lines} line(s) would otherwise convert`);
  }
  out.push("");
  out.push(`UNCHANGED: ${plan.unchanged} line(s) already single prescriptions or with no load.`);
  return out.join("\n");
}

/** Lines of a day as the plan needs them: raw rows parsed with the app's own parser. */
export function parseLines(rows: readonly unknown[]): Prescription[] {
  return rows.map(parsePrescriptionRow).filter((line): line is Prescription => line !== null);
}
