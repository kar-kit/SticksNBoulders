import { checkWeight, weightRejectionMessage } from "@/lib/bodyweight/bodyweight";
import type { Exercise } from "@/lib/exercises/match";
import type { Sex } from "@/lib/profile/profile";
import { COMPETITION_LIFTS, LIFT_LABELS, type CompetitionLift } from "@/lib/strength/dots";
import {
  MAX_PLAUSIBLE_MAX_KG,
  resolveMaxes,
  type ReferenceMaxEntry,
  type ResolvedMax,
} from "@/lib/strength/reference-max";
import { loadFromInput, loadNumber, type UnitPreference } from "@/lib/units";

/**
 * The best-lifts, sex and bodyweight step, as pure decisions (docs/onboarding.md).
 *
 * Asked of an athlete once, in /welcome after the coach-or-athlete choice, and
 * offered once to an athlete who predates it as a card on Today. Everything in
 * it is optional. Nothing here touches the network: which lifts to ask about,
 * what a typed number means, whether the card shows, and the words.
 *
 * Three rules shape it, all Joey's (11 Dec 2026):
 *
 *  - A max typed here is the athlete's own word, not proven in the app. It is
 *    stored with a marker and shown with one (lib/strength/reference-max.ts),
 *    and never prices a percentage, counts as a record or feeds DOTS.
 *  - The reference-max table is append-only and a newer row wins, so a lift
 *    that already has a row from anyone is never asked about again: a coach's
 *    earlier number must not be shadowed by an athlete's later one.
 *  - Bodyweight is health data (docs/health-consent-gate.md). It is asked only
 *    while the athlete holds the health consent, and the write goes through the
 *    same path as the Bodyweight screen, which refuses without it.
 */

/** The words, in one place so the screen, the card and the tests cannot drift. */
export const STATS_COPY = {
  title: "Add your numbers",
  intro:
    "Your heaviest single on each lift, your sex and your bodyweight. Every part is optional, and you can add any of it later on Me.",
  liftsHeading: "Heaviest single you have ever lifted",
  /** The athlete-side label on a number nobody has proven in the app. */
  reportedNote: "Reported by you, not yet proven in the app",
  reportedHelp: "It won’t set your percentages, count as a record or feed your DOTS score.",
  /** The badge a coach, or anyone but the athlete, sees on the same number. */
  badge: "self-reported",
  badgeTitle: "Reported by the athlete, not yet proven in the app",
  sexHeading: "Sex",
  sexReason: "Used to work out your DOTS score. Your coach can see it.",
  bodyweightHeading: "Bodyweight",
  bodyweightOff:
    "Bodyweight stays off because you have not agreed to share health data. You can change this in Me.",
  bodyweightUnknown: "Bodyweight is off for now. You can add it in Me.",
  save: "Save and continue",
  skip: "Skip this step",
  saved: "Saved.",
  notSaved: "Couldn’t save that. You can add it later on Me.",
  loadFailed: "Couldn’t load this just now. You can add these any time on Me.",
  card: {
    title: "Add your best lifts, sex and bodyweight",
    body: "It takes a minute and every part is optional.",
    add: "Add them",
    dismiss: "Not now",
  },
} as const;

// --- which lifts to ask about -------------------------------------------------

export interface LiftSlot {
  lift: CompetitionLift;
  label: string;
  exerciseId: string;
  /**
   * Any row on this lift, from anyone, of any kind, dated any day, proven or
   * not. The one test for "do not ask": a coach's earlier row must never be
   * shadowed by a newer athlete row, and a future-dated one counts too.
   */
  hasRow: boolean;
  /** Proven in the app or by a coach's test. Shown first. */
  proven: ResolvedMax | null;
  /** The coach's training max, shown for context. */
  training: ResolvedMax | null;
  /** The athlete's own unproven word. Kept visible beside a proven figure. */
  reported: ResolvedMax | null;
}

/**
 * One slot per competition lift the library has, in competition order.
 *
 * Matched the way DOTS matches (`is_global`, exact normalised name), so an
 * athlete's hand-typed "Squat" is never taken for the competition squat. A
 * lift the library lacks has no slot, and so is neither asked nor counted
 * missing: an unseeded instance must not nag about something it cannot store.
 */
export function liftSlots(
  entries: readonly ReferenceMaxEntry[],
  exercises: readonly Exercise[],
  asOf: Date,
): LiftSlot[] {
  const slots: LiftSlot[] = [];
  for (const lift of COMPETITION_LIFTS) {
    const exercise = exercises.find((e) => e.isGlobal && e.normalisedName === lift);
    if (!exercise) continue;
    const rows = entries.filter((e) => e.exerciseId === exercise.id);
    const maxes = resolveMaxes(rows, asOf);
    slots.push({
      lift,
      label: LIFT_LABELS[lift],
      exerciseId: exercise.id,
      hasRow: rows.length > 0,
      proven: maxes.tested,
      training: maxes.training,
      reported: maxes.reported,
    });
  }
  return slots;
}

/** The lifts the step asks about: those with no row at all. */
export const askableLifts = (slots: readonly LiftSlot[]): LiftSlot[] => slots.filter((slot) => !slot.hasRow);

export type ExistingLine =
  | { kind: "tested" | "training" | "reported"; valueKg: number }
  /** A row exists but none is in effect yet (dated ahead). Said, not hidden. */
  | { kind: "set" };

/**
 * What a lift that already has a row shows, read-only, in the order that
 * matters: the proven figure first, then the coach's training max, then the
 * athlete's own word as history beneath them.
 */
