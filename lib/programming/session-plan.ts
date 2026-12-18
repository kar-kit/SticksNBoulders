import type { SetForEstimate } from "@/lib/strength/e1rm";
import { resolveMaxes, type EstimatedInput, type MaxKind, type ReferenceMaxEntry } from "@/lib/strength/reference-max";
import type { PrescribableRpe } from "@/lib/logging/set";
import { resolvePrefill, suggestionNote, type Suggestion } from "@/lib/logging/prefill";
import { offerFromEasySet, offerStepKg } from "@/lib/strength/easy-set-offer";
import type { PlannedRow, PrescribedPercent } from "@/lib/logging/plan";
import { loadNumber, type UnitPreference } from "@/lib/units";
import { byPosition, type Prescription } from "./program";
import {
  backoffDisplay,
  backoffLoad,
  backoffRun,
  readBackoff,
  topSetOf,
  type BackoffRule,
  type TopSet,
} from "./backoff";
import {
  DEFAULT_BASIS,
  parsePerSetList,
  parsePrescription,
  resolveExercise,
  resolvePrescription,
  sessionMaxFrom,
  type BasisMaxes,
  type BasisUsed,
  type PrescriptionKind,
  type PrescriptionSpec,
} from "./prescription";

/**
 * A prescribed day, turned into what the athlete's logger needs. Order 22.
 *
 * The coach writes lines -- "Squat 1 x 5 @8", "Squat 3 x 5 75%". The logger
 * works in sets. This expands one into the other, resolves every load against
 * the athlete's maxes with Order 18's resolver and rounding, and re-prices the
 * percentages off today's top set as it is logged.
 *
 * Nothing here writes. What the athlete logs is theirs: the target is a
 * prefill and a line of text, and the set that gets stored carries the
 * athlete's own numbers plus a snapshot of what the target said. A coach
 * editing the program afterwards changes the next target, never a logged set.
 *
 * Pure. No client, no network, no clock of its own.
 */

/** One exercise's lines, in the order the coach wrote them. */
export interface PlannedExercise {
  exerciseId: string;
  lines: Prescription[];
}

/**
 * Groups a day's lines by exercise, in the order each exercise first appears.
 *
 * By exercise rather than by contiguous run, because the logger groups sets by
 * exercise: a squat backoff written after the bench work is still squat, and
 * it is priced off today's squat top set -- which is exactly the precondition
 * `resolveExercise` states.
 */
export function planDay(prescriptions: readonly Prescription[]): PlannedExercise[] {
  const order: string[] = [];
  const lines = new Map<string, Prescription[]>();
  for (const line of byPosition(prescriptions)) {
    const list = lines.get(line.exerciseId);
    if (list) list.push(line);
    else {
      lines.set(line.exerciseId, [line]);
      order.push(line.exerciseId);
    }
  }
  return order.map((exerciseId) => ({ exerciseId, lines: lines.get(exerciseId)! }));
}

/** What one prescribed set asks for, resolved for this athlete right now. */
export interface SetTarget {
  prescriptionId: string;
  exerciseId: string;
  /** 1-based among this exercise's prescribed sets. */
  setNumber: number;
  totalSets: number;
  /** Null when the athlete picks the weight, or a percentage has no max. */
  loadKg: number | null;
  reps: number | null;
  repMax: number | null;
  /** An RPE target, or a capped prescription's ceiling. Always on the coach's 6-10 scale. */
  rpe: PrescribableRpe | null;
  kind: PrescriptionKind | null;
  /** The load as the athlete reads it: "152.5 kg (75%)", "RPE 8", or the coach's words. */
  display: string;
  /** Priced off today's top set rather than a stored max -- a suggestion, per Order 27. */
  synced: boolean;
  /** A percentage with nothing to resolve against. */
  unresolved: boolean;
  /**
   * The line's percent ("75" for "75%"), only on a set priced off the STORED
   * training max by the default basis: an own-exercise percentage the session
   * max has not taken over. It is what makes a set eligible for the easy-set
   * offer (lib/strength/easy-set-offer.ts), and absent everywhere else: a
   * reference row, an explicit basis, a capped line, a backoff, and any set
   * already priced off today's top set (`synced`).
   */
  percent?: number;
  /**
   * The percentage the line PRESCRIBED, and what it is of, on any set of a
   * percent or capped line -- priced or not, repriced off today's top set or
   * not, own lift or reference lift. Unlike `percent` it carries no eligibility
   * rule: it is only what the logger prints under the set number. Absent on a
   * backoff (whose percentage is of the top set and lives in the line's rule)
   * and on every other kind.
   */
  percentLabel?: PrescribedPercent;
  /**
   * Set when the line's percentage is of ANOTHER lift (a reference row). Such a
   * set is priced off that lift's max and never off today's sets of this one,
   * so it is neither repriced from a logged set nor evidence for repricing one
   * (`planRelativeFor`). Absent on every other set.
   */
  reference?: true;
  /** The set the synced weight was derived from, so the athlete can see why. */
  anchor: { loadKg: number; reps: number; rpe: number } | null;
  /**
   * Set when this set is a backoff executed from the line's rule (Order 21):
   * the rule, and the top set it was priced off -- null until the athlete has
   * logged one. Absent on every other set.
   */
  backoff?: { rule: BackoffRule; topSet: TopSet | null };
  /**
   * The target in words, stored on the logged set: "5 reps · 152.5 kg (75%)".
   * This is the half of constraint 5 that lives on the athlete's side -- the
   * set remembers what it was an answer to, whatever the plan says later.
   *
   * Always in kilos: the coach reads it back, and storage is kilos.
   */
  snapshot: string;
  /**
   * The snapshot in the athlete's unit, for the logger's "Next:" line. Only
   * set when that unit is not kilos; everywhere else the snapshot is it.
   */
  shown?: string;
  /**
   * The coach asked for a clip of this set (Order 30). Set on a flagged
   * line's own sets, never on the backoffs its rule adds: the clip the coach
   * wants is of the top set, the same rule `videoAsk` counts by.
   */
  videoRequired?: boolean;
}

