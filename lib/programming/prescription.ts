import type { SetForEstimate } from "@/lib/strength/e1rm";
// Re-exported: plate maths moved to lib/strength when the RPE suggestion
// engine needed it too, and callers here should not have to know that.
export { LOADABLE_INCREMENT_KG, roundToLoadable } from "@/lib/strength/plates";
import { roundToLoadable } from "@/lib/strength/plates";
import { estimateOneRepMax } from "@/lib/strength/e1rm";
import { isPrescribableRpe, type PrescribableRpe } from "@/lib/logging/set";
import { PRICING_ORDER, formatMaxKg, type MaxKind } from "@/lib/strength/reference-max";
import { loadLabel, loadNumber, type UnitPreference } from "@/lib/units";

/**
 * What a coach writes in the load cell.
 *
 * The Program Editor blueprint calls this "the hardest control in the product":
 * one cell that accepts five kinds of prescription and must be *typed* rather
 * than picked from a dropdown first. Ruairi types `75% @8` and moves on; making
 * him choose a load type before he can type the load is the thing that sends
 * him back to Excel.
 *
 *   fixed     142.5        142.5 kg
 *   percent   75%          75% resolved to their kg
 *   rpe       @8 / rpe8    RPE 8, they pick the weight
 *   capped    75% @8       75%, stop at RPE 8
 *   freeform  any text     shown as written
 *
 * Freeform is the escape hatch and is not optional. Every place this cell
 * refuses to hold what a coach wants to say is a place he reopens the
 * spreadsheet. So parsing never fails -- anything the grammar does not
 * recognise becomes freeform, and the returned spec carries its `kind` so the
 * editor can show what it landed as. A coach who meant 75% and typed `75%%`
 * needs to see that it became text, not discover it on an athlete's phone.
 *
 * ## No table here
 *
 * Order 18 is the model. Prescriptions hang off a block, a week and a day, and
 * that container is Order 19 -- still blocked on Ruairi's question about
 * whether he writes a block up front or session by session. `parse` and
 * `format` round-trip exactly, so Order 19 can store the typed text or the
 * structured fields and derive the other, and that choice belongs to whoever
 * owns the table.
 *
 * Pure. No client, no network, no clock.
 */

export type PrescriptionKind = "fixed" | "percent" | "rpe" | "capped" | "freeform";

/**
 * Which max a percentage is a percentage of.
 *
 * The blueprint: "A percentage needs a reference max, which defaults to the
 * training max and can be changed per row." That is which *kind* of max -- the
 * prescription's own exercise supplies it either way.
 *
 * Which EXERCISE supplies it is not part of the spec. Ruairi answered the
 * question this comment used to leave open (6 Oct 2026): "Tempo Bench at 70%"
 * is 70% of the competition bench max. That pointer is the prescription row's
 * `reference_exercise_id`, one added field as predicted here, and the grammar
 * is unchanged -- the editor strips a typed `of Bench Press` into the column
 * before the load is stored. See docs/reference-lift.md.
 */
export const DEFAULT_BASIS: MaxKind = "training";

export type PrescriptionSpec =
  | { kind: "fixed"; loadKg: number }
  | { kind: "percent"; percent: number; basis: MaxKind }
  | { kind: "rpe"; rpe: PrescribableRpe }
  | { kind: "capped"; percent: number; basis: MaxKind; rpe: PrescribableRpe }
  /** Exactly what the coach typed, shown to the athlete as written. */
  | { kind: "freeform"; text: string };

/* -------------------------------------------------------------------------
 * Parsing
 * ---------------------------------------------------------------------- */

/**
 * The coach's scale, 6 to 10 in half points -- never the athlete's wider one.
 * "@5" is not an RPE prescription: it falls through to freeform, which shows
 * the coach's words as written and prices nothing, rather than being turned
 * into a weight by a formula that is not trustworthy that far from failure
 * (lib/logging/set.ts, `PrescribableRpe`).
 */
const isRpe = isPrescribableRpe;

