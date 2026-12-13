import { loadFromInput, loadIn } from "@/lib/units";
import { MAX_PLAN_RELATIVE_UPLIFT, suggestFromPlanRelative } from "./plan-relative-suggestion";
import { MAX_SUGGESTION_SPAN } from "./suggestion";

/**
 * A set rated easier than the plan prescribed for its slot reprices the later
 * sets on a capped line upward. Pure arithmetic here; which rows may take it,
 * and the coach's switch, are tested where they live.
 */

const set = (over: Record<string, unknown> = {}) => ({ loadKg: 127.5, reps: 1, rpe: 6, ...over }) as never;

describe("Joey's case (13 Dec 2026): 127.5 @ RPE 6 where 8 was prescribed", () => {
  it("moves a planned 150 to 157.5: x34/32 on the Brzycki shape, floored to a 2.5 kg plate", () => {
    const result = suggestFromPlanRelative(set(), 8, 150);
    expect(result).toEqual({ loadKg: 157.5, fromRpe: 6, fromLoadKg: 127.5, factor: 34 / 32, capped: false });
    // 150 x 1.0625 = 159.375, and a plate pair does not go up to 160.
    expect(150 * (34 / 32)).toBeCloseTo(159.375);
  });

  it("scales whatever the later row's own planned load is", () => {
    expect(suggestFromPlanRelative(set(), 8, 144)?.loadKg).toBe(152.5);
    expect(suggestFromPlanRelative(set(), 8, 100)?.loadKg).toBe(105);
  });

  it("reads the same reps at both RPEs, whatever reps the plan named", () => {
    // 3 reps @ 6 is 7 from failure; @ 8 it is 5. 37-5 over 37-7.
    const result = suggestFromPlanRelative(set({ loadKg: 120, reps: 3 }), 8, 140);
    expect(result?.factor).toBeCloseTo(32 / 30);
    expect(result?.loadKg).toBe(147.5);
  });
});

describe("it only ever goes up", () => {
  it.each([
    ["at the prescribed RPE", 8],
    ["harder than prescribed", 9],
    ["at the very top", 10],
  ])("changes nothing for a set rated %s", (_, rpe) => {
    expect(suggestFromPlanRelative(set({ rpe }), 8, 150)).toBeNull();
  });

  it("changes nothing for a set one half-step under, when that is under one plate step", () => {
    // 7.5 vs 8 is half a rep: 150 x (37-3)/(37-3.5) = 152.2, which floors back to 150.
    expect(suggestFromPlanRelative(set({ rpe: 7.5 }), 8, 150)).toBeNull();
  });

  it("makes a suggestion for one RPE step under when it clears a plate step on a heavy lift", () => {
    expect(suggestFromPlanRelative(set({ rpe: 7 }), 8, 150)?.loadKg).toBe(152.5);
  });
});