/**
 * The maxes a prescription on one exercise can resolve against, as of a date.
 *
 * Tested and training from reference_maxes, estimated from the rollups. The
 * session max is not here: it depends on what has been logged, and
 * `targetsFor` adds it.
 */
export function basisMaxesFor(
  exerciseId: string,
  entries: readonly ReferenceMaxEntry[],
  estimated: ReadonlyMap<string, EstimatedInput>,
  asOf: Date,
): BasisMaxes {
  const maxes = resolveMaxes(
    entries.filter((entry) => entry.exerciseId === exerciseId),
    asOf,
    estimated.get(exerciseId) ?? null,
  );
  return {
    tested: maxes.tested?.valueKg ?? null,
    training: maxes.training?.valueKg ?? null,
    estimated: maxes.estimated?.valueKg ?? null,
  };
}

/**
 * Where a reference row (`70% of Bench Press` on a Tempo Bench line) finds the
 * other lift's maxes and its name. Both are already on the device: maxes are
 * fetched for every exercise, not filtered, and names come from the library
 * the typeahead loads.
 */
export interface ReferenceLookup {
  maxesFor: (exerciseId: string) => BasisMaxes;
  nameOf: (exerciseId: string) => string | null | undefined;
}

/** A `ReferenceLookup` over the same maxes `basisMaxesFor` reads, as of the same date. */
export function referenceLookup(
  entries: readonly ReferenceMaxEntry[],
  estimated: ReadonlyMap<string, EstimatedInput>,
  asOf: Date,
  nameOf: (exerciseId: string) => string | null | undefined,
): ReferenceLookup {
  return { maxesFor: (exerciseId) => basisMaxesFor(exerciseId, entries, estimated, asOf), nameOf };
}

/**
 * One spec per set when the line's load cell lists an entry for each set
 * ("67.5% 72.5% 75%" on three sets, "@7/8/9"), otherwise null. See
 * `parsePerSetList`; the cell is still freeform everywhere that reads one spec
 * per line.
 */
function perSetSpecsOf(line: Prescription): PrescriptionSpec[] | null {
  if (!line.load || parsePrescription(line.load)?.kind !== "freeform") return null;
  return parsePerSetList(line.load, line.setCount);
}

/**
 * The lift a line's percentage is OF, when it is not the line's own -- or null.
 *
 * Consulted only for a percentage: the column survives a coach changing `70%`
 * to `@8` and back, and means nothing in between. A self-reference is the
 * line's own exercise (the write helper stores it as null; this is the same
 * rule on the read side).
 */
export function referenceOf(line: Prescription, spec: PrescriptionSpec | null): string | null {
  const id = line.referenceExerciseId ?? null;
  if (!id || id === line.exerciseId) return null;
  return spec?.kind === "percent" || spec?.kind === "capped" ? id : null;
}

/** Said when the library has not given the reference lift a name yet. */
const UNNAMED_REFERENCE = "the reference lift";

/** "5", "8–10", or "" when the line leaves reps to the load cell. */
export function repsLabel(reps: number | null, repMax: number | null): string {
  if (reps === null) return "";
  return repMax !== null && repMax !== reps ? `${reps}–${repMax}` : String(reps);
}

/**
 * "5 reps · 2s pause · 152.5 kg (75%)". The pause sits beside the reps it
 * applies to, as in `lineSummaries`, so the snapshot stored on the set -- and
 * the CSV export that reads it -- carries it.
 */
function snapshotOf(reps: number | null, repMax: number | null, display: string, pauseSeconds?: number | null): string {
  const r = repsLabel(reps, repMax);
  const repsPart = r ? `${r} rep${r === "1" ? "" : "s"}` : "";
  const pause = pauseSeconds ? `${pauseSeconds}s pause` : "";
  return [repsPart, pause, display].filter(Boolean).join(" · ") || "as prescribed";
}

/** What each kind of max is called to a screen reader: "60 percent of training max". */
const BASIS_WORDS: Record<MaxKind, string> = {
  training: "training max",
  tested: "tested max",
  estimated: "e1RM",
};

/** What a screen reader hears when the session max, not the stored one, priced the load. */
const SESSION_BASIS_WORDS = "today's best";

/**
 * The label a percent or capped spec prints under the set number, or nothing
 * for any other kind.
 *
 * `used` is the basis the load really came from (`ResolvedPrescription.basisUsed`,
 * the same value the visible load is priced with). When it is the session max
 * the spoken basis says so instead of repeating the prescribed one.
 */
