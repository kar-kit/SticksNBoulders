import type { SuggestionMode } from "@/lib/coach/suggestion-mode";
import type { EasyLoggedSet } from "@/lib/strength/easy-set-offer";
import { suggestForPercentLine } from "@/lib/strength/percent-line-suggestion";
import { suggestFromPlanRelative } from "@/lib/strength/plan-relative-suggestion";
import { suggestLoad, type LoggedSet, type SetTarget } from "@/lib/strength/suggestion";
import type { UnitPreference } from "@/lib/units";
import type { Suggestion } from "./prefill";

/**
 * The single point a next-set load suggestion can enter the logger, and the
 * coach's switch on it (Order 28).
 *
 * Order 27 built the engine and left it unwired, because wiring it would have
 * answered "direct or held?" by default. With the switch in place it can be
 * wired, behind this gate:
 *
 * - **held** -- nothing, whatever the engine would say. The row repeats the
 *   set just logged (prefill rule 3), the behaviour before Order 27 existed.
 * - **direct** -- the engine's answer, which prefill ranks second and marks
 *   "suggested from RPE 7 @ 170". Always editable, never locked.
 *
 * Either way, no target means no suggestion. The engine deliberately has no
 * default target (docs/suggestions.md): the target RPE comes from a
 * prescription, and until the logger reads prescriptions (Order 22) there is
 * nothing to suggest toward. See set-targets.ts.
 *
 * Pure. The mode comes from the caller, which reads it from the link row or,
 * offline, from the last copy it saw.
 */
export function nextSetSuggestion(
  mode: SuggestionMode,
  logged: LoggedSet,
  target: SetTarget | null,
  unit: UnitPreference = "kg",
): Suggestion | null {
  if (mode !== "direct") return null;
  if (!target) return null;
  const suggestion = suggestLoad(logged, target, unit);
  if (!suggestion) return null;
  return {
    loadKg: suggestion.loadKg,
    reps: target.reps,
    fromRpe: suggestion.fromRpe,
    fromLoadKg: suggestion.fromLoadKg,
  };
}

/**
 * The same gate for a percentage-only line, which names no RPE to aim at
 * (lib/strength/percent-line-suggestion.ts). Held means nothing, as above.
 */
export function percentLineSuggestion(
  mode: SuggestionMode,
  logged: LoggedSet,
  unit: UnitPreference = "kg",
): Suggestion | null {
  if (mode !== "direct") return null;
  const suggestion = suggestForPercentLine(logged, unit);
  if (!suggestion) return null;
  return {
    loadKg: suggestion.loadKg,
    reps: suggestion.reps,
    fromRpe: suggestion.fromRpe,
    fromLoadKg: suggestion.fromLoadKg,
  };
}

/**
 * The same gate for a later set on a capped line, repriced because the set
 * before it was rated easier than the plan said (lib/strength/plan-relative-
 * suggestion.ts). Held means nothing, as above: the athlete's row keeps the
 * coach's own number.
 */
export function planRelativeSuggestion(
  mode: SuggestionMode,
  logged: EasyLoggedSet,
  prescribedRpe: number,
  plannedKg: number,
  unit: UnitPreference = "kg",
): Suggestion | null {
  if (mode !== "direct") return null;
  const suggestion = suggestFromPlanRelative(logged, prescribedRpe, plannedKg, unit);
  if (!suggestion) return null;
  return { loadKg: suggestion.loadKg, fromRpe: suggestion.fromRpe, fromLoadKg: suggestion.fromLoadKg };
}
