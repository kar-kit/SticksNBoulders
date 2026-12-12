import { isCardioSet } from "@/lib/logging/cardio";
import { MAX_REPS_TO_FAILURE, repsToFailure } from "./e1rm";
import { offerStepKg, type EasyLoggedSet } from "./easy-set-offer";
import { roundToLoadable } from "./plates";
import type { UnitPreference } from "@/lib/units";

/**
 * The next set on a percentage-only line, from the set the athlete just did.
 *
 * "1 x 1 @ 75%" names a weight and no RPE, so the engine in suggestion.ts has
 * no target to aim at and stays out (docs/suggestions.md, "There is
 * deliberately no default target"). That left an athlete who lifts 100 x 2 at
 * RPE 6 on such a line with a plain repeat of 100 x 2. This is the missing
 * case, and the "no default target" rule is relaxed for this one kind of line
 * only, by naming the default instead of leaving it implicit.
 *
 * ## The rule
 *
 * Aim the next set at `DEFAULT_TARGET_RPE_PERCENT_LINES` for the same reps,
 * and scale the logged load by the engine's own ratio: `(37 - to) / (37 -
 * from)` in reps-to-failure, the Brzycki shape `suggestLoad` uses, so the
 * estimated max cancels and only the shape of the curve matters. It does not
 * go through `estimateOneRepMax`, which refuses an RPE under 6: an athlete who
 * calls a set RPE 4 has said it was easy, and this is the answer to that.
 *
 * Unlike `suggestLoad` there is no span limit. The reach is bounded by the cap
 * below instead, which is the honest bound when the anchor is an easy set.
 *
 * ## Why it only ever offers more
 *
 * A set that was already at or past the default target (RPE 8 and up) gets no
 * suggestion, and the row repeats the set (prefill rule 3), which for a set
 * that hard is the conservative answer. Suggesting lighter on a percentage
 * line would argue with a plan whose only instruction is a percentage.
 *
 * Pure. No client, no network, no clock.
 */

/**
 * The RPE a percentage-only line is aimed at: 8.
 *
 * [Inference] A coach who writes only a percentage is not asking for a grinder,
 * and 8 is the middle of the coach's working scale (6 to 10), two reps from
 * failure. [SME to confirm] with Ruairi; one constant.
 */
export const DEFAULT_TARGET_RPE_PERCENT_LINES = 8;

/**
 * The most the suggestion may add to the LOGGED load: +10%.
 *
 * [Inference] A guess wearing a number, like `MAX_SUGGESTION_SPAN`. The anchor
 * can be an RPE 4 that an athlete cannot tell from a 5 by feel, and without a
 * span limit a literal reading would run far ahead (100 x 2 at RPE 4 reads as
 * +14%). Capping the reach at a tenth of what was actually lifted keeps a
 * stray answer to a couple of plates on a heavy lift. [SME to confirm].
 */
export const MAX_PERCENT_LINE_UPLIFT = 0.1;

/** The lowest RPE this reads: 4. A 3 is a warm-up in all but name (set.ts). */
export const MIN_PERCENT_LINE_RPE = 4;

export interface PercentLineSuggestion {
  /** What to put on the bar, floored to something loadable. */
  loadKg: number;
  /** The set it came from, shown as "suggested from RPE 6 @ 100". */
  fromRpe: number;
  fromLoadKg: number;
  reps: number;
  /** The +10% cap decided the number rather than the set. */
  capped: boolean;
}

export function suggestForPercentLine(
  logged: EasyLoggedSet,
  unit: UnitPreference = "kg",
): PercentLineSuggestion | null {
  if (isCardioSet(logged)) return null;
  if (logged.isWarmup || logged.failed) return null;
  const rpe = logged.rpe;
  if (typeof rpe !== "number" || !Number.isFinite(rpe) || rpe < MIN_PERCENT_LINE_RPE || rpe > 10) return null;
  if (!Number.isFinite(logged.loadKg) || logged.loadKg <= 0) return null;
  if (!Number.isInteger(logged.reps) || logged.reps < 1) return null;

  const from = repsToFailure(logged.reps, rpe);
  const to = repsToFailure(logged.reps, DEFAULT_TARGET_RPE_PERCENT_LINES);
  if (from > MAX_REPS_TO_FAILURE || to < 1) return null;
  // At or past the target already: nothing to add.
  if (from <= to) return null;

  const wanted = roundToLoadable(logged.loadKg * ((37 - to) / (37 - from)), unit);
  const ceiling = roundToLoadable(logged.loadKg * (1 + MAX_PERCENT_LINE_UPLIFT), unit);
  const loadKg = Math.min(wanted, ceiling);
  // Up only, and by a step the athlete can load.
  if (loadKg - logged.loadKg < offerStepKg(unit) - 1e-6) return null;
  return { loadKg, fromRpe: rpe, fromLoadKg: logged.loadKg, reps: logged.reps, capped: wanted > ceiling };
}