function percentLabelOf(
  spec: PrescriptionSpec | null,
  ofLift?: string,
  used: BasisUsed | null = null,
): { percentLabel: PrescribedPercent } | Record<string, never> {
  if (spec?.kind !== "percent" && spec?.kind !== "capped") return {};
  const basis = ofLift ?? BASIS_WORDS[spec.basis];
  // What actually priced the load, when it is not the basis the line names:
  // today's set, or the stored number a bare percentage resolved to (the e1RM
  // ahead of the training max). A reference row says "of Bench Press" instead.
  const pricedOff = used === "session" ? SESSION_BASIS_WORDS : used && !ofLift && used !== spec.basis ? BASIS_WORDS[used] : null;
  return {
    percentLabel: {
      percent: spec.percent,
      basis,
      ...(pricedOff ? { pricedOff } : {}),
    },
  };
}

/**
 * Every prescribed set of one exercise, resolved against the athlete's maxes
 * and whatever they have logged of it so far this session.
 *
 * `logged` is this exercise's sets in this session, warm-ups included --
 * `resolveExercise` ignores the ones it cannot estimate from, which is the
 * safe direction. Re-run it after every set: that is what turns "75%" into a
 * weight priced off the top set the athlete just did.
 *
 * A line whose percentage is of another lift (`reference_exercise_id`) is
 * priced off THAT lift's stored max through `references`, and never off this
 * exercise's sets: a tempo bench set at RPE 8 measures tempo bench, not comp
 * bench. Phase 1 of docs/reference-lift.md §2 -- it behaves like a named kind,
 * never `synced`. Without `references` such a line resolves to nothing rather
 * than falling back to this exercise's max: the coach said "of bench".
 *
 * `unit` is the athlete's display unit: it picks the plates a derived weight
 * is floored to and the words `display` uses. The snapshot is kilos regardless.
 */
export function targetsFor(
  exercise: PlannedExercise,
  maxes: BasisMaxes,
  logged: readonly SetForEstimate[] = [],
  references?: ReferenceLookup,
  unit: UnitPreference = "kg",
): SetTarget[] {
  // The athlete-unit snapshot, on the targets of an athlete who reads pounds.
  const shownOf = (line: Prescription, words: string) =>
    unit === "kg" ? {} : { shown: snapshotOf(line.reps, line.repMax, words, line.pauseSeconds) };
  type Slot =
    | { line: Prescription; spec: PrescriptionSpec | null; backoff?: undefined; reference?: string | null }
    | { line: Prescription; spec: null; backoff: { rule: BackoffRule; topSet: TopSet | null }; reference?: undefined };
  // A flagged line's own sets carry the coach's video ask; backoffs never do.
  const flagged = (line: Prescription) => (line.videoRequired ? { videoRequired: true } : {});
  // Working sets in the order they were logged: slot n is answered by the nth.
  // Warm-ups never fill a slot, and never count as a top set.
  const working = logged.filter((set) => !set.isWarmup);
  const slots: Slot[] = [];
  for (const line of exercise.lines) {
    const spec = line.load ? parsePrescription(line.load) : null;
    // A cell listing one entry per set ("67.5% 72.5% 75%", "@7/8/9") gives
    // each set its own spec; anything else is the one spec on every set.
    const perSet = perSetSpecsOf(line);
    const first = slots.length;
    for (let i = 0; i < line.setCount; i++) {
      const own = perSet ? perSet[i] : spec;
      slots.push({ line, spec: own, reference: referenceOf(line, own) });
    }
    const rule = readBackoff(line.backoff);
    if (!rule) continue;
    // The top set is the heaviest of the sets logged against this line's own
    // slots -- the athlete's actual weight, never the prescribed one.
    const topSet = topSetOf(working.slice(first, slots.length));
    const run = backoffRun(rule, working.slice(slots.length));
    for (let i = 0; i < run.sets; i++) slots.push({ line, spec: null, backoff: { rule, topSet } });
  }

  // Own-exercise specs resolve together against today's sets, exactly as
  // before; reference rows are kept out of that and priced on their own.
  const specs = slots
    .filter((slot) => !slot.reference)
    .map((slot) => slot.spec)
    .filter((spec): spec is PrescriptionSpec => spec !== null);
  const resolved = resolveExercise(specs, maxes, logged, unit);
  const anchor = topSet(logged);

  let next = 0;
  return slots.map((slot, at) => {
    const { line, spec } = slot;
    const setNumber = at + 1;
    const base = {
      prescriptionId: line.id,
      exerciseId: exercise.exerciseId,
      setNumber,
      totalSets: slots.length,
      reps: line.reps,
      repMax: line.repMax,
    };
    if (slot.backoff) {
      // The coach's rule, executed: a prescribed number, not an engine
      // suggestion, so not `synced`. No top set yet means no load -- the
      // athlete reads the rule and the row falls back to repeating.
      const { rule, topSet } = slot.backoff;
      const loadKg = topSet ? backoffLoad(rule, topSet.loadKg, unit) : null;
      const display = backoffDisplay(rule, loadKg, unit);
      return {
        ...base,
        loadKg,
        rpe: rule.kind === "drop" ? rule.untilRpe : null,
        kind: null,
        display,
        synced: false,
        unresolved: loadKg === null,
        anchor: null,
        backoff: { rule, topSet },
        snapshot: snapshotOf(line.reps, line.repMax, backoffDisplay(rule, loadKg), line.pauseSeconds),
        ...shownOf(line, display),
      };
    }
    if (slot.reference && spec) {
      const name = references?.nameOf(slot.reference) || UNNAMED_REFERENCE;
      const own = references?.maxesFor(slot.reference) ?? {};
      const r = resolvePrescription(spec, { ...own, session: null }, { name }, unit);
      return {
        ...base,
        loadKg: r.loadKg,
        rpe: r.rpe,
        kind: spec.kind,
        display: r.display,
        synced: false,
        unresolved: r.unresolved,
        anchor: null,
        reference: true,
        ...percentLabelOf(spec, name),
        snapshot: snapshotOf(line.reps, line.repMax, r.record ?? r.display, line.pauseSeconds),
        ...shownOf(line, r.shown ?? r.display),
        ...flagged(line),
      };
    }
    const r = spec === null ? null : resolved[next++];
    const display = r?.display ?? "";
    return {
      ...base,
      loadKg: r?.loadKg ?? null,
      rpe: r?.rpe ?? null,
      kind: spec?.kind ?? null,
      display,
      synced: r?.synced ?? false,
      unresolved: r?.unresolved ?? false,
      // The easy-set offer's gate: a bare percentage priced off a stored
      // number (whichever `PRICING_ORDER` picked), not today's set and not a
      // basis the coach named.
      ...(spec?.kind === "percent" && spec.basis === DEFAULT_BASIS && r?.basisUsed && r.basisUsed !== "session" && r.loadKg !== null
        ? { percent: spec.percent }
        : {}),
      anchor: r?.synced ? anchor : null,
      ...percentLabelOf(spec, undefined, r?.basisUsed ?? null),
      snapshot: snapshotOf(line.reps, line.repMax, r?.record ?? display, line.pauseSeconds),
      ...shownOf(line, display),
      ...flagged(line),
    };
  });
}