describe("how far it reaches", () => {
  it("refuses a rated-to-prescribed gap wider than MAX_SUGGESTION_SPAN reps-to-failure", () => {
    // RPE 6 vs 9.5 is 3.5 reps apart, past the span of 2.
    expect(MAX_SUGGESTION_SPAN).toBe(2);
    expect(suggestFromPlanRelative(set(), 9.5, 150)).toBeNull();
    // Exactly the span is allowed.
    expect(suggestFromPlanRelative(set(), 8, 150)).not.toBeNull();
  });

  it("never adds more than 10% of the planned load, and the cap is the backstop to the span", () => {
    expect(MAX_PLAN_RELATIVE_UPLIFT).toBe(0.1);
    let seen = 0;
    for (const reps of [1, 2, 3, 5, 8]) {
      for (const rpe of [6, 6.5, 7, 7.5, 8, 8.5, 9]) {
        for (const prescribed of [6.5, 7, 8, 8.5, 9, 9.5, 10]) {
          for (const planned of [60, 100, 142.5, 200, 250]) {
            const result = suggestFromPlanRelative(set({ loadKg: 100, reps, rpe }), prescribed, planned);
            if (!result) continue;
            seen += 1;
            expect(result.loadKg).toBeLessThanOrEqual(planned * 1.1 + 1e-6);
            expect(result.loadKg).toBeGreaterThanOrEqual(planned + 2.5 - 1e-6);
            expect(result.capped).toBe(false);
          }
        }
      }
    }
    // Under a span of 2 and reps-to-failure up to 12 the largest factor is 27/25, +8%: the cap does not bind today.
    expect(seen).toBeGreaterThan(50);
  });

  it("the largest factor anywhere is 27/25, +8% (8 reps @ 6 where 8 was prescribed), still under the 10% cap", () => {
    let largest = 0;
    for (let reps = 1; reps <= 12; reps++) {
      for (let rpe = 6; rpe <= 10; rpe += 0.5) {
        for (let prescribed = 6; prescribed <= 10; prescribed += 0.5) {
          const result = suggestFromPlanRelative(set({ reps, rpe }), prescribed, 200);
          if (result) largest = Math.max(largest, result.factor);
        }
      }
    }
    expect(largest).toBeCloseTo(27 / 25, 9);
    expect(largest).toBeLessThan(1 + MAX_PLAN_RELATIVE_UPLIFT);
  });

  it("refuses reps past the curve's range", () => {
    expect(suggestFromPlanRelative(set({ reps: 10 }), 8, 150)).toBeNull();
  });
});

describe("plates", () => {
  it("floors to 2.5 kg for a kilo athlete: never a weight nobody can load, never above the exact figure", () => {
    for (const planned of [97.5, 112.5, 127.5, 143.7, 150, 172.5]) {
      const result = suggestFromPlanRelative(set(), 8, planned);
      if (!result) continue;
      expect(result.loadKg % 2.5).toBeCloseTo(0, 9);
      expect(result.loadKg).toBeLessThanOrEqual(planned * (34 / 32) + 1e-6);
    }
  });

  it("floors to 5 lb for a pound athlete: 300 lb planned gives 315 lb, not 318.75", () => {
    const planned = loadFromInput(300, "lb");
    const result = suggestFromPlanRelative(set(), 8, planned, "lb");
    expect(result).not.toBeNull();
    expect(loadIn(result!.loadKg, "lb")).toBe(315);
  });

  it("makes no suggestion that is under one loadable step above the plan", () => {
    // 100 x 1.0625 = 106.25 -> 105 clears 2.5; 40 x 1.0625 = 42.5 clears; 20 x 1.0625 = 21.25 -> 20.
    expect(suggestFromPlanRelative(set(), 8, 20)).toBeNull();
    expect(suggestFromPlanRelative(set(), 8, 100)?.loadKg).toBe(105);
    // In pounds a step is 5 lb: 100 lb x 1.0625 = 106.25 lb floors to 105 lb, which clears it.
    expect(loadIn(suggestFromPlanRelative(set(), 8, loadFromInput(100, "lb"), "lb")!.loadKg, "lb")).toBe(105);
    expect(suggestFromPlanRelative(set(), 8, loadFromInput(60, "lb"), "lb")).toBeNull();
  });
});

describe("sets that say nothing", () => {
  it.each([
    ["unrated", { rpe: null }],
    ["failed", { failed: true }],
    ["a warm-up", { isWarmup: true }],
    ["cardio", { durationSeconds: 1200, level: 8 }],
    ["zero load", { loadKg: 0 }],
    ["under RPE 6, which is the easy-set offer's and anchors no estimate", { rpe: 5 }],
    ["not an RPE at all", { rpe: 11 }],
    ["no reps", { reps: 0 }],
  ])("ignores %s", (_, over) => {
    expect(suggestFromPlanRelative(set(over), 8, 150)).toBeNull();
  });

  it("ignores a planned load or a prescribed RPE that is not a number", () => {
    expect(suggestFromPlanRelative(set(), Number.NaN, 150)).toBeNull();
    expect(suggestFromPlanRelative(set(), 8, 0)).toBeNull();
    expect(suggestFromPlanRelative(set(), 8, Number.NaN)).toBeNull();
  });
});