/** `@8`, `@8.5`, `rpe8`, `rpe 8.5`. */
const RPE_PART = /(?:@|rpe\s*)(\d+(?:\.\d+)?)/i;
/** `75%`, `75 %`, optionally `of training max` / `of tested` / `of e1rm`. */
const PERCENT_PART = /(\d+(?:\.\d+)?)\s*%(?:\s*of\s+(tested|training(?:\s+max)?|e1rm|estimated))?/i;
/** `142.5`, `60kg`, `60 kg`. The blueprint's own grid shows a `60 kg` cell. */
const FIXED_ONLY = /^(\d+(?:\.\d+)?)\s*(?:kg)?$/i;

function basisFrom(word: string | undefined): MaxKind {
  if (!word) return DEFAULT_BASIS;
  const normalised = word.trim().toLowerCase();
  if (normalised.startsWith("tested")) return "tested";
  if (normalised.startsWith("e1rm") || normalised.startsWith("estimated")) return "estimated";
  return "training";
}

/**
 * What the coach typed, as a spec. Never throws and never returns nothing:
 * unrecognised input is freeform, which is the point of freeform.
 *
 * Returns null only for an empty cell, which is the absence of a prescription
 * rather than a prescription of nothing.
 */
export function parsePrescription(input: string): PrescriptionSpec | null {
  const text = input.trim();
  if (!text) return null;

  const rpeMatch = RPE_PART.exec(text);
  const percentMatch = PERCENT_PART.exec(text);

  const rpeValue = rpeMatch ? Number(rpeMatch[1]) : null;
  // An out-of-range RPE is not an error to reject -- it falls through to
  // freeform, so `@12` reaches the athlete as the coach's own words rather
  // than as a silently clamped RPE 10.
  const rpe = rpeValue !== null && isRpe(rpeValue) ? rpeValue : null;

  const percent = percentMatch ? Number(percentMatch[1]) : null;
  const basis = basisFrom(percentMatch?.[2]);
  const usablePercent = percent !== null && Number.isFinite(percent) && percent > 0 ? percent : null;

  // Capped first: `75% @8` is both, and it is its own kind rather than a
  // percentage that happens to mention an RPE. Order-independent, so
  // `@8 75%` is the same prescription.
  if (usablePercent !== null && rpe !== null && consumesWholeCell(text, [percentMatch, rpeMatch])) {
    return { kind: "capped", percent: usablePercent, basis, rpe };
  }
  if (usablePercent !== null && !rpeMatch && consumesWholeCell(text, [percentMatch])) {
    return { kind: "percent", percent: usablePercent, basis };
  }
  if (rpe !== null && !percentMatch && consumesWholeCell(text, [rpeMatch])) {
    return { kind: "rpe", rpe };
  }

  const fixed = FIXED_ONLY.exec(text);
  if (fixed) {
    const loadKg = Number(fixed[1]);
    // A bare number is kilos, never RPE. The grammar requires @ or "rpe" for
    // an RPE, so a coach typing `8` gets 8kg -- deliberate, and the editor
    // showing the parsed kind is what makes it visible.
    if (Number.isFinite(loadKg) && loadKg > 0) return { kind: "fixed", loadKg };
  }

  return { kind: "freeform", text };
}

/** `@7/8/9`, `rpe 8/9`: one `@` or `rpe` in front of slash-separated numbers. */
const RPE_LIST = /^(?:@|rpe\s*)(\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)+)$/i;

/**
 * A load cell that lists one entry per set: "67.5% 72.5% 75%" on three sets,
 * "@7/8/9", "70% @7, 75% @8, 80% @9". One spec per set, in order, or null.
 *
 * `parsePrescription` calls such a cell freeform (it is not one percentage
 * and not one RPE), and stays that way: the editor, the bump and the coach
 * signals all read freeform as "the coach's words". Only the logger's
 * `targetsFor` asks this, so each set answers its own entry.
 *
 * Deliberately narrow, so a coach's sentence is never read as a number:
 * the cell must not already be a single prescription, there must be exactly
 * `setCount` entries (two or more), and every entry must be a percentage, an
 * RPE or both. A bare number is not accepted: "100 110 120" could be kilos,
 * reps or anything, and the logger does not guess.
 */
