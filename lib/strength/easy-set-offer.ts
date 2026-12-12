import { isCardioSet, type CardioValues } from "@/lib/logging/cardio";
import { MAX_REPS_TO_FAILURE, MIN_ESTIMABLE_RPE } from "./e1rm";
import { LOADABLE_INCREMENT_KG, roundToLoadable } from "./plates";
import { loadFromInput, type UnitPreference } from "@/lib/units";

/**
 * A heavier load, offered on a percentage line, when an earlier working set
 * the same day was too easy to estimate from.
 *
 * Joey: "75 percent of my one rep squat is 140 but that should only be
 * informed by my previous sets in the workout if they are low enough RPE."
 * A line such as "1 x 1 @ 75%" prices off the stored training max, and a
 * training max can sit a long way under what the athlete is good for today.
 *
 * ## Why this is a separate mechanism from the session max
 *
 * `resolveExercise` already reprices a default-basis percentage off today's
 * best estimated max once the athlete logs a set that `estimateOneRepMax`
 * accepts, which means an RPE of 6 or above. That path is untouched. What it
 * cannot do is hear "easy": an RPE under 6 is refused (`MIN_ESTIMABLE_RPE`,
 * F10), so a set logged at RPE 4 moves nothing and the percentage stays on the
 * stale max. This module owns exactly that case, so the two cannot both fire:
 * a set it accepts is one the session max would have refused, and the screen
 * only asks it for a row the session max left on the stored max.
 *
 * ## The rule for an RPE under 6
 *
 * [Fact] docs/rpe-chart.md: the published chart starts at RPE 6.5, so it
 * cannot price RPE 3, 4 or 5. [Inference] The Brzycki curve the rest of the
 * product uses could be fed a literal 10 - RPE reps in reserve, but F10 is the
 * reason it is not: "easy" is an honest answer and not a count, accuracy of
 * reserve estimates falls away far from failure, and 100 x 5 @ RPE 4 read
 * literally would claim the same max as 100 x 11 to failure.
 *
 * So an easy set is read at the most it can honestly say: **at least four reps
 * in reserve** (`EASY_SET_RESERVE`, the reserve of RPE 6), whether the athlete
 * tapped 5, 4 or 3. That is a floor on how strong they are, never a count, and
 * it lets a set that is easy for the prescribed weight raise the offer without
 * letting a stray "3" inflate it.
 *
 * ## Why it only ever offers more
 *
 * It offers a heavier load and nothing else. The coach's number stays the
 * planned value and is never replaced; a lighter figure would argue with the
 * coach to hold the athlete back, which is a worse trade than leaving the
 * prescription alone. Never below prescribed, and only when the offer clears
 * one loadable step (`offerStepKg`), because a 1 kg difference is not a
 * suggestion anyone can load.
 *
 * Pure. No client, no network, no clock.
 */

/**
 * Reps in reserve an easy set is credited with: four, the reserve at RPE 6.
 *
 * [Inference] A deliberate floor, not a measurement. The coach scale starts
 * at 6 (`PrescribableRpe`), so no RPE the product can prescribe or estimate
 * from claims more reserve than this; reading RPE 3 to 5 at the same four
 * keeps the offer inside the range the rest of the product trusts.
 * [SME to confirm] with Ruairi.
 */
export const EASY_SET_RESERVE = 4;

/**
 * The most an offer may add to the prescribed load: +10%.
 *
 * [Inference] A guess wearing a number, in the same sense as
 * `MAX_SUGGESTION_SPAN` (docs/suggestions.md). One easy set is one tap of an
 * RPE sheet that cannot tell 4 from 5 by feel; capping the reach at a tenth
 * of the coach's number means a single stray answer can move the bar by at
 * most a couple of plates on a heavy lift (112.5 offers at most 122.5), and a
 * set that really was that easy is still pointed the right way.
 * [SME to confirm] with Ruairi.
 */
export const MAX_EASY_SET_UPLIFT = 0.1;

/** The set the athlete just did. */
export interface EasyLoggedSet extends CardioValues {
  loadKg: number;
  reps: number;
  /** Null when the athlete answered "Not sure". */
  rpe: number | null;
  isWarmup?: boolean;
  failed?: boolean;
}

/** The percentage line the offer sits beside, already priced by the coach's rule. */
export interface PercentLine {
  /** The percent as written: 75 for "75%". */
  percent: number;
  /** What it resolved to against the stored max, floored to a plate. */
  loadKg: number;
}

export interface EasySetOffer {
  /** What to put on the bar, floored to something loadable. */
  loadKg: number;
  /** The set it was derived from, shown as provenance. */
  fromRpe: number;
  fromLoadKg: number;
  /** The +10% cap decided the number rather than the set. */
  capped: boolean;
}

/** One loadable step in the athlete's unit, in kilos: 2.5 kg, or 5 lb. */
export const offerStepKg = (unit: UnitPreference = "kg"): number =>
  unit === "lb" ? loadFromInput(5, "lb") : LOADABLE_INCREMENT_KG;

/** Whether this is a set the session max could not hear: a working set logged under RPE 6. */
export const isEasySet = (set: EasyLoggedSet): boolean =>
  !isCardioSet(set) &&
  !set.isWarmup &&
  !set.failed &&
  typeof set.rpe === "number" &&
  Number.isFinite(set.rpe) &&
  set.rpe < MIN_ESTIMABLE_RPE &&
  Number.isFinite(set.loadKg) &&
  set.loadKg > 0 &&
  Number.isInteger(set.reps) &&
  set.reps >= 1;

/**
 * The heavier load an easy set supports on a percentage line, or null.
 *
 * Null whenever there is nothing honest to say: the set is not an easy
 * working set (an RPE of 6 or more is the session max's, a warm-up, a miss,
 * "not sure", cardio and bodyweight-at-0 are refused), the reps sit past the
 * curve's range, or the offer does not clear one loadable step above what the
 * coach prescribed.
 */
export function offerFromEasySet(
  logged: EasyLoggedSet,
  line: PercentLine,
  unit: UnitPreference = "kg",
): EasySetOffer | null {
  if (!isEasySet(logged)) return null;
  if (!Number.isFinite(line.percent) || line.percent <= 0) return null;
  if (!Number.isFinite(line.loadKg) || line.loadKg <= 0) return null;

  const total = logged.reps + EASY_SET_RESERVE;
  if (total > MAX_REPS_TO_FAILURE) return null;
  // Brzycki on reps-to-failure, the curve estimateOneRepMax uses.
  const e1rm = (logged.loadKg * 36) / (37 - total);
  const wanted = roundToLoadable((line.percent / 100) * e1rm, unit);
  const ceiling = roundToLoadable(line.loadKg * (1 + MAX_EASY_SET_UPLIFT), unit);
  const loadKg = Math.min(wanted, ceiling);

  // Up only, and by a step the athlete can actually load. The small slack
  // keeps a step that is exactly one plate pair from failing on float noise.
  if (loadKg - line.loadKg < offerStepKg(unit) - 1e-6) return null;
  return { loadKg, fromRpe: logged.rpe as number, fromLoadKg: logged.loadKg, capped: wanted > ceiling };
}
