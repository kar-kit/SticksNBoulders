import { refreshBehind, withoutCalibration, type PlannedRow } from "@/lib/logging/plan";
import { loadFromInput, loadIn } from "@/lib/units";
import { planRelativeSuggestion } from "@/lib/logging/suggestion-gate";
import type { SuggestionMode } from "@/lib/coach/suggestion-mode";
import type { Prescription } from "./program";
import {
  planDay,
  prescribeNewRows,
  referenceLookup,
  targetsFor,
  type LoggedForTarget,
  type PlanRelativeSuggestion,
  type WaitingSuggestion,
} from "./session-plan";

/**
 * Which rows reprice when the set before them was rated easier than the plan:
 * only the untouched later rows of a capped line, in direct mode, off the last
 * working set. The arithmetic is tested in lib/strength/plan-relative-suggestion.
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
const row = (id: string, over: Partial<PlannedRow> = {}): PlannedRow => ({
  exerciseId: "squat",
  clientSetId: id,
  loadKg: null,
  reps: null,
  rpe: null,
  isWarmup: false,
  planned: true,
  ...over,
});
type Done = LoggedForTarget & { rpe: number | null };
const done = (loadKg: number, rpe: number | null, over: Partial<LoggedForTarget> = {}): Done => ({
  loadKg,
  reps: 1,
  rpe,
  isWarmup: false,
  ...over,
});

const gate =
  (mode: SuggestionMode, unit: "kg" | "lb" = "kg"): PlanRelativeSuggestion =>
  (latest, anchorRpe, plannedKg) =>
    planRelativeSuggestion(
      mode,
      { loadKg: latest.loadKg, reps: latest.reps, rpe: latest.rpe ?? null, isWarmup: latest.isWarmup, failed: latest.failed === true },
      anchorRpe,
      plannedKg,
      unit,
    );

/** What the screen does after a confirm: the rows behind take the new set and are priced afresh. */
const afterLogging = (
  plan: ReturnType<typeof day>,
  logged: Done[],
  waiting: PlannedRow[],
  options: {
    mode?: SuggestionMode;
    unit?: "kg" | "lb";
    touched?: Set<string>;
    waitingSuggestion?: WaitingSuggestion | null;
    planRelative?: PlanRelativeSuggestion | null;
    offers?: boolean;
    maxes?: { training?: number; tested?: number };
  } = {},
) => {
  const last = logged.filter((s) => !s.isWarmup).at(-1) ?? logged.at(-1)!;
  const touched = options.touched ?? new Set<string>();
  // As refreshBehind does it: untouched working rows repeat the set just logged.
  const reset = waiting.map((r) =>
    touched.has(r.clientSetId) || r.isWarmup
      ? r
      : { ...r, loadKg: last.loadKg, reps: last.reps, note: null, suggested: false, offer: undefined },
  );
  const reprice = new Set(reset.filter((r) => !touched.has(r.clientSetId) && !r.isWarmup).map((r) => r.clientSetId));
  const planRelative = options.planRelative === undefined ? gate(options.mode ?? "direct", options.unit) : options.planRelative;
  return prescribeNewRows(
    waiting,
    reset,
    () => ({ logged, targets: targetsFor(plan, options.maxes ?? MAXES, logged, undefined, options.unit ?? "kg") }),
    options.unit ?? "kg",
    reprice,
    options.offers ?? options.mode !== "held",
    options.waitingSuggestion ?? null,
    planRelative,
  );
};

const joeys = () =>
  day(
    line({ id: "a", load: "60% @6", videoRequired: true }),
    line({ id: "b", load: "80% @8", videoRequired: true }),
    line({ id: "c", load: "95% @9.5", videoRequired: true }),
  );
const AFTER_SET_2 = [done(95, null), done(127.5, 6)];