export function parsePerSetList(input: string, setCount: number): PrescriptionSpec[] | null {
  const text = input.trim();
  if (!text || setCount < 2) return null;
  const whole = parsePrescription(text);
  if (whole && whole.kind !== "freeform") return null;

  // "@7/8/9": the bare 8 and 9 are RPEs, not 8 kg and 9 kg.
  const shorthand = RPE_LIST.exec(text);
  if (shorthand) {
    const values = shorthand[1].split("/").map((part) => Number(part.trim()));
    if (values.length !== setCount || !values.every((value) => isRpe(value))) return null;
    return values.map((rpe) => ({ kind: "rpe", rpe }) as PrescriptionSpec);
  }

  const entries = (/[,/]/.test(text) ? text.split(/\s*[,/]\s*/) : text.split(/\s+/)).filter(Boolean);
  if (entries.length !== setCount) return null;
  const specs: PrescriptionSpec[] = [];
  for (const entry of entries) {
    const spec = parsePrescription(entry);
    if (spec?.kind !== "percent" && spec?.kind !== "capped" && spec?.kind !== "rpe") return null;
    specs.push(spec);
  }
  return specs;
}

/**
 * True when the matched parts account for the whole cell, ignoring the glue
 * between them.
 *
 * Without this, `squat 75% then stretch` would parse as a clean 75% and the
 * coach's actual instruction would vanish. Anything with words left over is
 * freeform, which is the safe direction: it reaches the athlete as written.
 */
function consumesWholeCell(text: string, matches: Array<RegExpExecArray | null>): boolean {
  let remaining = text;
  for (const match of matches) {
    if (!match) continue;
    remaining = remaining.replace(match[0], " ");
  }
  return remaining.trim().length === 0;
}

/* -------------------------------------------------------------------------
 * Formatting
 * ---------------------------------------------------------------------- */

const trimZero = (value: number): string =>
  Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));

const basisSuffix = (basis: MaxKind): string => {
  if (basis === DEFAULT_BASIS) return "";
  return basis === "estimated" ? " of e1RM" : " of tested";
};

/**
 * The canonical spelling of a spec, and the inverse of `parsePrescription`.
 *
 * `parse(format(spec))` returns the same spec for every kind, which is what
 * lets Order 19 store either the text or the fields and derive the other.
 */
export function formatPrescription(spec: PrescriptionSpec): string {
  switch (spec.kind) {
    case "fixed":
      return `${trimZero(spec.loadKg)}kg`;
    case "percent":
      return `${trimZero(spec.percent)}%${basisSuffix(spec.basis)}`;
    case "rpe":
      return `@${trimZero(spec.rpe)}`;
    case "capped":
      return `${trimZero(spec.percent)}%${basisSuffix(spec.basis)} @${trimZero(spec.rpe)}`;
    case "freeform":
      return spec.text;
  }
}

/* -------------------------------------------------------------------------
 * Resolving
 * ---------------------------------------------------------------------- */


export interface ResolvedPrescription {
  /**
   * Null when the athlete picks the weight (RPE), when a percentage has no max
   * to resolve against, or for freeform. `lib/logging/prefill.ts` already
   * documents exactly this case: the kilo field starts empty and the RPE
   * engine fills it after the first working set.
   */
  loadKg: number | null;
  /** The ceiling on a capped prescription, or the target on an RPE one. */
  rpe: PrescribableRpe | null;
  /** What the athlete reads on the set row. */
  display: string;
  /**
   * True when this is a percentage that could not be resolved because the
   * athlete has no max for the lift yet. The Program Editor warns the coach
   * beside the load cell (`unresolvedWarning` in editor.ts); the athlete just
   * sees the percentage and picks a weight.
   */
  unresolved: boolean;
  /** Which number the percentage was resolved against, if any. */
  basisUsed: BasisUsed | null;
  /** The kilos that number held, so a snapshot can say what the 70% was OF. */
  basisKg: number | null;
  /**
   * The line as the logged set records it, when that differs from `display`.
   * A reference row sets it: "105 kg (70% of Bench Press, training 150)". So
   * does any line resolved for an athlete who reads pounds, because the record
   * is always written in kilos -- it is what the coach reads back later.
   * Absent otherwise, so an own-exercise kilo snapshot reads exactly as before.
   */
  record?: string;
  /**
   * The record in the athlete's own unit, when that is not kilos and the
   * record says more than `display` (a reference row's basis). What the
   * logger's "Next:" line shows.
   */
  shown?: string;
  /**
   * True when the weight came from today's first working set rather than from
   * a stored max.
   *
   * It is a suggestion, and the feature list is explicit that a load
   * suggestion is "always a suggestion, always overridable, never silently
   * imposed" (Order 27). So the flag exists to be shown, not just recorded --
   * the athlete sees where the number came from and can ignore it.
   */
  synced: boolean;
}

