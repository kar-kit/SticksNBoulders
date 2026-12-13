import { nextSetSuggestion, percentLineSuggestion } from "./suggestion-gate";
import { setTargetFor } from "./set-targets";
import { loadIn } from "@/lib/units";

// 170 x 5 @ RPE 7 is eight reps from failure; 5 @ RPE 8 is seven. The ratio
// lands on 175.9, rounded down to 175 -- the same worked example as
// docs/suggestions.md.
const logged = { loadKg: 170, reps: 5, rpe: 7, isWarmup: false };
const target = { reps: 5, rpe: 8 as const };

describe("the coach's gate on next-set suggestions", () => {
  it("lets the engine's answer through when the coach chose direct", () => {
    expect(nextSetSuggestion("direct", logged, target)).toEqual({
      loadKg: 175,
      reps: 5,
      fromRpe: 7,
      fromLoadKg: 170,
    });
  });

  it("lets nothing through when the coach holds them, whatever the engine would say", () => {
    expect(nextSetSuggestion("held", logged, target)).toBeNull();
  });

  it("suggests nothing without a target, in either mode: there is no default target", () => {
    expect(nextSetSuggestion("direct", logged, null)).toBeNull();
    expect(nextSetSuggestion("held", logged, null)).toBeNull();
  });

  it("still applies every refusal the engine makes", () => {
    expect(nextSetSuggestion("direct", { ...logged, rpe: null }, target)).toBeNull();
    expect(nextSetSuggestion("direct", { ...logged, isWarmup: true }, target)).toBeNull();
  });
});

describe("for an athlete who trains in pounds", () => {
  it("hands the unit to the engine, so the suggestion lands on pound plates", () => {
    // 175.9 kg is 387.7 lb: 385 on pound plates, where kilo plates give 175 kg (385.8 lb).
    const suggestion = nextSetSuggestion("direct", logged, target, "lb");
    expect(loadIn(suggestion!.loadKg, "lb")).toBe(385);
  });
});

describe("an RPE line with the Reps cell blank, aimed at the logged reps", () => {
  const blankRepsLine = {
    prescriptionId: "l1", exerciseId: "squat", setNumber: 2, totalSets: 3, loadKg: null, reps: null,
    repMax: null, rpe: 8 as const, kind: "rpe" as const, display: "RPE 8", synced: false, unresolved: false,
    anchor: null, snapshot: "RPE 8",
  };
  const aimed = (reps: number) => setTargetFor(blankRepsLine, reps);

  it("'@8' after 100 x 2 @ RPE 6 behaves like '2 x @8': 105, and the reps stay 2", () => {
    expect(nextSetSuggestion("direct", { loadKg: 100, reps: 2, rpe: 6, isWarmup: false }, aimed(2))).toEqual({
      loadKg: 105,
      reps: 2,
      fromRpe: 6,
      fromLoadKg: 100,
    });
    // Same answer as the line written with the reps in.
    expect(nextSetSuggestion("direct", { loadKg: 100, reps: 2, rpe: 6, isWarmup: false }, { reps: 2, rpe: 8 })).toEqual(
      nextSetSuggestion("direct", { loadKg: 100, reps: 2, rpe: 6, isWarmup: false }, aimed(2)),
    );
  });

  it("keeps suggestLoad's span limit: 60 x 3 @ RPE 5 is three reps-in-reserve from the target, so nothing", () => {
    expect(nextSetSuggestion("direct", { loadKg: 60, reps: 3, rpe: 5, isWarmup: false }, aimed(3))).toBeNull();
  });

  it("offers nothing when held", () => {
    expect(nextSetSuggestion("held", { loadKg: 100, reps: 2, rpe: 6, isWarmup: false }, aimed(2))).toBeNull();
  });
});

describe("the gate on the default-target suggestion (percentage-only, blank load, free logging)", () => {
  const set = { loadKg: 100, reps: 2, rpe: 6, isWarmup: false };

  it("lets 100 x 2 @ RPE 6 through when direct: 105, same reps, marked from the set", () => {
    expect(percentLineSuggestion("direct", set)).toEqual({ loadKg: 105, reps: 2, fromRpe: 6, fromLoadKg: 100 });
  });

  it("lets nothing through when held", () => {
    expect(percentLineSuggestion("held", set)).toBeNull();
  });

  it("refuses RPE 8 or higher, a failed set, a warm-up, an unrated set", () => {
    expect(percentLineSuggestion("direct", { ...set, rpe: 8 })).toBeNull();
    expect(percentLineSuggestion("direct", { ...set, rpe: 9.5 })).toBeNull();
    expect(percentLineSuggestion("direct", { ...set, failed: true })).toBeNull();
    expect(percentLineSuggestion("direct", { ...set, isWarmup: true })).toBeNull();
    expect(percentLineSuggestion("direct", { ...set, rpe: null })).toBeNull();
  });

  it("caps at +10% of the logged load and offers only upward", () => {
    // 100 x 2 @ RPE 4 reads as +14%; the cap holds it to 110.
    expect(percentLineSuggestion("direct", { ...set, rpe: 4 })?.loadKg).toBe(110);
  });
});