describe("(a) Joey's case: set 2 at 127.5 @ RPE 6 where 8 was prescribed", () => {
  it("reprices set 3 from 150 to 157.5, as a suggestion with its provenance, the coach's target untouched", () => {
    const [before] = [row("r3", { loadKg: 150, reps: 1 })];
    const [next] = afterLogging(joeys(), AFTER_SET_2, [before]);
    expect(next.loadKg).toBe(157.5);
    expect(next.suggested).toBe(true);
    // Both numbers: the app's, and the coach's that it moved.
    expect(next.note).toBe("suggested from RPE 6 @ 127.5 · plan 150");
    expect(next.reps).toBe(1);
    expect(next.targetRpe).toBe(9.5);
    // 157.5 is not 95% of the 160 training max, so the label is gone, and with it the spoken sentence.
    expect(next.prescribedPercent).toBeUndefined();
    expect(next.offer).toBeUndefined();
    // The RPE value is still the athlete's to give.
    expect(next.rpe).toBeNull();
  });

  it("keeps the percentage label on every row it did not reprice, and gives it back when the row stops being repriced", () => {
    const waiting = [row("r3")];
    const [repriced] = afterLogging(joeys(), AFTER_SET_2, waiting);
    expect(repriced.prescribedPercent).toBeUndefined();
    // Set 2 corrected to the prescribed 8: the row is the coach's 150 again, and 95% of the max.
    const [back] = prescribeNewRows(
      [repriced],
      [repriced],
      () => ({ logged: [done(95, null), done(127.5, 8)], targets: targetsFor(joeys(), MAXES, [done(95, null), done(127.5, 8)]) }),
      "kg",
      new Set(["r3"]),
      true,
      null,
      gate("direct"),
    );
    expect(back.loadKg).toBe(150);
    expect(back.prescribedPercent).toEqual({ percent: 95, basis: "training max" });
    // And a row the rule never applies to keeps its label.
    const [plain] = afterLogging(joeys(), [done(95, null), done(127.5, 9)], [row("r3")]);
    expect(plain.prescribedPercent).toEqual({ percent: 95, basis: "training max" });
  });

  it("is what the same call prices without it: 150, the coach's number, not a suggestion", () => {
    const [next] = afterLogging(joeys(), AFTER_SET_2, [row("r3")], { planRelative: null });
    expect(next.loadKg).toBe(150);
    expect(next.suggested).toBe(false);
    expect(next.note).toBeNull();
  });
});

describe("(b) rated at or above the prescribed RPE: nothing changes", () => {
  it.each([8, 8.5, 9, 10])("RPE %s on set 2", (rpe) => {
    const [next] = afterLogging(joeys(), [done(95, null), done(127.5, rpe)], [row("r3")]);
    expect(next.loadKg).toBe(150);
    expect(next.suggested).toBe(false);
    expect(next.note).toBeNull();
  });
});

describe("(c) the cap and the span", () => {
  it("does not reach when the rating is further under than the span allows: RPE 6 against a prescribed 9.5", () => {
    // Set 3 is the one under-rated here: 150 @ 6 where 9.5 was prescribed for it.
    const plan = day(
      line({ id: "a", load: "60% @6" }),
      line({ id: "b", load: "80% @9.5" }),
      line({ id: "c", load: "95% @9.5" }),
    );
    const [next] = afterLogging(plan, [done(95, null), done(127.5, 6)], [row("r3")]);
    expect(next.loadKg).toBe(150);
    expect(next.suggested).toBe(false);
  });

  it("never lands more than 10% over the row's planned load", () => {
    for (const rpe of [6, 6.5, 7, 7.5]) {
      const [next] = afterLogging(joeys(), [done(95, null), done(127.5, rpe)], [row("r3")]);
      expect(next.loadKg!).toBeLessThanOrEqual(150 * 1.1);
    }
  });
});

describe("(d) plates", () => {
  it("floors to 2.5 kg for a kilo athlete", () => {
    const [next] = afterLogging(joeys(), AFTER_SET_2, [row("r3")]);
    expect(next.loadKg! % 2.5).toBe(0);
  });

  it("floors to 5 lb for a pound athlete, and the note is in pounds", () => {
    // A 400 lb training max: 75% is 300 lb, x 34/32 = 318.75 lb, which floors to 315 lb.
    const plan = day(line({ id: "a", load: "75% @8" }), line({ id: "b", load: "75% @8" }));
    const maxes = { training: loadFromInput(400, "lb") };
    const [next] = afterLogging(plan, [done(loadFromInput(300, "lb"), 6)], [row("r2")], { unit: "lb", maxes });
    expect(next.suggested).toBe(true);
    expect(loadIn(next.loadKg!, "lb")).toBe(315);
    expect(next.note).toBe("suggested from RPE 6 @ 300 · plan 300");
  });
});

