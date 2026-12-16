import type { PlannedRow } from "@/lib/logging/plan";
import type { Prescription } from "./program";
import {
  lineSummaries,
  planDay,
  prescribeNewRows,
  prescribedPercentOf,
  targetRpeOf,
  targetsFor,
} from "./session-plan";

/**
 * A line whose load cell lists one number per set: "67.5% 72.5% 75%" on a
 * 3-set Deadlift, "@7/8/9" on a 3-set Lat Pulldown (Joey's Week 2, 16 Dec 2026).
 *
 * The cell used to parse as freeform, so the Log showed a blank KG, a blank RPE
 * and no percentage under any of the three rows, while Home printed the text.
 * Each set now answers its own entry.
 */

let seq = 0;
beforeEach(() => {
  seq = 0;
});
const line = (over: Partial<Prescription>): Prescription => ({
  id: `l${++seq}`,
  programId: "p1",
  weekId: "w1",
  dayId: "d1",
  exerciseId: "deadlift",
  position: seq,
  setCount: 3,
  reps: 3,
  repMax: null,
  load: null,
  loadKind: null,
  restSeconds: null,
  notes: null,
  updatedAt: "2026-12-14T00:00:00.000Z",
  ...over,
});
const day = (...lines: Prescription[]) => planDay(lines)[0];

const deadlift = (load: string, over: Partial<Prescription> = {}) => day(line({ load, ...over }));

// Joey's deadlift max is 190 kg. 67.5%, 72.5% and 75% of it are 128.25, 137.75
// and 142.5; a barbell floors derived loads to 2.5 kg plates (plates.ts).
const MAXES = { training: 190 };

describe("a per-set percentage list ('67.5% 72.5% 75%')", () => {
  it("gives each set its own percentage label, with the basis", () => {
    const targets = targetsFor(deadlift("67.5% 72.5% 75%"), MAXES);
    expect(targets.map((t) => prescribedPercentOf(t))).toEqual([
      { percent: 67.5, basis: "training max" },
      { percent: 72.5, basis: "training max" },
      { percent: 75, basis: "training max" },
    ]);
  });

  it("prices each set off the max when one is on file, floored to loadable plates", () => {
    const targets = targetsFor(deadlift("67.5% 72.5% 75%"), MAXES);
    expect(targets.map((t) => t.loadKg)).toEqual([127.5, 137.5, 142.5]);
    expect(targets.every((t) => t.kind === "percent" && !t.unresolved)).toBe(true);
  });

  it("still names every percentage, and leaves the load empty, when there is no max", () => {
    const targets = targetsFor(deadlift("67.5% 72.5% 75%"), {});
    expect(targets.map((t) => t.loadKg)).toEqual([null, null, null]);
    expect(targets.map((t) => prescribedPercentOf(t)?.percent)).toEqual([67.5, 72.5, 75]);
    expect(targets.every((t) => t.unresolved)).toBe(true);
  });

  it("keeps each set's own snapshot, so a logged set remembers which percentage it answered", () => {
    const targets = targetsFor(deadlift("67.5% 72.5% 75%"), MAXES);
    expect(targets[0].snapshot).toContain("67.5%");
    expect(targets[2].snapshot).toContain("75%");
    expect(targets[0].snapshot).not.toContain("75%");
  });

  it("accepts commas and slashes between the entries", () => {
    expect(targetsFor(deadlift("67.5%, 72.5%, 75%"), MAXES).map((t) => t.loadKg)).toEqual([127.5, 137.5, 142.5]);
    expect(targetsFor(deadlift("67.5%/72.5%/75%"), MAXES).map((t) => t.loadKg)).toEqual([127.5, 137.5, 142.5]);
  });

  it("takes a capped entry per set ('70% @7 75% @8 80% @9')", () => {
    const targets = targetsFor(deadlift("70% @7, 75% @8, 80% @9"), MAXES);
    expect(targets.map(targetRpeOf)).toEqual([7, 8, 9]);
    expect(targets.map((t) => prescribedPercentOf(t)?.percent)).toEqual([70, 75, 80]);
  });
});

describe("a per-set RPE list ('@7/8/9')", () => {
  it("gives each set its own RPE target, and the athlete still picks the weight", () => {
    const targets = targetsFor(deadlift("@7/8/9", { exerciseId: "lat" }), {});
    expect(targets.map(targetRpeOf)).toEqual([7, 8, 9]);
    expect(targets.map((t) => t.loadKg)).toEqual([null, null, null]);
    expect(targets.map((t) => t.kind)).toEqual(["rpe", "rpe", "rpe"]);
  });

  it("reads 'rpe 8/9' and '@8.5/9' too", () => {
    expect(targetsFor(deadlift("rpe 8/9", { setCount: 2 }), {}).map(targetRpeOf)).toEqual([8, 9]);
    expect(targetsFor(deadlift("@8.5/9", { setCount: 2 }), {}).map(targetRpeOf)).toEqual([8.5, 9]);
  });

  it("does not turn the bare 8 and 9 into 8 kg and 9 kg", () => {
    const targets = targetsFor(deadlift("@7/8/9"), {});
    expect(targets.every((t) => t.loadKg === null)).toBe(true);
  });
});