/**
 * The maxes available for the prescription's own exercise, in kg.
 *
 * `session` is the one that makes a percentage useful rather than decorative.
 * See `sessionMaxFrom` below.
 */
export interface BasisMaxes extends Partial<Record<MaxKind, number | null>> {
  /** Derived from the first working set of this exercise today. */
  session?: number | null;
}

/** Which number the percentage actually got resolved against. */
export type BasisUsed = MaxKind | "session";

/**
 * Today's working max for one exercise, from the set the athlete just did.
 *
 * This is the mechanism that makes a percentage a weight recommendation
 * instead of arithmetic against a stale number. A coach prescribes the first
 * set at an RPE and the rest as percentages; the athlete hits the RPE, and
 * that set says what they are actually good for TODAY. Every remaining
 * percentage on that exercise then has a real weight against it.
 *
 * It is the answer to the problem the ticket opens with -- "athletes max out
 * mid block and wreck his programming". A stored training max goes stale the
 * moment someone gets stronger or turns up tired; the first working set does
 * not.
 *
 * Returns null for a warm-up, for a set logged without an RPE, and for one too
 * far from failure to estimate from -- all of which `estimateOneRepMax`
 * already refuses, because a wrong number here is a wrong weight on every
 * remaining set of the exercise.
 */
export function sessionMaxFrom(set: SetForEstimate): number | null {
  return estimateOneRepMax(set);
}

const kgLabel = (kg: number): string => `${trimZero(kg)} kg`;

/**
 * What the athlete sees for one prescription.
 *
 * A percentage with no max resolves to no load rather than to a guess. The
 * athlete sees "75%" and uses their own judgement, which is the honest
 * failure: inventing a number here would put a weight on a bar that no
 * coach chose and no data supports.
 */
const usable = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * Which number a percentage resolves against, and why.
 *
 * A bare percentage (the default basis) is priced from the first usable of the
 * athlete's best e1RM, their training max, then their tested max
 * (`PRICING_ORDER`, Joey 18 Dec 2026). A coach who writes `of tested` or
 * `of e1RM` is naming one stored number and gets exactly that number, or
 * nothing: no fallback, and no autoregulation either.
 *
 * Today's working set beats that number whenever it is HIGHER, on the default
 * basis only. That is the whole point of prescribing the first set at an RPE:
 * the stored number is from weeks ago, and the set the athlete just did is a
 * measurement from minutes ago. Preferring the stored number would leave a
 * coach's percentages priced against a max the athlete has already outgrown --
 * the exact complaint this ticket opens with.
 */
function chooseBasis(basis: MaxKind, maxes: BasisMaxes): { kg: number; used: BasisUsed } | null {
  const stored = storedBasis(basis, maxes);
  if (basis === DEFAULT_BASIS && usable(maxes.session)) {
    // Upward only (Dec 2026, Joey's live test): a session estimate BELOW the
    // stored number never prices the line. 60 x 3 @ RPE 5 then 100 x 2
    // @ RPE 6 estimates 116 against a stored 150, and used to drag 75% from
    // 112.5 to 85 -- the app arguing the coach's plan down off a warm-up-ish
    // set. A tired day is the athlete's to call, not an estimate's. The
    // session max still lifts a line that was priced too low. The comparison
    // is against whichever number the order above resolved, e1RM included.
    if (stored && maxes.session <= stored.kg) return stored;
    return { kg: maxes.session, used: "session" };
  }
  return stored;
}

/** The stored number a basis names: for the default basis, the first usable in `PRICING_ORDER`. */
function storedBasis(basis: MaxKind, maxes: BasisMaxes): { kg: number; used: MaxKind } | null {
  const kinds = basis === DEFAULT_BASIS ? PRICING_ORDER : [basis];
  for (const kind of kinds) {
    const kg = maxes[kind];
    if (usable(kg)) return { kg, used: kind };
  }
  return null;
}

/**
 * "training 150", "e1RM 160": the basis a snapshot records. A line that fell
 * back to another number (`rounded`) prints an e1RM the way the maxes panel
 * does, nearest half kilo: 161.37 is not that precise.
 */