/**
 * The logged set today's working max comes from: the one with the highest
 * estimate, the same choice `resolveExercise` makes.
 */
function topSet(logged: readonly SetForEstimate[]): SetTarget["anchor"] {
  let best: { set: SetForEstimate; kg: number } | null = null;
  for (const set of logged) {
    const kg = sessionMaxFrom(set);
    if (kg !== null && (best === null || kg > best.kg)) best = { set, kg };
  }
  if (!best || best.set.rpe === null) return null;
  return { loadKg: best.set.loadKg, reps: best.set.reps, rpe: best.set.rpe };
}

/**
 * The target for the athlete's next working set of an exercise, or null once
 * every prescribed set is done. Extra sets beyond the prescription are the
 * athlete's own and get no target -- they fall back to repeating the last set.
 *
 * Counted by working sets: warm-ups never get a target here (a line's
 * `warmupSets` become blank rows the athlete loads themselves, see
 * `remainingShape`), and "set 1" means the first working set to the athlete
 * and the coach alike.
 */
export function nextTarget(
  targets: readonly SetTarget[],
  logged: readonly { isWarmup?: boolean }[],
): SetTarget | null {
  const done = logged.filter((set) => !set.isWarmup).length;
  return targets[done] ?? null;
}

/**
 * One line per prescription, as the athlete reads it above the set rows and
 * on Today's card: "3 × 5 · 152.5 kg (75%)", and with v15's two fields
 * "3 × 5 · 2s pause · 152.5 kg (75%) · +2 warm-up".
 *
 * The pause sits beside the reps it applies to; the warm-up count follows the
 * line's own sets, before any backoff, because the warm-ups lead into the top
 * set and are not part of the working sets the rest of the line describes.
 * Zero of either reads as none. A line the coach wants filmed says
 * "video requested". The logger lays the warm-ups out as rows of their own
 * (`remainingShape`), and the pause also rides in the snapshot stored on each
 * set; the video ask does not, because the clip itself is the record of it.
 *
 * Priced from the line's first set, which for a percentage line is the price
 * every set of it shares -- they resolve against the same max.
 */
export function lineSummaries(exercise: PlannedExercise, targets: readonly SetTarget[]): string[] {
  return exercise.lines.map((line) => {
    const first = targets.find((t) => t.prescriptionId === line.id && !t.backoff);
    const reps = repsLabel(line.reps, line.repMax);
    const head = `${line.setCount} × ${reps || "—"}`;
    const pause = line.pauseSeconds ? ` · ${line.pauseSeconds}s pause` : "";
    // A per-set list reads as the coach wrote it: `first` is only set 1.
    const shownLoad = perSetSpecsOf(line) ? line.load?.trim() : first?.display;
    const load = shownLoad ? ` · ${shownLoad}` : "";
    const why = first?.synced && first.anchor ? " (from today's top set)" : "";
    const warmup = line.warmupSets ? ` · +${line.warmupSets} warm-up` : "";
    const video = line.videoRequired ? " · video requested" : "";
    const note = line.notes ? ` — ${line.notes}` : "";
    return `${head}${pause}${load}${why}${warmup}${backoffSummary(line, targets)}${video}${note}`;
  });
}

/** ", then 3 × 5 · 162.5 kg (90% of top set)" for a line with a backoff rule. */
function backoffSummary(line: Prescription, targets: readonly SetTarget[]): string {
  const backoffs = targets.filter((t) => t.prescriptionId === line.id && t.backoff);
  const first = backoffs[0];
  if (!first?.backoff) return "";
  const reps = repsLabel(line.reps, line.repMax) || "—";
  const count = first.backoff.rule.kind === "percent" ? `${backoffs.length} × ${reps}` : `sets of ${reps}`;
  return `, then ${count} · ${first.display}`;
}