describe("(e) the coach's switch", () => {
  it("shows the athlete nothing when held: the row keeps the coach's number", () => {
    const [next] = afterLogging(joeys(), AFTER_SET_2, [row("r3")], { mode: "held" });
    expect(next.loadKg).toBe(150);
    expect(next.suggested).toBe(false);
    expect(next.note).toBeNull();
  });
});

describe("(f) rows it never touches", () => {
  it("a fixed weight, the coach's exact number", () => {
    const plan = day(line({ id: "a", load: "60% @6" }), line({ id: "b", load: "80% @8" }), line({ id: "c", load: "150" }));
    const [next] = afterLogging(plan, AFTER_SET_2, [row("r3")]);
    expect(next.loadKg).toBe(150);
    expect(next.suggested).toBe(false);
  });

  it("a backoff row, priced off the line's own top set by the coach's rule", () => {
    const plan = day(line({ id: "a", load: "80% @8", setCount: 1, backoff: "2 x 90%" }));
    const withRule = afterLogging(plan, [done(127.5, 6)], [row("r2")]);
    const withoutRule = afterLogging(plan, [done(127.5, 6)], [row("r2")], { planRelative: null });
    expect(withRule[0]).toEqual(withoutRule[0]);
    expect(withRule[0].suggested).toBe(false);
  });

  it("a row the athlete has already edited", () => {
    const edited = row("r3", { loadKg: 152.5, reps: 1, touched: true });
    const [next] = afterLogging(joeys(), AFTER_SET_2, [edited], { touched: new Set(["r3"]) });
    expect(next).toEqual(edited);
  });

  it("a warm-up row", () => {
    const [next] = afterLogging(joeys(), AFTER_SET_2, [row("w", { isWarmup: true })]);
    expect(next.loadKg).toBeNull();
    expect(next.suggested).toBeUndefined();
  });

  it("a row already priced off today's top set, so the same evidence is not counted twice", () => {
    // 160 x 1 @ 7 where 8 was prescribed: 174.5 estimated, over the stored 160, so the session max prices set 2.
    const plan = day(line({ id: "a", load: "80% @8" }), line({ id: "b", load: "95% @9.5" }));
    const logged = [done(160, 7)];
    const plain = afterLogging(plan, logged, [row("r2")], { planRelative: null });
    const withIt = afterLogging(plan, logged, [row("r2")]);
    expect(plain[0].suggested).toBe(true);
    expect(withIt[0].loadKg).toBe(plain[0].loadKg);
    expect(withIt[0].note).toBe(plain[0].note);
  });

  it("a swapped variant, which has no load of the coach's to scale", () => {
    const targets = targetsFor(joeys(), MAXES, AFTER_SET_2).map((t) => ({ ...t, loadKg: null }));
    const [next] = prescribeNewRows(
      [],
      [row("r3", { loadKg: 127.5, reps: 1 })],
      () => ({ logged: AFTER_SET_2, targets }),
      "kg",
      new Set(),
      true,
      null,
      gate("direct"),
    );
    expect(next.suggested).toBe(false);
    expect(next.loadKg).toBe(127.5);
  });
});