const basisNote = (used: BasisUsed, kg: number, unit: UnitPreference = "kg", rounded = false): string =>
  `${used === "estimated" ? "e1RM" : used} ${unit !== "kg" ? loadNumber(kg, unit) : rounded ? formatMaxKg(kg) : trimZero(kg)}`;

/** A load in words in the given unit. Kilos keep their exact historical form. */
const labelIn = (kg: number, unit: UnitPreference): string =>
  unit === "kg" ? kgLabel(kg) : loadLabel(kg, unit);

/**
 * The lift a percentage is OF, when it is not the line's own exercise. Its
 * name is shown, because "70% of Bench Press" on a Tempo Bench row is what
 * makes the number explain itself; own-exercise rows stay "105 kg (70%)".
 */
export interface ReferenceLift {
  name: string;
}

/**
 * One prescription, resolved. (The no-max rule is above `usable`.)
 *
 * `reference` is set only for a row whose percentage is of another lift. The
 * caller passes THAT lift's maxes, and passes them without a session max: a
 * tempo bench set measures tempo bench, not comp bench (docs/reference-lift.md
 * §2). It changes the words and nothing else about how the number is reached.
 *
 * `unit` is the athlete's display unit. It changes `display`, and the plates a
 * percentage is floored to (plates.ts); `record` stays in kilos whatever it
 * is. A fixed load is the coach's exact number and is never re-rounded: 140
 * kg reads as 308.6 lb, and the athlete loads what their plates allow.
 */
export function resolvePrescription(
  spec: PrescriptionSpec,
  maxes: BasisMaxes = {},
  reference?: ReferenceLift,
  unit: UnitPreference = "kg",
): ResolvedPrescription {
  const none = { basisUsed: null, basisKg: null, synced: false } as const;
  const inKilos = unit === "kg";

  switch (spec.kind) {
    case "fixed":
      return {
        loadKg: spec.loadKg,
        rpe: null,
        display: labelIn(spec.loadKg, unit),
        unresolved: false,
        ...none,
        ...(inKilos ? {} : { record: kgLabel(spec.loadKg) }),
      };

    case "rpe":
      return {
        loadKg: null,
        rpe: spec.rpe,
        display: `RPE ${trimZero(spec.rpe)}`,
        unresolved: false,
        ...none,
      };

    case "freeform":
      return { loadKg: null, rpe: null, display: spec.text, unresolved: false, ...none };

    case "percent":
    case "capped": {
      const chosen = chooseBasis(spec.basis, maxes);
      const cap = spec.kind === "capped" ? spec.rpe : null;
      const percentLabel = `${trimZero(spec.percent)}%${reference ? ` of ${reference.name}` : ""}`;
      const capLabel = cap === null ? "" : `, stop at RPE ${trimZero(cap)}`;

      if (!chosen) {
        // With a reference the lift is named, so the athlete knows WHICH max
        // is missing: "70% of Bench Press", never the tempo max in its place.
        return {
          loadKg: null,
          rpe: cap,
          display: `${percentLabel}${capLabel}`,
          unresolved: true,
          ...none,
        };
      }

      const loadKg = roundToLoadable((spec.percent / 100) * chosen.kg, unit);
      const synced = chosen.used === "session";
      // A bare percentage that was priced from something other than the
      // training max it names (or today's set) says so: "e1RM 161", never an
      // implied training max. A line priced from the basis it names reads
      // exactly as it always has.
      const fellBack = chosen.used !== "session" && chosen.used !== spec.basis;
      const withBasis = (u: UnitPreference) =>
        `${labelIn(loadKg, u)} (${percentLabel}, ${basisNote(chosen.used, chosen.kg, u, fellBack)})${capLabel}`;
      return {
        // The resolved kilos lead, because that is what goes on the bar. The
        // percentage stays visible so an athlete can see what it was a
        // percentage of when their max moves next block.
        loadKg,
        rpe: cap,
        display: fellBack ? withBasis(unit) : `${labelIn(loadKg, unit)} (${percentLabel})${capLabel}`,
        unresolved: false,
        basisUsed: chosen.used,
        basisKg: chosen.kg,
        synced,
        // A reference row's set records the basis too: when the bench max
        // moves from 150 to 155, "105 kg (70%)" could not say what it was of.
        ...(reference
          ? { record: withBasis("kg"), ...(inKilos || fellBack ? {} : { shown: withBasis(unit) }) }
          : inKilos
            ? {}
            : { record: fellBack ? withBasis("kg") : `${kgLabel(loadKg)} (${percentLabel})${capLabel}` }),
      };
    }
  }
}

