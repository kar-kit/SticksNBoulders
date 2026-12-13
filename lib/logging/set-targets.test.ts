import { setTargetFor } from "./set-targets";
import type { SetTarget } from "@/lib/programming/session-plan";

const target = (over: Partial<SetTarget>): SetTarget => ({
  prescriptionId: "l1",
  exerciseId: "squat",
  setNumber: 2,
  totalSets: 3,
  loadKg: null,
  reps: 5,
  repMax: null,
  rpe: 8,
  kind: "rpe",
  display: "RPE 8",
  synced: false,
  unresolved: false,
  anchor: null,
  snapshot: "5 reps · RPE 8",
  ...over,
});

describe("the target a next-set suggestion works toward", () => {
  it("is the prescribed reps and RPE", () => {
    expect(setTargetFor(target({}))).toEqual({ reps: 5, rpe: 8 });
    expect(setTargetFor(target({ kind: "capped", loadKg: 150, rpe: 8.5, reps: 3 }))).toEqual({ reps: 3, rpe: 8.5 });
  });

  it("is nothing without a prescription, an RPE, or a rep count", () => {
    expect(setTargetFor(null)).toBeNull();
    expect(setTargetFor(target({ kind: "fixed", rpe: null, loadKg: 140 }))).toBeNull();
    expect(setTargetFor(target({ reps: null }))).toBeNull();
  });
});

describe("an RPE line with its Reps cell blank", () => {
  it("borrows the reps the athlete just logged, so '@8' behaves like 'N x @8'", () => {
    expect(setTargetFor(target({ reps: null }), 3)).toEqual({ reps: 3, rpe: 8 });
    expect(setTargetFor(target({ reps: null, kind: "capped", loadKg: 150, rpe: 8.5 }), 2)).toEqual({ reps: 2, rpe: 8.5 });
  });

  it("still has no target when there are no logged reps to lend", () => {
    expect(setTargetFor(target({ reps: null }))).toBeNull();
    expect(setTargetFor(target({ reps: null }), null)).toBeNull();
  });

  it("prefers the coach's reps over the logged ones", () => {
    expect(setTargetFor(target({ reps: 5 }), 3)).toEqual({ reps: 5, rpe: 8 });
  });

  it("lends reps to nothing else: no RPE, or a backoff, stays without a target", () => {
    expect(setTargetFor(target({ reps: null, kind: "fixed", rpe: null, loadKg: 140 }), 3)).toBeNull();
    expect(setTargetFor(target({ reps: null, kind: "percent", rpe: null, loadKg: 140 }), 3)).toBeNull();
    expect(setTargetFor(target({ reps: null, kind: null, rpe: null }), 3)).toBeNull();
    const backoff = {
      rule: { kind: "drop" as const, dropPercent: 5, untilRpe: 9 as const, maxSets: null },
      topSet: { loadKg: 180, reps: 3, rpe: 8 },
    };
    expect(setTargetFor(target({ reps: null, kind: null, rpe: 9, loadKg: 170, backoff }), 3)).toBeNull();
  });
});

describe("a backoff set (Order 21)", () => {
  it("never feeds the suggestion engine, even when its rule names an RPE", () => {
    const backoff = {
      rule: { kind: "drop" as const, dropPercent: 5, untilRpe: 9 as const, maxSets: null },
      topSet: { loadKg: 180, reps: 3, rpe: 8 },
    };
    expect(setTargetFor(target({ kind: null, rpe: 9, loadKg: 170, backoff }))).toBeNull();
  });
});