describe("(g) sets that speak for nothing", () => {
  it("an unrated set 2", () => {
    const [next] = afterLogging(joeys(), [done(95, null), done(127.5, null)], [row("r3")]);
    expect(next.loadKg).toBe(150);
    expect(next.suggested).toBe(false);
  });

  it("a failed set 2", () => {
    const [next] = afterLogging(joeys(), [done(95, null), done(127.5, 6, { failed: true })], [row("r3")]);
    expect(next.suggested).toBe(false);
  });

  it("a warm-up logged ahead, which neither speaks nor fills a slot", () => {
    const [next] = afterLogging(joeys(), [done(95, null), done(127.5, 6), done(60, 3, { isWarmup: true })], [row("r3")]);
    // The last WORKING set is still set 2 at RPE 6.
    expect(next.loadKg).toBe(157.5);
    const [onlyWarmup] = afterLogging(joeys(), [done(60, 3, { isWarmup: true })], [row("r1")]);
    expect(onlyWarmup.suggested).toBe(false);
  });

  it("only the last working set speaks: an easy set 2 does not reach past a set 3 on plan", () => {
    const plan = day(
      line({ id: "a", load: "60% @6" }),
      line({ id: "b", load: "80% @8" }),
      line({ id: "c", load: "90% @9" }),
      line({ id: "d", load: "95% @9.5" }),
    );
    const [next] = afterLogging(plan, [done(95, null), done(127.5, 6), done(144, 9)], [row("r4")]);
    expect(next.loadKg).toBe(150);
    expect(next.suggested).toBe(false);
  });
});

describe("(h) every later untouched row reprices", () => {
  it("each by its own planned load, in order", () => {
    const plan = day(
      line({ id: "a", load: "60% @6" }),
      line({ id: "b", load: "80% @8" }),
      line({ id: "c", load: "90% @9" }),
      line({ id: "d", load: "95% @9.5" }),
    );
    const rows = afterLogging(plan, AFTER_SET_2, [row("r3"), row("r4")]);
    // 90% of 160 floors to 142.5, x 34/32 = 151.4 -> 150; 150 x 34/32 = 159.4 -> 157.5.
    expect(rows.map((r) => r.loadKg)).toEqual([150, 157.5]);
    expect(rows.map((r) => r.suggested)).toEqual([true, true]);
    expect(rows.map((r) => r.note)).toEqual([
      "suggested from RPE 6 @ 127.5 · plan 142.5",
      "suggested from RPE 6 @ 127.5 · plan 150",
    ]);
    expect(rows.map((r) => r.prescribedPercent)).toEqual([undefined, undefined]);
  });

  it("but a touched row between them keeps what the athlete typed", () => {
    const plan = day(
      line({ id: "a", load: "60% @6" }),
      line({ id: "b", load: "80% @8" }),
      line({ id: "c", load: "90% @9" }),
      line({ id: "d", load: "95% @9.5" }),
    );
    const typed = row("r3", { loadKg: 145, reps: 1, touched: true });
    const rows = afterLogging(plan, AFTER_SET_2, [typed, row("r4")], { touched: new Set(["r3"]) });
    expect(rows[0]).toEqual(typed);
    expect(rows[1].loadKg).toBe(157.5);
  });
});

describe("(i) lines with no RPE of their own keep their current behaviour", () => {
  it("a percentage-only row after an under-rated capped set is not repriced by this rule", () => {
    const plan = day(line({ id: "a", load: "60% @6" }), line({ id: "b", load: "80% @8" }), line({ id: "c", load: "95%" }));
    const spy = vi.fn(gate("direct"));
    const [next] = afterLogging(plan, AFTER_SET_2, [row("r3")], { planRelative: spy });
    expect(spy).not.toHaveBeenCalled();
    expect(next.loadKg).toBe(150);
    expect(next.suggested).toBe(false);
  });

  it("a blank-load row takes the default-target suggestion alone, with no second application", () => {
    const plan = day(line({ id: "a", load: "60% @6" }), line({ id: "b", load: "80% @8" }), line({ id: "c", load: null }));
    const spy = vi.fn(gate("direct"));
    const waiting: WaitingSuggestion = () => ({ loadKg: 135, reps: 1, fromRpe: 6, fromLoadKg: 127.5 });
    const [next] = afterLogging(plan, AFTER_SET_2, [row("r3")], { planRelative: spy, waitingSuggestion: waiting });
    expect(spy).not.toHaveBeenCalled();
    expect(next.loadKg).toBe(135);
    expect(next.note).toBe("suggested from RPE 6 @ 127.5");
  });
});