/**
 * The RPE a row's cell shows as its TARGET, or null when there is nothing to
 * aim at: an RPE line's number, or a capped line's ceiling.
 *
 * Never a backoff's "until RPE": that is when the run stops, not what this
 * set should feel like. It is in `lineSummaries` and nowhere on the Log row.
 * The cell only ever DISPLAYS this; what the athlete logs is whatever they
 * pick on the sheet, and nothing when they pick nothing.
 */
export function targetRpeOf(target: SetTarget | null): PrescribableRpe | null {
  return target && !target.backoff ? target.rpe : null;
}

/** The percentage for the label under the set number, or null when the row's load is not priced off one. */
export function prescribedPercentOf(target: SetTarget | null): PrescribedPercent | null {
  return target && !target.backoff ? (target.percentLabel ?? null) : null;
}

/**
 * The coach's own words for the Log screen: the line under the exercise name.
 * Two things go there, both typed by the coach and shown as typed.
 *
 * 1. A freeform load (`70 kg (85%)`, `heavy single, belt on`): a cell the app
 *    cannot turn into kilos, a percentage or an RPE. No row can show it, so it
 *    appears here as `Coach says: <text>`. Decided per set from the target's
 *    own kind, not the line's: a per-set list ("67.5% 72.5% 75%", "@7/8/9")
 *    parses as freeform for the line but each of its sets has a real target, so
 *    it adds nothing here. A list that does not fit the set count stays
 *    freeform and shows as text.
 * 2. The coach's note (`line.notes`), trimmed. Empty or whitespace-only counts
 *    as no note.
 *
 * Nothing else is derived. A capped line's ceiling, the top of a rep range, a
 * pause, a percentage's basis and a backoff rule are all left to the rows and
 * to `lineSummaries` (Today, My Program, the coach's Athlete View and the read
 * API). A line with neither adds nothing and a block with none gets no element.
 *
 * With more than one line on the exercise each string says which sets it is
 * about ("Set 2: ..." or "Sets 1 to 3: ..."), since a note on set 1 is not a
 * note on set 4.
 */
export function plannedNotes(exercise: PlannedExercise, targets: readonly SetTarget[]): string[] {
  const several = exercise.lines.length > 1;
  const notes: string[] = [];
  for (const line of exercise.lines) {
    const own = targets.filter((t) => t.prescriptionId === line.id);
    const first = own.find((t) => !t.backoff);
    const words = first?.kind === "freeform" ? first.display.trim() : "";
    const note = line.notes?.trim() ?? "";
    if (!words && !note) continue;
    let which = "";
    if (several && own.length > 0) {
      const numbers = own.map((t) => t.setNumber);
      const [from, to] = [Math.min(...numbers), Math.max(...numbers)];
      which = from === to ? `Set ${from}: ` : `Sets ${from} to ${to}: `;
    }
    if (words) notes.push(`${which}Coach says: ${words}`);
    if (note) notes.push(`${which}${note}`);
  }
  return notes;
}

/**
 * "Set 2 of 4 · 5 reps · 152.5 kg (75%)" -- the next set, in one line, with
 * " · film this set" when the coach asked for a clip of it.
 */
export function targetLine(target: SetTarget): string {
  // A drop-until-RPE run has no fixed length, so it has no "of".
  const of = target.backoff?.rule.kind === "drop" ? "" : ` of ${target.totalSets}`;
  const film = target.videoRequired ? " · film this set" : "";
  return `Set ${target.setNumber}${of} · ${target.shown ?? target.snapshot}${film}`;
}

/**
 * A target in the shape the set row's prefill expects.
 *
 * A weight priced off today's top set is a suggestion, not the coach's number,
 * so it goes to prefill's `suggested` source with the set it came from --
 * the mapping Order 18 left for this ticket. Everything else is `prescribed`.
 */
export function prefillFrom(target: SetTarget | null) {
  if (!target) return { prescription: null, suggestion: null };
  if (target.synced && target.loadKg !== null && target.anchor) {
    return {
      prescription: { loadKg: null, reps: target.reps },
      suggestion: {
        loadKg: target.loadKg,
        reps: target.reps,
        fromRpe: target.anchor.rpe,
        fromLoadKg: target.anchor.loadKg,
      },
    };
  }
  return { prescription: { loadKg: target.loadKg, reps: target.reps }, suggestion: null };
}

/**
 * A line that names a percentage and no RPE: "75%", not "75% @8" (capped, an
 * RPE ceiling the engine already reads) and not a fixed weight or a backoff.
 * Does NOT cover a line with no load text at all: that is `isBlankLoad`, and
 * `usesDefaultTarget` is the two together.
 */
export function isPercentOnly(target: SetTarget | null): boolean {
  return target !== null && !target.backoff && target.kind === "percent" && target.rpe === null;
}

/**
 * A line with nothing in its Load cell: no weight, no percentage, no RPE, no
 * words ("No load yet" in the builder). The athlete picks the weight and rates
 * the set by feel.
 *
 * `kind` is null only here and on a backoff slot: any non-blank cell parses to
 * some kind, even "heavy" (freeform), and freeform is deliberately NOT blank,
 * since the coach said something the app cannot read.
 */
