import type { PlannedRow } from "@/lib/logging/plan";
import { spokenPercent } from "@/lib/logging/plan";
import type { Prescription } from "./program";
import {
  asVariant,
  lineSummaries,
  planDay,
  plannedNotes,
  prescribeNewRows,
  prescribedPercentOf,
  referenceLookup,
  targetRpeOf,
  targetsFor,
} from "./session-plan";

/**
 * What the logger's set rows are told about each prescribed set: the RPE to aim
 * for, the percentage the load came from, and what is left to say above them.
 * Pure, like the module under test.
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

// 60%, 80% and 95% of a 160 training max floor to 95, 127.5 and 150 on 2.5 plates.
const MAXES = { training: 160 };
const joeysSquat = (rpes: [string, string, string] | null) =>
  day(
    line({ id: "a", load: rpes ? `60% @${rpes[0]}` : "60%", videoRequired: true }),
    line({ id: "b", load: rpes ? `80% @${rpes[1]}` : "80%", videoRequired: true }),
    line({ id: "c", load: rpes ? `95% @${rpes[2]}` : "95%", videoRequired: true }),
  );

describe("the RPE a row aims for", () => {
  it("is the capped line's RPE on each of three 1-rep sets, and the load stays the coach's number", () => {
    const targets = targetsFor(joeysSquat(["6", "8", "9.5"]), MAXES);
    expect(targets.map(targetRpeOf)).toEqual([6, 8, 9.5]);
    expect(targets.map((t) => t.loadKg)).toEqual([95, 127.5, 150]);
  });

  it("is an RPE-only line's RPE, whose weight the athlete picks", () => {
    const [target] = targetsFor(day(line({ load: "@8" })), MAXES);
    expect(targetRpeOf(target)).toBe(8);
    expect(target.loadKg).toBeNull();
  });

  it("is nothing for a percentage-only, a fixed, a freeform or a blank-load line", () => {
    const targets = targetsFor(
      day(line({ load: "75%" }), line({ load: "142.5" }), line({ load: "heavy single" }), line({ load: null })),
      MAXES,
    );
    expect(targets.map(targetRpeOf)).toEqual([null, null, null, null]);
  });

  it("is nothing for a backoff set, whose 'until RPE' is when the run stops and not what it should feel like", () => {
    const [top, backoff] = targetsFor(day(line({ load: "@8", backoff: "-5% until @9" })), MAXES, [
      { loadKg: 180, reps: 1, rpe: 8, isWarmup: false },
    ]);
    expect(targetRpeOf(top)).toBe(8);
    expect(backoff.backoff).toBeDefined();
    expect(backoff.rpe).toBe(9);
    expect(targetRpeOf(backoff)).toBeNull();
  });

  it("is nothing for a null target", () => {
    expect(targetRpeOf(null)).toBeNull();
  });
});

describe("the percentage under the set number", () => {
  it("is each line's own percentage, in order, with its basis", () => {
    const targets = targetsFor(joeysSquat(null), MAXES);
    expect(targets.map(prescribedPercentOf)).toEqual([
      { percent: 60, basis: "training max" },
      { percent: 80, basis: "training max" },
      { percent: 95, basis: "training max" },
    ]);
  });

  it("is there for a capped line and for a percentage with no max to price it", () => {
    const [capped] = targetsFor(day(line({ load: "75% @8" })), MAXES);
    expect(prescribedPercentOf(capped)).toEqual({ percent: 75, basis: "training max" });
    const [unpriced] = targetsFor(day(line({ load: "75%" })), {});
    expect(unpriced.loadKg).toBeNull();
    expect(prescribedPercentOf(unpriced)).toEqual({ percent: 75, basis: "training max" });
  });

  it("names the basis the coach wrote: tested max, e1RM", () => {
    const [tested, e1rm] = targetsFor(day(line({ load: "90% of tested" }), line({ load: "85% of e1rm" })), {
      tested: 200,
      estimated: 210,
    });
    expect(prescribedPercentOf(tested)).toEqual({ percent: 90, basis: "tested max" });
    expect(prescribedPercentOf(e1rm)).toEqual({ percent: 85, basis: "e1RM" });
  });

  it("names the other lift for a reference row", () => {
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
    const [target] = targetsFor(
      day(line({ exerciseId: "tempo-bench", load: "70%", referenceExerciseId: "bench" })),
      {},
      [],
      references,
    );
    expect(prescribedPercentOf(target)).toEqual({ percent: 70, basis: "Bench Press" });
    expect(spokenPercent(prescribedPercentOf(target)!)).toBe("70 percent of Bench Press");
  });

  it("is nothing for a row whose load is not priced off a percentage", () => {
    const targets = targetsFor(
      day(line({ load: "142.5" }), line({ load: "@8" }), line({ load: "heavy" }), line({ load: null })),
      MAXES,
    );
    expect(targets.map(prescribedPercentOf)).toEqual([null, null, null, null]);
  });

  it("is nothing for a backoff set, whose percentage is of the top set and lives in the line's rule", () => {
    const targets = targetsFor(day(line({ load: "@8", backoff: "2 x 90%" })), MAXES, [
      { loadKg: 180, reps: 1, rpe: 8, isWarmup: false },
    ]);
    expect(targets).toHaveLength(3);
    expect(targets.map(prescribedPercentOf)).toEqual([null, null, null]);
  });

  it("stays the PRESCRIBED percentage when today's top set has repriced the load", () => {
    const plan = day(line({ load: "@8" }), line({ load: "75%" }));
    const [, before] = targetsFor(plan, { training: 100 });
    const [, after] = targetsFor(plan, { training: 100 }, [{ loadKg: 150, reps: 1, rpe: 9, isWarmup: false }]);
    expect(after.synced).toBe(true);
    expect(after.loadKg).not.toBe(before.loadKg);
    expect(prescribedPercentOf(after)).toMatchObject({ percent: 75, basis: "training max" });
    expect(prescribedPercentOf(after)?.percent).toBe(75);
  });

  it("is dropped for a variant the athlete swapped to, where no percentage priced the load", () => {
    const targets = asVariant(targetsFor(joeysSquat(["6", "8", "9.5"]), MAXES), "Squat");
    expect(targets.map(prescribedPercentOf)).toEqual([null, null, null]);
    // The coach's RPE still applies to the same lift done another way.
    expect(targets.map(targetRpeOf)).toEqual([6, 8, 9.5]);
  });

  it("reads 'percent of basis' for a screen reader", () => {
    expect(spokenPercent({ percent: 60, basis: "training max" })).toBe("60 percent of training max");
    expect(spokenPercent({ percent: 62.5, basis: "e1RM" })).toBe("62.5 percent of e1RM");
  });
});

describe("stamping the rows", () => {
  const row = (id: string, over: Partial<PlannedRow> = {}): PlannedRow => ({
    exerciseId: "squat",
    clientSetId: id,
    loadKg: null,
    reps: null,
    rpe: null,
    isWarmup: false,
    planned: false,
    ...over,
  });
  const stamp = (plan: ReturnType<typeof day>, rows: PlannedRow[], before: PlannedRow[] = []) =>
    prescribeNewRows(before, rows, (id) =>
      id === "squat" ? { logged: [], targets: targetsFor(plan, MAXES) } : { logged: [], targets: null },
    );

  it("gives each new row its own set's RPE target and percentage, and leaves the RPE value empty", () => {
    const rows = stamp(joeysSquat(["6", "8", "9.5"]), [row("r1"), row("r2"), row("r3")]);
    expect(rows.map((r) => r.targetRpe)).toEqual([6, 8, 9.5]);
    expect(rows.map((r) => r.prescribedPercent?.percent)).toEqual([60, 80, 95]);
    expect(rows.map((r) => r.loadKg)).toEqual([95, 127.5, 150]);
    // The target is a prompt. A row ticked without touching the cell logs null.
    expect(rows.map((r) => r.rpe)).toEqual([null, null, null]);
  });

  it("stamps the percentage and no RPE on a percentage-only block", () => {
    const rows = stamp(joeysSquat(null), [row("r1"), row("r2"), row("r3")]);
    expect(rows.map((r) => r.targetRpe)).toEqual([undefined, undefined, undefined]);
    expect(rows.map((r) => r.prescribedPercent?.percent)).toEqual([60, 80, 95]);
  });

  it("stamps nothing on a fixed-load row, a warm-up, or a set beyond the prescription", () => {
    const [fixed] = stamp(day(line({ load: "100" })), [row("f")]);
    expect(fixed.targetRpe).toBeUndefined();
    expect(fixed.prescribedPercent).toBeUndefined();

    const rows = stamp(joeysSquat(["6", "8", "9.5"]), [row("w", { isWarmup: true })]);
    expect(rows[0].targetRpe).toBeUndefined();
    expect(rows[0].prescribedPercent).toBeUndefined();

    const extra = stamp(day(line({ load: "75% @8" })), [row("a"), row("beyond")]);
    expect(extra[0].targetRpe).toBe(8);
    expect(extra[1].targetRpe).toBeUndefined();
    expect(extra[1].prescribedPercent).toBeUndefined();
  });

  it("never re-stamps a row already on screen, so an athlete's own change is not argued with", () => {
    const [first] = stamp(joeysSquat(["6", "8", "9.5"]), [row("r1")]);
    const picked = { ...first, rpe: 7 as const, touched: true };
    const [kept, added] = stamp(joeysSquat(["6", "8", "9.5"]), [picked, row("r2")], [picked]);
    expect(kept).toEqual(picked);
    expect(kept.targetRpe).toBe(6);
    // r2 sits behind r1, so it is set 2.
    expect(added.targetRpe).toBe(8);
  });

  it("takes a stale target off a row that is priced again and no longer has one", () => {
    const stale = row("r1", { targetRpe: 8, prescribedPercent: { percent: 75, basis: "training max" } });
    const [fresh] = prescribeNewRows(
      [stale],
      [stale],
      (id) => (id === "squat" ? { logged: [], targets: targetsFor(day(line({ load: "142.5" })), MAXES) } : { logged: [], targets: null }),
      "kg",
      new Set(["r1"]),
    );
    expect(fresh.targetRpe).toBeUndefined();
    expect(fresh.prescribedPercent).toBeUndefined();
  });
});

describe("the coach's note under the exercise name", () => {
  const notes = (plan: ReturnType<typeof day>, logged: Parameters<typeof targetsFor>[2] = []) =>
    plannedNotes(plan, targetsFor(plan, MAXES, logged));

  it("says nothing for a block with no coach's note, however much else the line prescribes", () => {
    expect(notes(joeysSquat(null))).toEqual([]);
    expect(notes(day(line({ setCount: 3, reps: 5, load: "142.5", warmupSets: 2, videoRequired: true })))).toEqual([]);
    expect(notes(day(line({ setCount: 3, reps: 5, load: "@8" })))).toEqual([]);
    expect(notes(day(line({ load: null })))).toEqual([]);
  });

  it("derives nothing: a pause, a backoff, a rep range and a basis add no text", () => {
    expect(notes(day(line({ setCount: 3, reps: 5, load: "75%", pauseSeconds: 2, videoRequired: true })))).toEqual([]);
    expect(notes(day(line({ reps: 3, load: "@8", backoff: "3 x 90%" })))).toEqual([]);
    expect(
      notes(day(line({ reps: 3, load: "@8", backoff: "-5% until @9 max 4" })), [
        { loadKg: 180, reps: 3, rpe: 8, isWarmup: false },
      ]),
    ).toEqual([]);
    expect(notes(day(line({ setCount: 3, reps: 8, repMax: 10, load: "70%" })))).toEqual([]);
    expect(notes(day(line({ load: "90% of tested" })))).toEqual([]);
  });

  // Joey, 17 Dec 2026: free text SHOULD show on Log again (it was dropped on 13 Dec with the derived text).
  it("shows a freeform load exactly as the coach typed it, and nothing for a load the rows can show", () => {
    expect(notes(day(line({ setCount: 1, reps: 2, load: "70 kg (85%)" })))).toEqual(["Coach says: 70 kg (85%)"]);
    expect(notes(day(line({ load: "heavy single, belt on" })))).toEqual(["Coach says: heavy single, belt on"]);
    expect(notes(day(line({ load: "  heavy  " })))).toEqual(["Coach says: heavy"]);
    for (const load of ["142.5", "75%", "@8", "75% @8", "90% of tested", null]) {
      expect(notes(day(line({ load })))).toEqual([]);
    }
  });

  it("shows a freeform load once, not once per set", () => {
    expect(notes(day(line({ setCount: 4, reps: 3, load: "70 kg (85%)" })))).toEqual(["Coach says: 70 kg (85%)"]);
  });

  it("adds nothing for a per-set list, which prices each set, and shows a list that does not fit the sets", () => {
    expect(notes(day(line({ setCount: 3, reps: 3, load: "67.5% 72.5% 75%" })))).toEqual([]);
    expect(notes(day(line({ setCount: 3, reps: 8, load: "@7/8/9" })))).toEqual([]);
    expect(notes(day(line({ setCount: 3, reps: 3, load: "70% @7, 75% @8, 80% @9" })))).toEqual([]);
    expect(notes(day(line({ setCount: 3, reps: 3, load: "67.5% 72.5%" })))).toEqual(["Coach says: 67.5% 72.5%"]);
  });

  it("keeps a backoff's rule out even when the working load is freeform", () => {
    expect(notes(day(line({ setCount: 2, reps: 3, load: "heavy", backoff: "3 x 90%" })))).toEqual(["Coach says: heavy"]);
  });

  it("gives a freeform load first and the coach's note after it, both as typed", () => {
    expect(notes(day(line({ load: "heavy single, belt on", notes: "film from the side" })))).toEqual([
      "Coach says: heavy single, belt on",
      "film from the side",
    ]);
  });

  it("says which sets a freeform load is about once an exercise has more than one line", () => {
    const plan = day(
      line({ setCount: 2, reps: 5, load: "70 kg (85%)" }),
      line({ setCount: 3, reps: 5, load: "75%" }),
      line({ setCount: 1, reps: 1, load: "top single", notes: "belt" }),
    );
    expect(notes(plan)).toEqual(["Sets 1 to 2: Coach says: 70 kg (85%)", "Set 6: Coach says: top single", "Set 6: belt"]);
  });

  it("gives the coach's note exactly as typed, and only the note, when the line has other prescription", () => {
    expect(
      notes(day(line({ setCount: 2, reps: 5, load: "75% @8", pauseSeconds: 3, backoff: "2 x 90%", notes: "belt", videoRequired: true }))),
    ).toEqual(["belt"]);
  });

  it("trims the note, and counts one that is only whitespace as no note", () => {
    expect(notes(day(line({ notes: "  brace hard \n" })))).toEqual(["brace hard"]);
    expect(notes(day(line({ notes: "   " })))).toEqual([]);
    expect(notes(day(line({ notes: "\n\t" })))).toEqual([]);
    expect(notes(day(line({ notes: "" })))).toEqual([]);
  });

  it("says which sets a note is about once an exercise has more than one line, and only for lines with a note", () => {
    const plan = day(
      line({ setCount: 2, reps: 5, load: "75%", pauseSeconds: 2, notes: "  fast out of the hole " }),
      line({ setCount: 3, reps: 8, load: "60%" }),
      line({ setCount: 1, reps: 3, load: "@8", notes: "slow eccentric" }),
      line({ setCount: 2, reps: 3, load: "70%", notes: "   " }),
    );
    expect(notes(plan)).toEqual(["Sets 1 to 2: fast out of the hole", "Set 6: slow eccentric"]);
  });

  it("gives no prefix to a line that has no sets to say it is about, even among several lines", () => {
    const plan = day(
      line({ setCount: 2, reps: 5, load: "75%", notes: "first" }),
      line({ setCount: 1, reps: 3, load: "80%", notes: "second" }),
    );
    // Targets for the first line only: the second has no set numbers to name.
    const targets = targetsFor(plan, MAXES).filter((t) => t.prescriptionId === plan.lines[0].id);
    expect(plannedNotes(plan, targets)).toEqual(["Sets 1 to 2: first", "second"]);
  });

  it("keeps the line breaks of a multi-line note and trims only its ends", () => {
    expect(notes(day(line({ notes: "\n Brace.\nDrive through the floor.\n\nBreathe out at the top. \n" })))).toEqual([
      "Brace.\nDrive through the floor.\n\nBreathe out at the top.",
    ]);
  });

  it("gives no prefix to a single line, even one with several sets", () => {
    expect(notes(day(line({ setCount: 4, reps: 3, load: "80%", notes: "pause on the chest" })))).toEqual([
      "pause on the chest",
    ]);
  });

  it("leaves lineSummaries, which Today, My Program and the coach's Athlete View read, saying everything", () => {
    const plan = day(line({ setCount: 3, reps: 5, load: "75%", pauseSeconds: 2, warmupSets: 2, videoRequired: true }));
    expect(lineSummaries(plan, targetsFor(plan, MAXES))).toEqual([
      "3 × 5 · 2s pause · 120 kg (75%) · +2 warm-up · video requested",
    ]);
  });
});