describe("(j) the easy-set offer does not stack with it", () => {
  it("an RPE under 6 on a percentage line gets the offer chip and no repriced load", () => {
    const plan = day(line({ id: "a", load: "75%", setCount: 2 }));
    const [next] = afterLogging(plan, [done(140, 4)], [row("r2")], { maxes: { training: 150 } });
    expect(next.suggested).toBe(false);
    expect(next.loadKg).toBe(112.5);
    expect(next.offer?.loadKg).toBe(117.5);
  });

  it("an RPE under 6 before a capped row gets neither: the offer is for bare percentages, this one needs 6 or more", () => {
    const [next] = afterLogging(joeys(), [done(95, null), done(127.5, 5)], [row("r3")]);
    expect(next.suggested).toBe(false);
    expect(next.offer).toBeUndefined();
    expect(next.loadKg).toBe(150);
  });

  it("a row carrying the new suggestion carries no offer", () => {
    const [next] = afterLogging(joeys(), AFTER_SET_2, [row("r3")]);
    expect(next.suggested).toBe(true);
    expect(next.offer).toBeUndefined();
  });
});

describe("the coach's switch, at the gate", () => {
  const logged = { loadKg: 127.5, reps: 1, rpe: 6 } as never;
  it("gives nothing when held, whatever the arithmetic says", () => {
    expect(planRelativeSuggestion("held", logged, 8, 150)).toBeNull();
  });
  it("gives the Suggestion shape prefill ranks second when direct", () => {
    expect(planRelativeSuggestion("direct", logged, 8, 150)).toEqual({ loadKg: 157.5, fromRpe: 6, fromLoadKg: 127.5 });
  });
});

describe("the set has to be evidence: lifted at about the coach's load for its slot", () => {
  it("a light set rated easy says nothing: 100 kg @ 6 where 127.5 @ 8 was prescribed leaves set 3 on 150", () => {
    const [next] = afterLogging(joeys(), [done(95, null), done(100, 6)], [row("r3")]);
    expect(next.loadKg).toBe(150);
    expect(next.suggested).toBe(false);
    expect(next.note).toBeNull();
    expect(next.prescribedPercent).toEqual({ percent: 95, basis: "training max" });
  });

  it("one plate step under is still the plan (125 for 127.5), a step and a bit is not (122.5)", () => {
    expect(afterLogging(joeys(), [done(95, null), done(125, 6)], [row("r3")])[0].suggested).toBe(true);
    expect(afterLogging(joeys(), [done(95, null), done(122.5, 6)], [row("r3")])[0].suggested).toBe(false);
  });

  it("heavier than the coach's number is still evidence (the factor is not scaled up for it)", () => {
    const [next] = afterLogging(joeys(), [done(95, null), done(130, 6)], [row("r3")]);
    expect(next.loadKg).toBe(157.5);
    expect(next.note).toBe("suggested from RPE 6 @ 130 · plan 150");
  });

  it("the same step in pounds: 5 lb under is the plan, 10 lb under is not", () => {
    const plan = day(line({ id: "a", load: "75% @8" }), line({ id: "b", load: "75% @8" }));
    const maxes = { training: loadFromInput(400, "lb") };
    const at = (lb: number) =>
      afterLogging(plan, [done(loadFromInput(lb, "lb"), 6)], [row("r2")], { unit: "lb", maxes })[0];
    expect(at(295).suggested).toBe(true);
    expect(at(290).suggested).toBe(false);
  });

  it("an RPE-only slot is not evidence: 60 @ 6 on '@8' leaves the capped row on 150", () => {
    const plan = day(line({ id: "a", load: "@8" }), line({ id: "b", load: "95% @9.5" }));
    const [next] = afterLogging(plan, [done(60, 6)], [row("r2")]);
    expect(next.loadKg).toBe(150);
    expect(next.suggested).toBe(false);
    expect(next.note).toBeNull();
  });

  it("a fixed-weight or percentage-only slot is not evidence either, only a capped one", () => {
    for (const first of ["127.5", "80%"]) {
      const plan = day(line({ id: "a", load: first }), line({ id: "b", load: "95% @9.5" }));
      const [next] = afterLogging(plan, [done(127.5, 6)], [row("r2")]);
      expect(next.suggested).toBe(false);
      expect(next.loadKg).toBe(150);
    }
  });
});