export function isBlankLoad(target: SetTarget | null): boolean {
  return target !== null && !target.backoff && target.kind === null && target.rpe === null;
}

/**
 * The lines the next-set suggestion aims at its default target (RPE 8, see
 * lib/strength/percent-line-suggestion.ts): a bare percentage, or a blank
 * load. Not a fixed weight ("142.5": the coach's number), not a capped line
 * ("75% @8": the RPE engine's), not a backoff, not words the app cannot read.
 */
export function usesDefaultTarget(target: SetTarget | null): boolean {
  return isPercentOnly(target) || isBlankLoad(target);
}

/** The fields prescription targets are computed from. */
export type LoggedForTarget = {
  loadKg: number;
  reps: number;
  rpe?: number | null;
  isWarmup?: boolean;
  failed?: boolean;
  durationSeconds?: number | null;
  level?: number | null;
};

/**
 * The offer for a row priced off the stored max: the set before it, when it
 * was an easy working set (RPE under 6) on the same exercise this session.
 *
 * Only the LAST working set speaks, not the best one: how the day is going
 * now is the evidence, and a miss or an unrated set as the last word is a
 * reason to offer nothing rather than reach back for an older easy one.
 * Disjoint from the session max by construction: `percent` is absent once a
 * set has moved the row onto it (`synced`), and an easy set is one the
 * session max refuses.
 */
function easyOfferFor(
  target: SetTarget,
  logged: readonly LoggedForTarget[],
  unit: UnitPreference,
): PlannedRow["offer"] | null {
  if (target.percent === undefined || target.synced || target.backoff || target.loadKg === null) return null;
  const last = logged.filter((set) => !set.isWarmup).at(-1);
  if (!last) return null;
  const offer = offerFromEasySet(
    { ...last, rpe: last.rpe ?? null },
    { percent: target.percent, loadKg: target.loadKg },
    unit,
  );
  return offer ? { loadKg: offer.loadKg, note: suggestionNote(offer.fromRpe, offer.fromLoadKg, unit) } : null;
}

/**
 * The suggestion for an untouched waiting row, from the latest working set (or
 * null when there is none). The caller applies the coach's switch and the
 * engine; `prescribeNewRows` only decides which rows may carry one.
 */
export type WaitingSuggestion = (latest: LoggedForTarget | null) => Suggestion | null;

/**
 * The suggestion for an untouched row of a capped line, from the set before it
 * having been rated easier than the plan said it would be (null otherwise).
 * The caller applies the coach's switch and the arithmetic; `prescribeNewRows`
 * only decides which row may take one and which set speaks. `anchorRpe` is the
 * RPE the plan prescribed for the slot the logged set filled, `plannedKg` the
 * row's own planned load.
 */
export type PlanRelativeSuggestion = (
  logged: LoggedForTarget,
  anchorRpe: number,
  plannedKg: number,
) => Suggestion | null;

/**
 * Which row may be repriced because an earlier set was rated easier than the
 * plan: one on a CAPPED line ("80% @8"), with its own planned load, not
 * already priced off today's top set (`synced`: the session max has taken it
 * over, and stacking would count the same evidence twice).
 *
 * Never a percentage-only or blank-load row (they have the default-target
 * suggestion, and nothing prescribed an RPE for them to be early against), a
 * fixed weight (the coach's exact number), a backoff (priced off the line's
 * top set), an RPE-only line (no planned load to scale), or a reference row (a
 * percentage of ANOTHER lift is priced off that lift's max, never off today's
 * sets of this one: docs/reference-lift.md).
 *
 * Only the LAST working set speaks, as for the easy-set offer: how the day is
 * going now is the evidence, and a miss or an unrated set as the last word is
 * a reason to say nothing rather than reach back for an older one. The RPE it
 * is read against is the one the plan gave that slot (`targets[sets done - 1]`),
 * and the slot has to be evidence itself:
 *
 * - a CAPPED slot with a load of the coach's. An RPE-only slot ("@8", the
 *   athlete picks the weight) says nothing about whether the coach's load was
 *   easy, and a reference slot was priced off another lift;
 * - lifted at about the coach's load for it (no more than one plate step
 *   under). A light set rated easy says the light set was easy, not that the
 *   planned load would have been: 100 kg @ 6 where 127.5 @ 8 was prescribed
 *   would otherwise put the next row on 157.5, 140% of what that set implies;
 * - at about the row's reps (a rep apart at most; a range counts as the
 *   whole range). The factor is read at the logged set's reps, and a set of
 *   five does not speak for a single. Simpler than re-deriving it at the
 *   row's reps, and it refuses rather than guesses.
 */
function planRelativeFor(
  target: SetTarget,
  targets: readonly SetTarget[],
  logged: readonly LoggedForTarget[],
  suggest: PlanRelativeSuggestion,
  unit: UnitPreference,
): Suggestion | null {
  if (target.backoff || target.kind !== "capped" || target.loadKg === null || target.synced) return null;
  if (target.reference) return null;
  const working = logged.filter((set) => !set.isWarmup);
  const last = working.at(-1);
  const slot = targets[working.length - 1];
  if (!last || !slot || slot.backoff || slot.rpe === null) return null;
  if (slot.kind !== "capped" || slot.loadKg === null || slot.reference) return null;
  // Lighter than the coach's number for that slot by more than a plate step.
  if (last.loadKg < slot.loadKg - offerStepKg(unit) - 1e-6) return null;
  if (target.reps !== null) {
    const low = target.reps - 1;
    const high = (target.repMax ?? target.reps) + 1;
    if (last.reps < low || last.reps > high) return null;
  }
  return suggest({ ...last, rpe: last.rpe ?? null }, slot.rpe, target.loadKg);
}

