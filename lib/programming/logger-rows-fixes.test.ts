import { spokenPercent } from "@/lib/logging/plan";
import type { Prescription } from "./program";
import { planDay, plannedNotes, prescribedPercentOf, referenceLookup, targetsFor } from "./session-plan";

/**
 * Follow-ups to Kenny's review of PR #195 (logger-rows-fixes): the ceiling a
 * capped line stops at comes back as one muted line, and the percentage's
 * spoken basis follows the max that really priced the load.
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
  exerciseId: "squat",
  position: seq,
  setCount: 1,
  reps: 1,
  repMax: null,
  load: null,
  loadKind: null,
  restSeconds: null,
  notes: null,
  updatedAt: "2026-09-20T00:00:00.000Z",
  ...over,
});
const day = (...lines: Prescription[]) => planDay(lines)[0];
const MAXES = { training: 160 };
const notes = (plan: ReturnType<typeof day>, logged: Parameters<typeof targetsFor>[2] = []) =>
  plannedNotes(plan, targetsFor(plan, MAXES, logged));

describe("the ceiling of a capped line", () => {
  it("is one short line saying where to stop", () => {
    expect(notes(day(line({ load: "75% @8" })))).toEqual(["Stop at RPE 8"]);
    expect(notes(day(line({ setCount: 3, reps: 5, load: "75% @9.5" })))).toEqual(["Stop at RPE 9.5"]);
  });

  it("is said once per line however many sets it has, not once per set", () => {
    expect(notes(day(line({ setCount: 4, reps: 3, load: "80% @8" })))).toHaveLength(1);
  });

  it("is not said for an uncapped line: an RPE target, a percentage, a fixed load", () => {
    expect(notes(day(line({ load: "@8" })))).toEqual([]);
    expect(notes(day(line({ load: "75%" })))).toEqual([]);
    expect(notes(day(line({ load: "142.5" })))).toEqual([]);
  });

  it("leads the line it joins, with the pause and the note after it", () => {
    expect(notes(day(line({ setCount: 3, reps: 5, load: "75% @8", pauseSeconds: 2, notes: "belt" })))).toEqual([
      "Stop at RPE 8 · 2s pause · belt",
    ]);
  });

  it("takes the set prefix when an exercise has several lines, and only for the capped ones", () => {
    expect(
      notes(
        day(
          line({ setCount: 1, load: "60% @6" }),
          line({ setCount: 2, load: "70%" }),
          line({ setCount: 3, load: "80% @8" }),
        ),
      ),
    ).toEqual(["Set 1: Stop at RPE 6", "Sets 4 to 6: Stop at RPE 8"]);
  });

  it("is still said when the percentage has no max to price it", () => {
    const plan = day(line({ load: "75% @8" }));
    expect(plannedNotes(plan, targetsFor(plan, {}))).toEqual(["Stop at RPE 8"]);
  });
});

describe("what a screen reader hears the percentage is of", () => {
  const spoken = (plan: ReturnType<typeof day>, maxes: Parameters<typeof targetsFor>[1] = MAXES, logged: Parameters<typeof targetsFor>[2] = [], at = 0) =>
    spokenPercent(prescribedPercentOf(targetsFor(plan, maxes, logged)[at])!);

  it("is the training max when the stored training max priced the load", () => {
    expect(spoken(day(line({ load: "60%" })))).toBe("60 percent of training max");
    // A top set BELOW the stored max never reprices (chooseBasis is upward only).
    expect(
      spoken(day(line({ load: "@8" }), line({ load: "60%" })), { training: 100 }, [
        { loadKg: 50, reps: 1, rpe: 6, isWarmup: false },
      ], 1),
    ).toBe("60 percent of training max");
  });

  it("is the training max when there is no max at all and nothing was priced", () => {
    expect(spoken(day(line({ load: "60%" })), {})).toBe("60 percent of training max");
  });

  it("is the tested max when the coach wrote 'of tested', even with a heavier set logged today", () => {
    const plan = day(line({ load: "@8" }), line({ load: "60% of tested" }));
    const logged = [{ loadKg: 200, reps: 1, rpe: 9, isWarmup: false }];
    expect(spoken(plan, { training: 100, tested: 150 }, logged, 1)).toBe("60 percent of tested max");
  });

  it("is e1RM when the coach wrote 'of e1rm'", () => {
    expect(spoken(day(line({ load: "60% of e1rm" })), { estimated: 150 })).toBe("60 percent of e1RM");
  });

  it("is today's best when the session max repriced the load above the stored training max", () => {
    const plan = day(line({ load: "@8" }), line({ load: "75%" }));
    const logged = [{ loadKg: 150, reps: 1, rpe: 9, isWarmup: false }];
    const [, target] = targetsFor(plan, { training: 100 }, logged);
    expect(target.synced).toBe(true);
    expect(spoken(plan, { training: 100 }, logged, 1)).toBe("75 percent of today's best");
    // What the line prescribed, and what its note compares, is still the training max.
    expect(prescribedPercentOf(target)).toMatchObject({ percent: 75, basis: "training max" });
  });

  it("is today's best for a capped line the session max repriced", () => {
    const plan = day(line({ load: "@8" }), line({ load: "75% @8" }));
    const logged = [{ loadKg: 150, reps: 1, rpe: 9, isWarmup: false }];
    expect(spoken(plan, { training: 100 }, logged, 1)).toBe("75 percent of today's best");
  });

  it("is the other lift's name for a reference row, which a session max never reprices", () => {
    const references = referenceLookup(
      [
        {
          id: "m1",
          exerciseId: "bench",
          kind: "training",
          valueKg: 150,
          effectiveFrom: "2026-01-01T00:00:00Z",
          recordedBy: "coach",
        } as never,
      ],
      new Map(),
      new Date("2026-10-01T00:00:00Z"),
      (id) => (id === "bench" ? "Bench Press" : null),
    );
    const plan = day(line({ exerciseId: "tempo-bench", load: "70%", referenceExerciseId: "bench" }));
    const logged = [{ loadKg: 300, reps: 1, rpe: 9, isWarmup: false }];
    const [target] = targetsFor(plan, {}, logged, references);
    expect(spokenPercent(prescribedPercentOf(target)!)).toBe("70 percent of Bench Press");
  });

  it("does not change what the line's note says about the basis", () => {
    const plan = day(line({ load: "@8" }), line({ load: "75%" }));
    const logged = [{ loadKg: 150, reps: 1, rpe: 9, isWarmup: false }];
    expect(plannedNotes(plan, targetsFor(plan, { training: 100 }, logged))).toEqual([]);
  });
});