describe("the set has to be about the row's reps", () => {
  const fiveThenSingle = () =>
    // 70% keeps the five under the stored max, so the session max stays out of it.
    day(line({ id: "a", load: "70% @8", reps: 5 }), line({ id: "b", load: "95% @9.5", reps: 1 }));

  it("five reps @ 6 does not reprice a single: 30/28 would give 160 where the single's own factor gives 157.5", () => {
    const [next] = afterLogging(fiveThenSingle(), [done(110, 6, { reps: 5 })], [row("r2")]);
    expect(next.loadKg).toBe(150);
    expect(next.suggested).toBe(false);
  });

  it("a rep apart is close enough, and the factor is read at the logged set's reps", () => {
    const plan = day(line({ id: "a", load: "80% @8", reps: 2 }), line({ id: "b", load: "95% @9.5", reps: 1 }));
    const [next] = afterLogging(plan, [done(127.5, 6, { reps: 2 })], [row("r2")]);
    // 2 @ 6 is six from failure, 2 @ 8 is four: 33/31 = 1.0645, 150 x 1.0645 = 159.7, floored.
    expect(next.loadKg).toBe(157.5);
    expect(next.suggested).toBe(true);
  });

  it("a rep range counts as the whole range, a rep either side", () => {
    const plan = day(
      line({ id: "a", load: "60% @8", reps: 3, repMax: 5 }),
      line({ id: "b", load: "90% @9", reps: 3, repMax: 5 }),
    );
    const at = (reps: number) => afterLogging(plan, [done(95, 6, { reps })], [row("r2")])[0].suggested;
    expect(at(2)).toBe(true);
    expect(at(6)).toBe(true);
    expect(at(1)).toBe(false);
    expect(at(7)).toBe(false);
  });

  it("a row with no reps of its own is not refused on reps", () => {
    const plan = day(line({ id: "a", load: "80% @8" }), line({ id: "b", load: "95% @9.5", reps: null }));
    const [next] = afterLogging(plan, [done(127.5, 6, { reps: 3 })], [row("r2")]);
    expect(next.suggested).toBe(true);
  });
});

describe("a reference-lift capped row is not eligible", () => {
  const bench = {
    id: "m1",
    exerciseId: "bench",
    kind: "training",
    valueKg: 150,
    effectiveFrom: "2026-01-01T00:00:00Z",
    recordedBy: "coach",
  } as never;
  const references = referenceLookup([bench], new Map(), new Date("2026-10-01T00:00:00Z"), () => "Bench Press");
  const tempoDay = (second: string, first = "80% @8") =>
    day(
      line({ id: "a", exerciseId: "tempo-bench", load: first, referenceExerciseId: "bench" }),
      line({ id: "b", exerciseId: "tempo-bench", load: second, referenceExerciseId: "bench" }),
    );
  const priced = (plan: ReturnType<typeof day>, logged: Done[]) => {
    const targets = targetsFor(plan, {}, logged, references);
    return prescribeNewRows(
      [],
      [row("r2", { exerciseId: "tempo-bench", loadKg: logged.at(-1)!.loadKg, reps: 1 })],
      () => ({ logged, targets }),
      "kg",
      new Set(),
      true,
      null,
      gate("direct"),
    )[0];
  };

  it("a capped line of another lift's percentage keeps the coach's number after an easy set", () => {
    const [slot, target] = targetsFor(tempoDay("95% @9.5"), {}, [done(120, 6)], references);
    expect(slot.reference).toBe(true);
    expect(target.loadKg).toBe(142.5);
    const next = priced(tempoDay("95% @9.5"), [done(120, 6)]);
    expect(next.loadKg).toBe(142.5);
    expect(next.suggested).toBe(false);
    expect(next.prescribedPercent).toEqual({ percent: 95, basis: "Bench Press" });
  });

  it("the same pair on the lift's own max does reprice, so it is the reference that stops it", () => {
    const own = day(
      line({ id: "a", exerciseId: "tempo-bench", load: "80% @8" }),
      line({ id: "b", exerciseId: "tempo-bench", load: "95% @9.5" }),
    );
    const targets = targetsFor(own, { training: 150 }, [done(120, 6)]);
    const next = prescribeNewRows(
      [],
      [row("r2", { exerciseId: "tempo-bench", loadKg: 120, reps: 1 })],
      () => ({ logged: [done(120, 6)], targets }),
      "kg",
      new Set(),
      true,
      null,
      gate("direct"),
    )[0];
    expect(next.suggested).toBe(true);
  });
});

