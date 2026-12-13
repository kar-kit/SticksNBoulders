import { isCardioSet } from "@/lib/logging/cardio";
import { isEstimableRpe, MAX_REPS_TO_FAILURE, repsToFailure } from "./e1rm";
import { offerStepKg, type EasyLoggedSet } from "./easy-set-offer";
import { roundToLoadable } from "./plates";
import { MAX_SUGGESTION_SPAN } from "./suggestion";
import type { UnitPreference } from "@/lib/units";

/**
 * A heavier load for a set still to do, because the set before it was rated
 * easier than the coach's plan said it would be.
 *
 * Joey, 13 Dec 2026: 60% @6, 80% @8 and 95% @9.5, one rep each. Set 2 (127.5)
 * was logged at RPE 6 where 8 was prescribed, and set 3 stayed on 150. "150 @
 * 9.5 only made sense if 127.5 had been RPE 8." The plan priced set 3 off the
 * stored training max on the assumption that set 2 would feel like an 8; set 2
 * said otherwise, so set 3 should reprice to still land on its own RPE.
 *
 * ## Why no existing path did it
 *
 * - The session max (`chooseBasis`) only ever overrides the stored max
 *   UPWARD and absolutely: 127.5 @ 6 estimates 143 kg, under the stored 160,
 *   so it prices nothing.
 * - The easy-set offer needs an RPE under 6 and a bare percentage line.
 * - `suggestLoad` refuses a target more than `MAX_SUGGESTION_SPAN` reps-to-
 *   failure from the set just done, and 6 to 9.5 is 3.5.
 * - The default-target suggestion is for lines with no RPE of their own.
 *
 * ## The rule
 *
 * Read the logged set against the RPE the PLAN gave that slot, not against a
 * fixed number: the same load and reps, at the prescribed RPE, would have
 * needed `(37 - to) / (37 - from)` times the weight, where `from` and `to` are
 * the reps-to-failure at the logged and at the prescribed RPE. Every later
 * untouched row on a capped line gets its own planned load times that factor,
 * floored to a plate. Brzycki, the curve everything else here uses
 * (suggestion.ts): the estimated max cancels, so only its shape over a short
 * span matters. For Joey's case that is 34/32 = 1.0625, so 150 becomes 157.5.
 * [Inference] The RTS chart reads 1 @ 6 as about 86% and 1 @ 8 as 92.2%, which
 * is about 1.07, so 160; the product has not adopted that curve (Order 26), and
 * a suggestion must not depend on which one wins, so this follows suggest.ts.
 *
 * ## Why it only ever offers more, and how far
 *
 * Upward only. A set rated harder than prescribed is a tired day, which is the
 * athlete's call and not an estimate's (the same stance as `chooseBasis`); a
 * set at the prescribed RPE confirms the plan. +10% of the PLANNED load at
 * most (`MAX_PLAN_RELATIVE_UPLIFT`, the easy-set offer's cap), and no further
 * than `MAX_SUGGESTION_SPAN` reps-to-failure between the rated and the
 * prescribed RPE. A suggestion under one loadable step is nothing anyone can
 * load, so it is not made.
 *
 * ## What it leaves alone
 *
 * An RPE under 6 ("easy"): that is the easy-set offer's, and it anchors no
 * estimate (F10), so this one stays out and the two never stack. A failed,
 * warm-up, unrated, cardio or zero-load set. Which rows may take it, and which
 * set speaks, is decided by `prescribeNewRows`; the coach's switch by
 * `planRelativeSuggestion` in lib/logging/suggestion-gate.ts. Whether the
 * logged set was a fair test of the coach's number for its slot (a capped slot,
 * lifted at about the planned load, at about the row's reps) is `planRelativeFor`'s
 * call too: this file reads the RPE and nothing else about the slot.
 *
 * The factor tops out at 27/25, +8% (8 reps @ 6 where 8 was prescribed), so the
 * +10% cap below is a backstop that never binds under the span.
 *
 * Pure. No client, no network, no clock.
 */

/**
 * The most the suggestion may add to the row's planned load: +10%.
 *
 * [Inference] A guess wearing a number, as `MAX_EASY_SET_UPLIFT` is: one tap of
 * an RPE sheet is the whole evidence, and a tenth of the coach's number is a
 * couple of plates on a heavy lift. [SME to confirm] with Ruairi.
 */
export const MAX_PLAN_RELATIVE_UPLIFT = 0.1;

export interface PlanRelativeSuggestion {
  /** What to put on the bar, floored to something loadable. */
  loadKg: number;
  /** The set it was derived from, shown as "suggested from RPE 6 @ 127.5". */
  fromRpe: number;
  fromLoadKg: number;
  /** `(37 - to) / (37 - from)`: how much heavier the logged set should have been. */
  factor: number;
  /** The +10% cap decided the number rather than the set. */
  capped: boolean;
}

/**
 * The load for a later row, or null when there is nothing honest to say.
 *
 * `prescribedRpe` is the RPE the plan gave the slot the logged set filled;
 * `plannedKg` is the later row's own planned load, what it would carry if the
 * set before it had gone to plan.
 */
export function suggestFromPlanRelative(
  logged: EasyLoggedSet,
  prescribedRpe: number,
  plannedKg: number,
  unit: UnitPreference = "kg",
): PlanRelativeSuggestion | null {
  if (isCardioSet(logged) || logged.isWarmup || logged.failed) return null;
  if (!isEstimableRpe(logged.rpe)) return null;
  if (!Number.isFinite(logged.loadKg) || logged.loadKg <= 0) return null;
  if (!Number.isInteger(logged.reps) || logged.reps < 1) return null;
  if (!Number.isFinite(prescribedRpe) || prescribedRpe > 10) return null;
  if (!Number.isFinite(plannedKg) || plannedKg <= 0) return null;
  // Rated at or above what the plan said: nothing easier to hear.
  if (logged.rpe >= prescribedRpe) return null;

  const from = repsToFailure(logged.reps, logged.rpe);
  const to = repsToFailure(logged.reps, prescribedRpe);
  if (from > MAX_REPS_TO_FAILURE || to < 1) return null;
  if (from - to > MAX_SUGGESTION_SPAN) return null;

  const factor = (37 - to) / (37 - from);
  const wanted = roundToLoadable(plannedKg * factor, unit);
  const ceiling = roundToLoadable(plannedKg * (1 + MAX_PLAN_RELATIVE_UPLIFT), unit);
  const loadKg = Math.min(wanted, ceiling);
  // Up only, and by a step the athlete can load. The slack keeps exactly one
  // plate pair from failing on float noise.
  if (loadKg - plannedKg < offerStepKg(unit) - 1e-6) return null;
  return { loadKg, fromRpe: logged.rpe, fromLoadKg: logged.loadKg, factor, capped: wanted > ceiling };
}