/**
 * Gives rows that have just appeared in the logger's plan the coach's target
 * for the set each one will be.
 *
 * Only new rows -- ones absent from `before` -- are touched. A row already on
 * screen holds whatever the athlete typed into it, and re-pricing it under
 * their thumb would be the app arguing with them. A new row's position is
 * counted in working sets: those logged, plus the working rows planned ahead
 * of it, so the third row of a 3 x 5 gets set 3's target.
 *
 * Load and reps fall back independently through the prefill order: an RPE
 * line with no weight keeps the repeated load, and an extra set beyond the
 * prescription is left exactly as `lib/logging/plan` built it.
 *
 * `reprice` names rows already on screen that should be priced again as if
 * new: rows laid out up front that the athlete has not touched, after a set
 * is logged ahead of them. A backoff laid out before its top set existed has
 * no weight until then; this is when it gets one.
 *
 * `offers` lets a percentage row carry an easy-set offer (`PlannedRow.offer`).
 * Off unless the caller says the coach's switch is `direct`: held means the
 * athlete sees no suggestion of any kind.
 *
 * `waitingSuggestion` prices a repriced row on a blank-load line off the
 * latest working set (see `WaitingSuggestion`). Null, or a row of any other
 * kind, and it is not consulted.
 *
 * `planRelative` reprices a row on a capped line upward when the working set
 * before it was rated easier than the plan prescribed for that slot (see
 * `PlanRelativeSuggestion`). It replaces the coach's number with a suggestion,
 * marked Suggested like any other, so it is only given in direct mode.
 */
export function prescribeNewRows(
  before: readonly PlannedRow[],
  after: readonly PlannedRow[],
  context: (exerciseId: string) => { logged: readonly LoggedForTarget[]; targets: readonly SetTarget[] | null },
  unit: UnitPreference = "kg",
  reprice: ReadonlySet<string> = new Set(),
  offers = false,
  waitingSuggestion: WaitingSuggestion | null = null,
  planRelative: PlanRelativeSuggestion | null = null,
): PlannedRow[] {
  const seen = new Set(before.map((row) => row.clientSetId).filter((id) => !reprice.has(id)));
  if (after.every((row) => seen.has(row.clientSetId))) return [...after];
  const cache = new Map<string, ReturnType<typeof context>>();
  const of = (exerciseId: string) => {
    let hit = cache.get(exerciseId);
    if (!hit) cache.set(exerciseId, (hit = context(exerciseId)));
    return hit;
  };
  return after.map((row, at) => {
    if (seen.has(row.clientSetId) || row.isWarmup) return row;
    const { logged, targets } = of(row.exerciseId);
    if (!targets) return row;
    const ahead = after.slice(0, at).filter((r) => r.exerciseId === row.exerciseId && !r.isWarmup).length;
    const done = logged.filter((set) => !set.isWarmup).length;
    const target = targets[done + ahead] ?? null;
    if (!target) return row;
    // A blank-load line has no number of the coach's to price an untouched
    // waiting row by, so it takes the default-target suggestion off the latest
    // working set, the row `refreshBehind` just reset to repeat it. Only rows
    // being repriced (never a row the athlete has touched), and only on a
    // blank-load line: every other kind prices as it always has.
    const blankSuggestion =
      waitingSuggestion && reprice.has(row.clientSetId) && isBlankLoad(target)
        ? waitingSuggestion(logged.filter((set) => !set.isWarmup).at(-1) ?? null)
        : null;
    // A capped line's coach number gives way to a suggestion only when the set
    // before it was rated easier than its slot's RPE. The coach's load is
    // taken out of the prefill so the suggestion outranks it (rule 1 vs 2).
    const calibrated = planRelative ? planRelativeFor(target, targets, logged, planRelative, unit) : null;
    const suggestion = blankSuggestion ?? calibrated;
    const prefill = resolvePrefill({
      ...prefillFrom(target),
      ...(calibrated ? { prescription: { loadKg: null, reps: target.reps } } : {}),
      ...(suggestion ? { suggestion } : {}),
      unit,
      previousSetThisSession:
        row.loadKg !== null && row.reps !== null ? { loadKg: row.loadKg, reps: row.reps } : null,
    });
    // A backoff load says which set it was priced off, so the athlete can
    // see the coach's rule rather than an unexplained number.
    const fromBackoff = prefill.source === "prescribed" ? backoffNote(target, unit) : null;
    const offer = offers && prefill.source === "prescribed" ? easyOfferFor(target, logged, unit) : null;
    const priced: PlannedRow = {
      ...row,
      loadKg: prefill.loadKg,
      reps: prefill.reps,
      // A coach's number replacing an engine suggestion takes its note with
      // it; a load priced off today's top set says where it came from.
      note: fromBackoff ?? (prefill.loadKg === row.loadKg ? (row.note ?? prefill.note) : prefill.note),
      // Suggested while the load is still an engine's number: a weight priced
      // off today's top set is one, and so is a suggestion the row already
      // held. A coach's prescribed load is neither.
      suggested: prefill.source === "suggested" || (prefill.source !== "prescribed" && row.suggested === true),
      prescriptionId: target.prescriptionId,
      prescribed: target.snapshot,
      ...(target.videoRequired ? { videoRequired: true } : {}),
    };
    // What the row's cells cannot hold as values: the RPE to aim for and the
    // percentage the load came from. Restamped on a reprice, so a row never
    // keeps a target its line no longer has.
    const targetRpe = targetRpeOf(target);
    const percent = prescribedPercentOf(target);
    if (targetRpe !== null) priced.targetRpe = targetRpe;
    else delete priced.targetRpe;
    // A calibrated row's load is no longer the percentage of the max the coach
    // priced: 157.5 under a "95%" label is 98.4% of a 160 training max, and a
    // screen reader would say so aloud. The label describes how the COACH
    // priced the load, so it goes with the coach's number; the note below
    // carries that number instead.
    if (percent && !calibrated) priced.prescribedPercent = percent;
    else delete priced.prescribedPercent;
    // What the coach had, kept on the row so a switch to held mid-session, or
    // the set that moved it becoming a miss, can put it back (`PlannedRow.calibrated`).
    if (calibrated && prefill.source === "suggested" && target.loadKg !== null) {
      priced.calibrated = { planKg: target.loadKg, ...(percent ? { percent } : {}) };
    } else delete priced.calibrated;
    // The athlete sees both numbers, the app's and the coach's, to choose
    // between: "suggested from RPE 6 @ 127.5 · plan 150".
    if (calibrated && prefill.source === "suggested" && target.loadKg !== null) {
      priced.note = `${prefill.note} · plan ${loadNumber(target.loadKg, unit)}`;
    }
    if (offer) priced.offer = offer;
    else delete priced.offer;
    return priced;
  });
}