describe("a stale suggestion after the set that moved it is edited", () => {
  const repriced = () => afterLogging(joeys(), AFTER_SET_2, [row("r3")])[0];

  it("remembers what the coach had, on the row", () => {
    expect(repriced().calibrated).toEqual({ planKg: 150, percent: { percent: 95, basis: "training max" } });
    expect(afterLogging(joeys(), [done(95, null), done(127.5, 9)], [row("r3")])[0].calibrated).toBeUndefined();
  });

  const failedEdit = { exerciseId: "squat", loadKg: 127.5, reps: 1, isWarmup: false, failed: true };
  const warmupEdit = { exerciseId: "squat", loadKg: 127.5, reps: 1, isWarmup: true };

  it.each([
    ["failed", failedEdit],
    ["a warm-up", warmupEdit],
  ])("set 2 edited to %s: row 3 is queued to be priced again", (_name, edited) => {
    const rows = [repriced()];
    const behind = refreshBehind(rows, edited);
    expect([...behind.reprice]).toEqual(["r3"]);
  });

  it("set 2 edited to failed: pricing it again gives the coach's 150, label and all", () => {
    const rows = [repriced()];
    const behind = refreshBehind(rows, failedEdit);
    const logged = [done(95, null), done(127.5, 6, { failed: true })];
    const [next] = prescribeNewRows(
      rows,
      behind.rows,
      () => ({ logged, targets: targetsFor(joeys(), MAXES, logged) }),
      "kg",
      behind.reprice,
      true,
      null,
      gate("direct"),
    );
    expect(next.loadKg).toBe(150);
    expect(next.suggested).toBe(false);
    expect(next.note).toBeNull();
    expect(next.calibrated).toBeUndefined();
    expect(next.prescribedPercent).toEqual({ percent: 95, basis: "training max" });
  });

  it("a row nothing moved, or one the athlete touched, is not queued by a miss", () => {
    expect(refreshBehind([row("r3", { loadKg: 150 })], failedEdit).reprice.size).toBe(0);
    const typed = { ...repriced(), touched: true };
    expect(refreshBehind([typed], failedEdit).reprice.size).toBe(0);
  });
});

describe("a coach who flips to held mid-session", () => {
  it("puts a repriced row back on the coach's number, label restored", () => {
    const rows = [afterLogging(joeys(), AFTER_SET_2, [row("r3")])[0]];
    const [back] = withoutCalibration(rows);
    expect(back.loadKg).toBe(150);
    expect(back.suggested).toBe(false);
    expect(back.note).toBeNull();
    expect(back.calibrated).toBeUndefined();
    expect(back.prescribedPercent).toEqual({ percent: 95, basis: "training max" });
  });

  it("leaves a row the athlete has typed a load into, and rows nothing moved, as they are", () => {
    const priced = afterLogging(joeys(), AFTER_SET_2, [row("r3")])[0];
    const typed = { ...priced, loadKg: 155, suggested: false, note: null, touched: true };
    const plain = row("r4", { loadKg: 150 });
    const [a, b] = withoutCalibration([typed, plain]);
    expect(a.loadKg).toBe(155);
    expect(a.calibrated).toBeUndefined();
    expect(b).toBe(plain);
  });

  it("hands back the same rows when none was moved", () => {
    const rows = [row("r3", { loadKg: 150 })];
    expect(withoutCalibration(rows)).toBe(rows);
  });
});
