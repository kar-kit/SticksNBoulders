import { loadFromInput, loadIn } from "@/lib/units";
import { LOGGED_RPE_VALUES } from "@/lib/logging/set";
import { estimateOneRepMax } from "./e1rm";
import {
  EASY_SET_RESERVE,
  MAX_EASY_SET_UPLIFT,
  offerFromEasySet,
  offerStepKg,
  type EasyLoggedSet,
  type PercentLine,
} from "./easy-set-offer";
import { roundToLoadable } from "./plates";

// Squat, training max 150, "75%": the coach's number is 112.5.
const line: PercentLine = { percent: 75, loadKg: 112.5 };
const set = (loadKg: number, reps: number, rpe: number | null, over: Partial<EasyLoggedSet> = {}): EasyLoggedSet => ({
  loadKg,
  reps,
  rpe,
  ...over,
});

describe("an easy set lifting the offer", () => {
  it("offers a step up when an easy set was heavier than the prescription implies", () => {
    // 140 x 1 read at four in reserve: 140 x 36 / 32 = 157.5, 75% = 118.1, floored to 117.5.
    expect(offerFromEasySet(set(140, 1, 4), line)).toEqual({
      loadKg: 117.5,
      fromRpe: 4,
      fromLoadKg: 140,
      capped: false,
    });
  });

  it("reads RPE 5, 4 and 3 the same: at least four in reserve, never a count", () => {
    const offers = [5, 4, 3].map((rpe) => offerFromEasySet(set(140, 1, rpe), line)?.loadKg);
    expect(offers).toEqual([117.5, 117.5, 117.5]);
    expect(EASY_SET_RESERVE).toBe(4);
  });

  it("is the curve estimateOneRepMax uses, at the reserve of RPE 6", () => {
    const anchor = estimateOneRepMax({ loadKg: 140, reps: 3, rpe: 6 }) as number;
    // Same curve, so an easy 140 x 3 prices 75% the way an RPE 6 would have.
    expect(roundToLoadable(0.75 * anchor)).toBe(125);
    expect(offerFromEasySet(set(140, 3, 5), { percent: 75, loadKg: 100 })?.loadKg).toBe(110);
  });

  it("caps the uplift at +10% of the prescribed load, so one stray RPE cannot jump the bar", () => {
    // 140 x 3 reads as 168 kg, 75% = 126 -> 125 uncapped; +10% of 112.5 is 123.75 -> 122.5.
    expect(offerFromEasySet(set(140, 3, 5), line)).toMatchObject({ loadKg: 122.5, capped: true });
    expect(MAX_EASY_SET_UPLIFT).toBe(0.1);
  });

  it("never offers an uplift under one loadable step", () => {
    // 135 x 1 reads as 151.9 kg: 75% = 113.9, which floors to the 112.5 the coach already wrote.
    expect(offerFromEasySet(set(135, 1, 4), line)).toBeNull();
    // A 10% ceiling that floors back onto the prescribed load leaves no step either.
    expect(offerFromEasySet(set(300, 1, 4), { percent: 75, loadKg: 20 })).toBeNull();
  });

  it("never offers LESS than prescribed: an easy set that implies a lighter load says nothing", () => {
    // 112.5 x 1 at RPE 4 reads as 126.6 kg: 75% is 94.9. Allowed downward this
    // would return 92.5 and fail here.
    expect(offerFromEasySet(set(112.5, 1, 4), line)).toBeNull();
    for (const loadKg of [60, 80, 100, 112.5, 120, 130]) {
      for (const reps of [1, 2, 3, 5]) {
        for (const rpe of [3, 4, 5]) {
          const offer = offerFromEasySet(set(loadKg, reps, rpe), line);
          if (offer) expect(offer.loadKg).toBeGreaterThanOrEqual(line.loadKg + offerStepKg());
        }
      }
    }
  });

  it("never offers more than the +10% ceiling, whatever the set was", () => {
    for (const loadKg of [140, 160, 200, 250]) {
      const offer = offerFromEasySet(set(loadKg, 3, 3), line);
      expect(offer?.loadKg).toBe(122.5);
    }
  });
});

describe("what it refuses", () => {
  it("leaves RPE 6 and above to the session max", () => {
    for (const rpe of [6, 6.5, 7, 8, 9, 10]) expect(offerFromEasySet(set(140, 3, rpe), line)).toBeNull();
  });

  it("refuses a failed set, a warm-up, a set with no RPE, and a RPE outside the scale", () => {
    expect(offerFromEasySet(set(140, 3, 5, { failed: true }), line)).toBeNull();
    expect(offerFromEasySet(set(140, 3, 5, { isWarmup: true }), line)).toBeNull();
    expect(offerFromEasySet(set(140, 3, null), line)).toBeNull();
    expect(offerFromEasySet(set(140, 3, Number.NaN), line)).toBeNull();
  });

  it("refuses cardio and a bodyweight set at 0 kg", () => {
    expect(offerFromEasySet(set(0, 20, 4, { durationSeconds: 1200, level: 5 }), line)).toBeNull();
    expect(offerFromEasySet(set(140, 0, 4, { durationSeconds: 1200 }), line)).toBeNull();
    expect(offerFromEasySet(set(0, 10, 4), line)).toBeNull();
  });

  it("refuses reps past the curve's range and malformed reps", () => {
    // 9 reps + 4 in reserve is 13 from failure, past MAX_REPS_TO_FAILURE.
    expect(offerFromEasySet(set(140, 9, 4), line)).toBeNull();
    expect(offerFromEasySet(set(140, 1.5, 4), line)).toBeNull();
    expect(offerFromEasySet(set(140, 0, 4), line)).toBeNull();
  });

  it("refuses a line with nothing to price", () => {
    expect(offerFromEasySet(set(140, 1, 4), { percent: 75, loadKg: 0 })).toBeNull();
    expect(offerFromEasySet(set(140, 1, 4), { percent: 0, loadKg: 112.5 })).toBeNull();
  });
});

describe("in pounds", () => {
  const lbLine: PercentLine = { percent: 75, loadKg: loadFromInput(245, "lb") };

  it("floors to a 5 lb step and needs a 5 lb step, not 2.5 kg", () => {
    const offer = offerFromEasySet(set(140, 1, 4), lbLine, "lb");
    // 117.9 kg is 260.0 lb: a whole 5 lb multiple, 15 lb over the 245 the coach wrote.
    expect(offer && loadIn(offer.loadKg, "lb")).toBe(260);
    expect(offerStepKg("lb")).toBeCloseTo(2.268, 3);
  });

  it("applies the same cap on the pound grid", () => {
    const offer = offerFromEasySet(set(140, 3, 5), lbLine, "lb");
    // 245 lb x 1.1 = 269.5, floored to 265.
    expect(offer && loadIn(offer.loadKg, "lb")).toBe(265);
    expect(offer?.capped).toBe(true);
  });

  it("offers nothing for an uplift under one 5 lb step", () => {
    // 134 x 1 prices 75% at 249.2 lb, which floors to the 245 lb already written.
    expect(offerFromEasySet(set(134, 1, 4), lbLine, "lb")).toBeNull();
  });
});

it("covers every RPE an athlete can log: easy ones may offer, the rest never do", () => {
  for (const rpe of LOGGED_RPE_VALUES) {
    const offer = offerFromEasySet(set(140, 3, rpe), line);
    expect(offer !== null).toBe(rpe < 6);
  }
});