/** One row the logger should lay out for a prescribed exercise: a warm-up or a working set. */
export interface RowShape {
  isWarmup: boolean;
}

/**
 * The rows still to do of a prescribed exercise, in order: each line's
 * warm-ups (v15 `warmup_sets`) ahead of its first working set, then one
 * working row per prescribed set not yet logged, backoffs included.
 *
 * Built from the same positional rule as `nextTarget`: logged working sets
 * answer targets in order. A line already under way gets no warm-ups -- the
 * athlete is past them. A line not started gets its count less any warm-ups
 * already logged since the working set before it, so a reload after two of
 * three warm-ups lays out one more, not three.
 *
 * Warm-ups carry no load or target. The athlete picks their own ramp, and a
 * warm-up never answers a prescription line (see the logger's confirm).
 */
export function remainingShape(
  exercise: PlannedExercise,
  targets: readonly SetTarget[],
  logged: readonly { isWarmup?: boolean }[],
): RowShape[] {
  const warmupsOf = new Map(exercise.lines.map((line) => [line.id, Math.max(0, line.warmupSets ?? 0)]));
  // Warm-ups already logged, credited to the line whose working set they led into.
  const credited = new Map<string, number>();
  let working = 0;
  for (const set of logged) {
    if (!set.isWarmup) {
      working += 1;
      continue;
    }
    const line = targets[working]?.prescriptionId;
    if (line) credited.set(line, (credited.get(line) ?? 0) + 1);
  }
  const shape: RowShape[] = [];
  for (let at = working; at < targets.length; at++) {
    const target = targets[at];
    const first = !target.backoff && targets.findIndex((t) => t.prescriptionId === target.prescriptionId) === at;
    if (first) {
      const owed = (warmupsOf.get(target.prescriptionId) ?? 0) - (credited.get(target.prescriptionId) ?? 0);
      for (let i = 0; i < owed; i++) shape.push({ isWarmup: true });
    }
    shape.push({ isWarmup: false });
  }
  return shape;
}

/**
 * Targets as they apply to a variant the athlete swapped to: the coach's
 * reps, RPE and words, but no load. A weight priced for Barbell Row is not a
 * weight for Dumbbell Row, so the row falls back to the variant's own last set
 * (or empty) rather than prefilling a number for the wrong implement.
 *
 * The snapshot names the exercise the coach wrote, so the set's stored text
 * -- what Review and the CSV show next to the swapped lift -- says what it
 * was an answer to: "5 reps · RPE 8 · prescribed Barbell Row".
 */
export function asVariant(targets: readonly SetTarget[], prescribedName: string): SetTarget[] {
  return targets.map((target) => {
    const variant: SetTarget = {
      ...target,
      loadKg: null,
      synced: false,
      anchor: null,
      snapshot: `${target.snapshot} · prescribed ${prescribedName}`,
      ...(target.shown ? { shown: `${target.shown} · prescribed ${prescribedName}` } : {}),
    };
    // No percentage priced this load any more, so none is claimed under the set number.
    delete variant.percentLabel;
    return variant;
  });
}

/** "backoff from top set 180 × 3": why a backoff row holds the load it does. */
export function backoffNote(target: SetTarget, unit: UnitPreference = "kg"): string | null {
  const top = target.backoff?.topSet;
  if (!top || target.loadKg === null) return null;
  const kg =
    unit !== "kg"
      ? loadNumber(top.loadKg, unit)
      : Number.isInteger(top.loadKg)
        ? String(top.loadKg)
        : String(Number(top.loadKg.toFixed(2)));
  return `backoff from top set ${kg} × ${top.reps}`;
}