/**
 * Every prescription for one exercise, resolved against the same session.
 *
 * This is the loop the whole percentage model exists for. A coach writes a
 * first set at an RPE and the rest as percentages. The athlete hits the first
 * set; that set says what they are good for today; every remaining percentage
 * on that exercise turns into a weight they can actually load. Before the
 * first set is logged, the percentages fall back to the stored training max,
 * so the session still opens with numbers rather than blanks.
 *
 * `loggedSoFar` is the athlete's working sets of THIS exercise, in the order
 * they were logged. Warm-ups and sets without an RPE produce no estimate --
 * see `sessionMaxFrom` -- and the percentages stay on the stored max, which is
 * the safe direction.
 *
 * The session max is the HIGHEST estimate among them, not the latest. Usually
 * there is only one RPE set and the two are the same thing, but they part
 * company in two cases that both matter:
 *
 *   - Working up. A coach prescribing two RPE sets gets a better measurement
 *     from the second, and anchoring on the first would price every backoff
 *     off a set the athlete has already beaten.
 *   - Fatigue. Later sets estimate lower as the session wears on, and a 75%
 *     backoff must not shrink because the athlete is tired. That is what the
 *     RPE cap on a capped prescription is for; re-pricing the weight downward
 *     mid-exercise would be a second, silent autoregulation on top of it.
 *
 * Precondition: every spec belongs to the same exercise, because they are all
 * priced off these sets. Passing a whole day's rows would resolve a bench
 * percentage against a squat's top set. Order 22 groups by exercise first.
 *
 * Nothing here is imposed: a resolved prescription carries `synced` so the
 * logger can show where the weight came from, per Order 27's rule that a load
 * suggestion is never silently applied.
 */
export function resolveExercise(
  specs: readonly PrescriptionSpec[],
  maxes: BasisMaxes = {},
  loggedSoFar: readonly SetForEstimate[] = [],
  unit: UnitPreference = "kg",
): ResolvedPrescription[] {
  const estimates = loggedSoFar
    .map((set) => sessionMaxFrom(set))
    .filter((kg): kg is number => kg !== null);
  const session = estimates.length > 0 ? Math.max(...estimates) : null;
  const withSession: BasisMaxes = { ...maxes, session: session ?? maxes.session ?? null };
  return specs.map((spec) => resolvePrescription(spec, withSession, undefined, unit));
}

/**
 * Parse and resolve in one step, for a caller holding raw text.
 *
 * Returns null for an empty cell, matching `parsePrescription`.
 */
export function readPrescription(
  input: string,
  maxes: BasisMaxes = {},
): ResolvedPrescription | null {
  const spec = parsePrescription(input);
  return spec === null ? null : resolvePrescription(spec, maxes);
}

/* -------------------------------------------------------------------------
 * The logger's seam
 * ---------------------------------------------------------------------- */

/**
 * A resolved prescription in the shape `lib/logging/prefill.ts` already
 * expects, so the athlete's set row fills itself from the coach's programming.
 *
 * `reps` comes from the prescription row rather than the load cell -- the grid
 * has its own Sets and Reps columns -- so the caller supplies it. That row is
 * Order 19's, which is why this takes it as an argument instead of reaching
 * for it.
 *
 * Note what does not survive the trip: a capped prescription's RPE ceiling has
 * nowhere to go in prefill's contract, which carries a load and reps and
 * nothing else. That is correct for now -- the ceiling is an instruction to
 * display, not a value to prefill.
 *
 * `synced` does not survive either, and that one matters. prefill has separate
 * "prescribed" and "suggested" sources, and a weight derived from today's
 * first set is a suggestion -- Order 27 is explicit that a load suggestion is
 * never silently imposed. A caller wiring this up at Order 22 should read
 * `resolved.synced` and choose the source accordingly rather than letting a
 * derived weight present itself as the coach's own number.
 */
export function toPrefillPrescription(
  resolved: ResolvedPrescription,
  reps: number | null = null,
): { loadKg: number | null; reps: number | null } {
  return { loadKg: resolved.loadKg, reps };
}
