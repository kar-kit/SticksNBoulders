import { loadFromInput, loadIn } from "@/lib/units";
import { LOGGED_RPE_VALUES } from "@/lib/logging/set";
import { offerStepKg, type EasyLoggedSet } from "./easy-set-offer";
import {
  DEFAULT_TARGET_RPE_PERCENT_LINES,
  MAX_PERCENT_LINE_UPLIFT,
  suggestForPercentLine,
} from "./percent-line-suggestion";

const set = (loadKg: number, reps: number, rpe: number | null, over: Partial<EasyLoggedSet> = {}): EasyLoggedSet => ({
  loadKg,
  reps,
  rpe,
  ...over,
});

describe("the next set on a percentage-only line", () => {
  it("Joey's case: 100 x 2 at RPE 6 gives a heavier set, not a repeat", () => {
    // Four reps from failure down to two: 100 x 33/31 = 106.5, floored to 105.
    expect(suggestForPercentLine(set(100, 2, 6))).toEqual({
      loadKg: 105,
      fromRpe: 6,
      fromLoadKg: 100,
      reps: 2,
      capped: false,
    });
  });

  it("aims at RPE 8 for the same reps", () => {
    expect(DEFAULT_TARGET_RPE_PERCENT_LINES).toBe(8);
    // 5 @ 7 is three from failure, 5 @ 8 is two: 170 x 30/29 = 175.9, floored to 175.
    expect(suggestForPercentLine(set(170, 5, 7))).toMatchObject({ loadKg: 175, reps: 5 });
  });

  it("reads RPE 4 and 5, which estimateOneRepMax refuses", () => {
    expect(suggestForPercentLine(set(100, 2, 5))?.loadKg).toBe(110);
    expect(suggestForPercentLine(set(100, 2, 4))?.loadKg).toBe(110);
  });

  it("caps the uplift at +10% of the logged load", () => {
    // A literal reading of 100 x 2 at RPE 4 would be 114.
    expect(suggestForPercentLine(set(100, 2, 4))).toMatchObject({ loadKg: 110, capped: true });
    expect(MAX_PERCENT_LINE_UPLIFT).toBe(0.1);
  });

  it("is upward only: a set at or past RPE 8 gets nothing, never a lighter load", () => {
    for (const rpe of [8, 8.5, 9, 9.5, 10]) expect(suggestForPercentLine(set(150, 3, rpe))).toBeNull();
    // Would be lighter if the direction were allowed: 3 @ 9.5 aimed down to 3 @ 8.
    for (const loadKg of [60, 100, 140, 200]) {
      for (const reps of [1, 2, 3, 5]) {
        for (const rpe of LOGGED_RPE_VALUES) {
          const suggestion = suggestForPercentLine(set(loadKg, reps, rpe));
          if (suggestion) expect(suggestion.loadKg).toBeGreaterThanOrEqual(loadKg + offerStepKg());
        }
      }
    }
  });

  it("needs a whole step: RPE 7.5 on a light set floors back onto the load", () => {
    // Half a rep nearer failure is a few percent: under one 2.5 kg step either way.
    expect(suggestForPercentLine(set(20, 3, 7.5))).toBeNull();
    expect(suggestForPercentLine(set(100, 3, 7.5))).toBeNull();
  });
});

describe("what it refuses", () => {
  it("refuses RPE 3 and under, a failed set, a warm-up, no RPE", () => {
    expect(suggestForPercentLine(set(100, 2, 3))).toBeNull();
    expect(suggestForPercentLine(set(100, 2, 6, { failed: true }))).toBeNull();
    expect(suggestForPercentLine(set(100, 2, 6, { isWarmup: true }))).toBeNull();
    expect(suggestForPercentLine(set(100, 2, null))).toBeNull();
  });

  it("refuses cardio and a bodyweight set at 0 kg, and reps out of range", () => {
    expect(suggestForPercentLine(set(0, 20, 6, { durationSeconds: 600, level: 3 }))).toBeNull();
    expect(suggestForPercentLine(set(0, 10, 6))).toBeNull();
    expect(suggestForPercentLine(set(100, 8, 5))).toBeNull();
    expect(suggestForPercentLine(set(100, 0, 6))).toBeNull();
  });
});

describe("in pounds", () => {
  it("floors to 5 lb and needs a 5 lb step", () => {
    const logged = set(loadFromInput(225, "lb"), 2, 6);
    const suggestion = suggestForPercentLine(logged, "lb");
    // 225 lb x 33/31 = 239.5, floored to 235.
    expect(suggestion && loadIn(suggestion.loadKg, "lb")).toBe(235);
  });
});