describe("what stays freeform", () => {
  it("leaves a list whose length is not the set count alone", () => {
    for (const load of ["67.5% 72.5%", "67.5% 72.5% 75% 80%", "@7/8"]) {
      const targets = targetsFor(deadlift(load), MAXES);
      expect(targets.map((t) => t.kind)).toEqual(["freeform", "freeform", "freeform"]);
      expect(targets.map(targetRpeOf)).toEqual([null, null, null]);
      expect(targets.map((t) => prescribedPercentOf(t))).toEqual([null, null, null]);
    }
  });

  it("leaves words, and a list with a word in it", () => {
    for (const load of ["heavy single", "67.5% then 72.5% then 75%", "build to a heavy 3", "@7/8/heavy"]) {
      const targets = targetsFor(deadlift(load), MAXES);
      expect(targets.map((t) => t.kind)).toEqual(["freeform", "freeform", "freeform"]);
    }
  });

  it("leaves a single-set line alone, and a bare number list that could be anything", () => {
    expect(targetsFor(deadlift("75%", { setCount: 1 }), MAXES)[0].kind).toBe("percent");
    expect(targetsFor(deadlift("100 110 120"), MAXES).map((t) => t.kind)).toEqual(["freeform", "freeform", "freeform"]);
  });

  it("is unchanged for a single percentage or RPE repeated over the sets", () => {
    expect(targetsFor(deadlift("75%"), MAXES).map((t) => t.loadKg)).toEqual([142.5, 142.5, 142.5]);
    expect(targetsFor(deadlift("@8"), MAXES).map(targetRpeOf)).toEqual([8, 8, 8]);
    expect(targetsFor(deadlift("75% @8"), MAXES).map(targetRpeOf)).toEqual([8, 8, 8]);
  });
});

describe("the rows the Log lays out for a per-set list", () => {
  const emptyRow = (clientSetId: string): PlannedRow => ({
    exerciseId: "deadlift",
    clientSetId,
    loadKg: null,
    reps: null,
    rpe: null,
    isWarmup: false,
    planned: true,
  });

  it("carries each row's percentage and priced load, in order", () => {
    const targets = targetsFor(deadlift("67.5% 72.5% 75%"), MAXES);
    const rows = prescribeNewRows([], [emptyRow("a"), emptyRow("b"), emptyRow("c")], () => ({ logged: [], targets }));
    expect(rows.map((r) => r.loadKg)).toEqual([127.5, 137.5, 142.5]);
    expect(rows.map((r) => r.prescribedPercent?.percent)).toEqual([67.5, 72.5, 75]);
    expect(rows.map((r) => r.reps)).toEqual([3, 3, 3]);
  });

  it("carries each row's RPE target as a target, never as a value", () => {
    const targets = targetsFor(deadlift("@7/8/9"), {});
    const rows = prescribeNewRows([], [emptyRow("a"), emptyRow("b"), emptyRow("c")], () => ({ logged: [], targets }));
    expect(rows.map((r) => r.targetRpe)).toEqual([7, 8, 9]);
    expect(rows.map((r) => r.rpe)).toEqual([null, null, null]);
  });

  it("shows the percentage with no load when there is no max", () => {
    const targets = targetsFor(deadlift("67.5% 72.5% 75%"), {});
    const rows = prescribeNewRows([], [emptyRow("a"), emptyRow("b"), emptyRow("c")], () => ({ logged: [], targets }));
    expect(rows.map((r) => r.loadKg)).toEqual([null, null, null]);
    expect(rows.map((r) => r.prescribedPercent?.percent)).toEqual([67.5, 72.5, 75]);
  });
});

describe("the summary line Home, My Program and the coach's view print", () => {
  it("still reads the coach's text as written", () => {
    const exercise = deadlift("67.5% 72.5% 75%", { videoRequired: true });
    expect(lineSummaries(exercise, targetsFor(exercise, {}))).toEqual(["3 × 3 · 67.5% 72.5% 75% · video requested"]);
    const lat = deadlift("@7/8/9", { reps: 8 });
    expect(lineSummaries(lat, targetsFor(lat, {}))).toEqual(["3 × 8 · @7/8/9"]);
  });

  it("is the same with a max on file, rather than printing only the first set", () => {
    const exercise = deadlift("67.5% 72.5% 75%");
    expect(lineSummaries(exercise, targetsFor(exercise, MAXES))).toEqual(["3 × 3 · 67.5% 72.5% 75%"]);
  });
});