export function existingLines(slot: LiftSlot): ExistingLine[] {
  const lines: ExistingLine[] = [];
  if (slot.proven) lines.push({ kind: "tested", valueKg: slot.proven.valueKg });
  if (slot.training) lines.push({ kind: "training", valueKg: slot.training.valueKg });
  if (slot.reported) lines.push({ kind: "reported", valueKg: slot.reported.valueKg });
  if (lines.length === 0 && slot.hasRow) lines.push({ kind: "set" });
  return lines;
}

// --- what is still missing ----------------------------------------------------

export interface StatsGaps {
  lifts: CompetitionLift[];
  sex: boolean;
  bodyweight: boolean;
}

export interface GapInput {
  slots: readonly LiftSlot[];
  sex: Sex | null;
  /** Any weigh-in at all. */
  hasBodyweight: boolean;
  /** The athlete holds the health consent, so bodyweight can be asked. Not asked, not missing. */
  bodyweightAsked: boolean;
}

export function statsGaps(input: GapInput): StatsGaps {
  return {
    lifts: askableLifts(input.slots).map((slot) => slot.lift),
    sex: input.sex === null,
    bodyweight: input.bodyweightAsked && !input.hasBodyweight,
  };
}

export const hasGaps = (gaps: StatsGaps): boolean => gaps.lifts.length > 0 || gaps.sex || gaps.bodyweight;

export interface CardInput {
  /** Has athletes linked or has ever chosen coach mode. */
  isCoach: boolean;
  /** Finished, skipped or dismissed already (the account pref). */
  promptDone: boolean;
  gaps: StatsGaps;
}

/**
 * Whether Today shows the card. Never to a coach, never again after "Not now"
 * or after the welcome step was finished or skipped, and not to an athlete who
 * has nothing left to give it.
 */
export const showStatsCard = ({ isCoach, promptDone, gaps }: CardInput): boolean =>
  !isCoach && !promptDone && hasGaps(gaps);

// --- reading the form ----------------------------------------------------------

export type StatsField = CompetitionLift | "sex" | "bodyweight";

export interface StatsDraft {
  unit: UnitPreference;
  lifts: Partial<Record<CompetitionLift, string>>;
  sex: Sex | null;
  bodyweight: string;
}

/** Which fields are on screen. A field that is not asked is not read, whatever the draft holds. */
export interface StatsAsk {
  lifts: readonly CompetitionLift[];
  sex: boolean;
  bodyweight: boolean;
}

export interface StatsPlan {
  maxes: { lift: CompetitionLift; valueKg: number }[];
  sex: Sex | null;
  /** As typed, so the write can hand the same number and unit to the Bodyweight path. */
  bodyweight: { value: number; unit: UnitPreference; weightKg: number } | null;
}

export type StatsRead =
  | { ok: true; plan: StatsPlan }
  | { ok: false; errors: Partial<Record<StatsField, string>> };

const NUMBER = /^\d+(\.\d+)?$/;

/**
 * A typed lift weight in the athlete's unit, as the kilos to store.
 *
 * Empty is a skip, not an error. A comma is a decimal point and a trailing
 * "kg" or "lb" matching the toggle is tolerated. Over 600 kg is refused, the
 * same cap as the route, in the unit the athlete is using; the route checks
 * again because a browser is not a boundary.
 */
export function readLiftWeight(
  raw: string,
  unit: UnitPreference,
): { ok: true; valueKg: number | null } | { ok: false; message: string } {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(unit === "kg" ? /\s*kgs?$/ : /\s*lbs?$/, "")
    .replace(",", ".");
  if (cleaned === "") return { ok: true, valueKg: null };
  if (!NUMBER.test(cleaned)) return { ok: false, message: "That isn’t a number." };
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value <= 0) return { ok: false, message: "A max has to be more than zero." };

  const valueKg =
    unit === "lb" ? loadFromInput(Math.round(value * 10) / 10, "lb") : Math.round(value * 100) / 100;
  if (valueKg > MAX_PLAUSIBLE_MAX_KG) {
    return {
      ok: false,
      message: `A max over ${loadNumber(MAX_PLAUSIBLE_MAX_KG, unit)} ${unit} is a typo. Check the decimal point.`,
    };
  }
  return { ok: true, valueKg };
}

/**
 * What submitting the form means. No blocking validation beyond sanity: a
 * blank field is skipped, a field that is not on screen is ignored, and the
 * only refusals are numbers that cannot be right.
 */
export function readStats(draft: StatsDraft, ask: StatsAsk): StatsRead {
  const errors: Partial<Record<StatsField, string>> = {};
  const maxes: StatsPlan["maxes"] = [];

  for (const lift of ask.lifts) {
    const read = readLiftWeight(draft.lifts[lift] ?? "", draft.unit);
    if (!read.ok) errors[lift] = read.message;
    else if (read.valueKg !== null) maxes.push({ lift, valueKg: read.valueKg });
  }

  let bodyweight: StatsPlan["bodyweight"] = null;
  if (ask.bodyweight) {
    const cleaned = draft.bodyweight.trim().replace(",", ".");
    if (cleaned !== "") {
      const value = NUMBER.test(cleaned) ? Number(cleaned) : Number.NaN;
      const checked = checkWeight(value, draft.unit);
      if (checked.ok) bodyweight = { value, unit: draft.unit, weightKg: checked.weightKg };
      else errors.bodyweight = weightRejectionMessage(checked, draft.unit);
    }
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, plan: { maxes, sex: ask.sex ? draft.sex : null, bodyweight } };
}

/** Nothing typed or chosen: submitting it is the same as skipping. */
export const isEmptyPlan = (plan: StatsPlan): boolean =>
  plan.maxes.length === 0 && plan.sex === null && plan.bodyweight === null;
