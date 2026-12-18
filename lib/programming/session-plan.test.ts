import { estimateOneRepMax } from "@/lib/strength/e1rm";
import { resolvePrefill } from "@/lib/logging/prefill";
import type { ReferenceMaxEntry } from "@/lib/strength/reference-max";
import type { Prescription } from "./program";
import type { PlannedRow } from "@/lib/logging/plan";
import { loadFromInput, loadIn } from "@/lib/units";
import {
  asVariant,
  basisMaxesFor,
  isBlankLoad,
  isPercentOnly,
  lineSummaries,
  nextTarget,
  planDay,
  prefillFrom,
  prescribeNewRows,
  referenceLookup,
  remainingShape,
  repsLabel,
  targetLine,
  targetsFor,
  usesDefaultTarget,
} from "./session-plan";

let seq = 0;
// Production-shaped ids for reference maxes. currentMax breaks an
// effective-date tie on the later-created row by comparing ids as strings,
// which is right for Appwrite's fixed-width hex ID.unique() but not for
// "m9" vs "m10". Fixture ids have to sort the way real ones do.
const rowId = () => (++seq).toString(16).padStart(20, "0");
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
  reps: 5,
  repMax: null,
  load: null,
  loadKind: null,
  restSeconds: null,
  notes: null,
  updatedAt: "2026-09-20T00:00:00.000Z",
  ...over,
});

const set = (loadKg: number, reps: number, rpe: number | null, isWarmup = false) => ({ loadKg, reps, rpe, isWarmup });

describe("planning a day", () => {
  it("groups lines by exercise in the order each first appears", () => {
    const plan = planDay([
      line({ id: "a", exerciseId: "squat", position: 0 }),
      line({ id: "b", exerciseId: "bench", position: 1 }),
      line({ id: "c", exerciseId: "squat", position: 2 }),
    ]);
    expect(plan.map((p) => p.exerciseId)).toEqual(["squat", "bench"]);
    expect(plan[0].lines.map((l) => l.id)).toEqual(["a", "c"]);
  });

  it("follows position, not the order rows came back in", () => {
    const plan = planDay([line({ id: "late", exerciseId: "bench", position: 5 }), line({ id: "early", position: 0 })]);
    expect(plan.map((p) => p.exerciseId)).toEqual(["squat", "bench"]);
  });
});

describe("resolving targets", () => {
  const squat = () =>
    planDay([
      line({ id: "top", setCount: 1, reps: 5, load: "@8" }),
      line({ id: "back", setCount: 3, reps: 5, load: "75%" }),
    ])[0];

  it("expands lines into one target per prescribed set", () => {
    const targets = targetsFor(squat(), { training: 200 });
    expect(targets.map((t) => [t.prescriptionId, t.setNumber])).toEqual([
      ["top", 1],
      ["back", 2],
      ["back", 3],
      ["back", 4],
    ]);
    expect(targets.every((t) => t.totalSets === 4)).toBe(true);
  });

  it("prices a percentage off the training max before anything is logged, rounded down", () => {
    // 75% of 203 is 152.25 -- down to 150, never up to 152.5.
    const [top, back] = targetsFor(squat(), { training: 203 });
    expect(top).toMatchObject({ loadKg: null, rpe: 8, display: "RPE 8", synced: false });
    expect(back).toMatchObject({ loadKg: 150, display: "150 kg (75%)", synced: false, anchor: null });
  });

  it("re-prices the backoffs off today's top set once it is logged, as a suggestion", () => {
    const topSet = set(170, 5, 8);
    const e1rm = estimateOneRepMax(topSet)!;
    const back = targetsFor(squat(), { training: 180 }, [topSet])[1];
    expect(back.synced).toBe(true);
    expect(back.loadKg).toBe(Math.floor((0.75 * e1rm) / 2.5) * 2.5);
    expect(back.anchor).toEqual({ loadKg: 170, reps: 5, rpe: 8 });
  });

  it("does not re-price off a warm-up or a set logged without an RPE", () => {
    const back = targetsFor(squat(), { training: 200 }, [set(100, 5, null, true), set(170, 5, null)])[1];
    expect(back).toMatchObject({ loadKg: 150, synced: false });
  });

  it("leaves an unresolvable percentage as a percentage rather than guessing", () => {
    const back = targetsFor(squat(), {})[1];
    expect(back).toMatchObject({ loadKg: null, unresolved: true, display: "75%" });
  });

  it("handles every kind, including a line with no load at all", () => {
    const plan = planDay([
      line({ setCount: 1, load: "142.5" }),
      line({ setCount: 1, load: "72.5% @8" }),
      line({ setCount: 1, load: "moderate, 2 in the tank" }),
      line({ setCount: 1, load: null }),
    ])[0];
    const targets = targetsFor(plan, { training: 120 });
    expect(targets.map((t) => t.kind)).toEqual(["fixed", "capped", "freeform", null]);
    expect(targets.map((t) => t.loadKg)).toEqual([142.5, 85, null, null]);
    expect(targets[1].rpe).toBe(8);
    expect(targets[2].display).toBe("moderate, 2 in the tank");
    expect(targets[3].display).toBe("");
  });

  it("writes a snapshot a set can carry, whatever the plan says later", () => {
    const [top, back] = targetsFor(squat(), { training: 200 });
    expect(top.snapshot).toBe("5 reps · RPE 8");
    expect(back.snapshot).toBe("5 reps · 150 kg (75%)");
    const single = targetsFor(planDay([line({ reps: 1, load: "@9" })])[0], {})[0];
    expect(single.snapshot).toBe("1 rep · RPE 9");
    const range = targetsFor(planDay([line({ reps: 8, repMax: 10, load: null })])[0], {})[0];
    expect(range.snapshot).toBe("8–10 reps");
  });
});

describe("the next set", () => {
  const plan = () =>
    planDay([line({ id: "top", setCount: 1, load: "@8" }), line({ id: "back", setCount: 2, load: "75%" })])[0];

  it("counts working sets only, so warm-ups never consume a prescribed set", () => {
    const logged = [set(60, 5, null, true), set(100, 3, null, true)];
    const targets = targetsFor(plan(), { training: 200 }, logged);
    expect(nextTarget(targets, logged)?.prescriptionId).toBe("top");
  });

  it("moves on as sets are logged, and runs out after the last prescribed set", () => {
    const one = [set(170, 5, 8)];
    expect(nextTarget(targetsFor(plan(), {}, one), one)?.setNumber).toBe(2);
    const all = [set(170, 5, 8), set(152.5, 5, null), set(152.5, 5, null)];
    expect(nextTarget(targetsFor(plan(), {}, all), all)).toBeNull();
  });

  it("describes itself in one line", () => {
    const targets = targetsFor(plan(), { training: 200 });
    expect(targetLine(targets[1])).toBe("Set 2 of 3 · 5 reps · 150 kg (75%)");
  });
});

describe("what the athlete reads above the rows", () => {
  it("summarises each line, and says when a weight came from today's top set", () => {
    const plan = planDay([
      line({ setCount: 1, load: "@8" }),
      line({ setCount: 3, load: "75%", notes: "belt on" }),
      line({ setCount: 3, reps: 8, repMax: 10, load: null }),
    ])[0];
    expect(lineSummaries(plan, targetsFor(plan, { training: 200 }))).toEqual([
      "1 × 5 · RPE 8",
      "3 × 5 · 150 kg (75%) — belt on",
      "3 × 8–10",
    ]);
    const synced = targetsFor(plan, { training: 200 }, [set(170, 5, 8)]);
    expect(lineSummaries(plan, synced)[1]).toMatch(/\(from today's top set\)/);
  });

  it("shows a prescribed pause beside the reps and warm-ups after the line's sets (v15)", () => {
    const plan = planDay([
      line({ setCount: 3, load: "75%", pauseSeconds: 2, warmupSets: 2, notes: "belt on" }),
      line({ setCount: 3, load: "75%", pauseSeconds: 3 }),
      line({ setCount: 1, load: "@8", warmupSets: 1 }),
      line({ setCount: 3, reps: null, load: null, pauseSeconds: 2 }),
    ])[0];
    expect(lineSummaries(plan, targetsFor(plan, { training: 200 }))).toEqual([
      "3 × 5 · 2s pause · 150 kg (75%) · +2 warm-up — belt on",
      "3 × 5 · 3s pause · 150 kg (75%)",
      "1 × 5 · RPE 8 · +1 warm-up",
      "3 × — · 2s pause",
    ]);
  });

  it("reads zero warm-ups and a zero pause as none", () => {
    const plan = planDay([line({ setCount: 3, load: "75%", pauseSeconds: 0, warmupSets: 0 })])[0];
    expect(lineSummaries(plan, targetsFor(plan, { training: 200 }))).toEqual(["3 × 5 · 150 kg (75%)"]);
  });

  it("puts warm-ups with the top set, before a backoff", () => {
    const plan = planDay([line({ setCount: 1, reps: 3, load: "@8", backoff: "3 x 90%", warmupSets: 3, pauseSeconds: 2 })])[0];
    expect(lineSummaries(plan, targetsFor(plan, {}))).toEqual([
      "1 × 3 · 2s pause · RPE 8 · +3 warm-up, then 3 × 3 · 90% of top set",
    ]);
  });

  it("adds no target for a warm-up: they are rows the athlete loads, not prescribed sets", () => {
    const plain = planDay([line({ setCount: 3, load: "75%" })])[0];
    const marked = planDay([line({ setCount: 3, load: "75%", warmupSets: 2 })])[0];
    const strip = (targets: ReturnType<typeof targetsFor>) => targets.map((t) => ({ ...t, prescriptionId: "" }));
    expect(strip(targetsFor(marked, { training: 200 }))).toEqual(strip(targetsFor(plain, { training: 200 })));
    expect(targetsFor(marked, { training: 200 })).toHaveLength(3);
  });

  it("carries the pause into the snapshot stored on the set, so the CSV has it", () => {
    const paused = planDay([line({ setCount: 2, load: "75%", pauseSeconds: 2 })])[0];
    const [first] = targetsFor(paused, { training: 200 });
    expect(first.snapshot).toBe("5 reps · 2s pause · 150 kg (75%)");
    expect(targetLine(first)).toBe("Set 1 of 2 · 5 reps · 2s pause · 150 kg (75%)");
  });

  it("carries the pause onto a backoff's snapshot and the pound line too", () => {
    const paused = planDay([line({ setCount: 1, reps: 3, load: "@8", pauseSeconds: 3, backoff: "2 x 90%" })])[0];
    const logged = [set(180, 3, 8)];
    const [, backoff] = targetsFor(paused, {}, logged);
    expect(backoff.snapshot).toBe("3 reps · 3s pause · 160 kg (90% of top set)");
    const [lb] = targetsFor(paused, {}, [], undefined, "lb");
    expect(lb.shown).toBe("3 reps · 3s pause · RPE 8");
  });

  it("says when the coach wants a line filmed, on the summary and the next-set line", () => {
    const plan = planDay([
      line({ id: "top", setCount: 1, reps: 3, load: "@8", videoRequired: true, backoff: "2 x 90%" }),
      line({ id: "vol", setCount: 2, reps: 5, load: "75%" }),
    ])[0];
    const logged = [set(180, 3, 8)];
    const targets = targetsFor(plan, { training: 200 }, logged);
    expect(lineSummaries(plan, targets)[0]).toContain(" · video requested");
    expect(lineSummaries(plan, targets)[1]).not.toContain("video");
    // The flagged line's own set carries the ask; its backoffs and the next line do not.
    expect(targets.map((t) => t.videoRequired ?? false)).toEqual([true, false, false, false, false]);
    expect(targetLine(targets[0])).toBe("Set 1 of 5 · 3 reps · RPE 8 · film this set");
    expect(targetLine(targets[1])).not.toContain("film");
    // The ask is not part of the stored snapshot: the clip is the record of it.
    expect(targets[0].snapshot).not.toContain("film");
  });

  it("labels reps as a count, a range, or nothing", () => {
    expect(repsLabel(5, null)).toBe("5");
    expect(repsLabel(8, 10)).toBe("8–10");
    expect(repsLabel(5, 5)).toBe("5");
    expect(repsLabel(null, null)).toBe("");
  });
});

describe("feeding the set row's prefill", () => {
  const plan = () => planDay([line({ setCount: 1, load: "@8" }), line({ setCount: 2, load: "75%" })])[0];

  it("gives a stored-max weight to prefill as the coach's prescription", () => {
    const target = targetsFor(plan(), { training: 200 })[1];
    expect(resolvePrefill(prefillFrom(target))).toMatchObject({ loadKg: 150, reps: 5, source: "prescribed" });
  });

  it("gives a weight priced off today's top set as a suggestion, never as the coach's number", () => {
    const logged = [set(170, 5, 8)];
    const target = nextTarget(targetsFor(plan(), { training: 200 }, logged), logged)!;
    const prefill = resolvePrefill(prefillFrom(target));
    expect(prefill.source).toBe("suggested");
    expect(prefill.note).toBe("suggested from RPE 8 @ 170");
  });

  it("keeps the reps of an RPE set but leaves its load to the athlete", () => {
    const target = targetsFor(plan(), {})[0];
    expect(resolvePrefill(prefillFrom(target))).toMatchObject({ loadKg: null, reps: 5, source: "empty" });
    // ...and repeating the previous set still fills it, per prefill rule 3.
    expect(resolvePrefill({ ...prefillFrom(target), previousSetThisSession: { loadKg: 160, reps: 5 } })).toMatchObject({
      loadKg: 160,
      reps: 5,
    });
  });

  it("is empty with no target, so free logging behaves exactly as before", () => {
    expect(prefillFrom(null)).toEqual({ prescription: null, suggestion: null });
  });
});

describe("the maxes a percentage resolves against", () => {
  const entry = (over: Partial<ReferenceMaxEntry>): ReferenceMaxEntry => ({
    id: rowId(),
    exerciseId: "squat",
    kind: "training",
    valueKg: 200,
    effectiveFrom: "2026-09-01T00:00:00.000Z",
    recordedBy: "ruairi",
    ...over,
  });

  it("takes each kind for this exercise as of the date, and the estimate from the rollups", () => {
    const maxes = basisMaxesFor(
      "squat",
      [
        entry({ valueKg: 200 }),
        entry({ valueKg: 210, effectiveFrom: "2026-10-12T00:00:00.000Z" }),
        entry({ kind: "tested", valueKg: 220 }),
        entry({ exerciseId: "bench", valueKg: 140 }),
      ],
      new Map([["squat", { valueKg: 215, asOf: "2026-09-21T00:00:00.000Z" }]]),
      new Date("2026-09-28T00:00:00.000Z"),
    );
    // Next block's training max is dated in the future and stays invisible.
    expect(maxes).toEqual({ training: 200, tested: 220, estimated: 215 });
  });

  it("is empty for an exercise with no maxes", () => {
    expect(basisMaxesFor("row", [], new Map(), new Date())).toEqual({ training: null, tested: null, estimated: null });
  });

  /**
   * v33. The athlete's own word at onboarding is not a basis for anything: a
   * bare percentage still needs a training max (or a proven one), and the
   * prescription basis rules are exactly what they were.
   */
  it("never takes a self-reported max as the basis, so a percentage stays unresolved on it alone", () => {
    const reported = entry({ kind: "tested", valueKg: 250, source: "self_reported", recordedBy: "athlete" });
    const maxes = basisMaxesFor("squat", [reported], new Map(), new Date("2026-09-28T00:00:00.000Z"));
    expect(maxes).toEqual({ training: null, tested: null, estimated: null });

    const plan = planDay([
      line({ id: "top", setCount: 1, reps: 5, load: "@8" }),
      line({ id: "back", setCount: 1, reps: 5, load: "75%" }),
    ])[0];
    const [top, back] = targetsFor(plan, maxes);
    // The percentage shows bare. No weight is invented from the athlete's word.
    expect(back).toMatchObject({ loadKg: null });
    expect(top).toMatchObject({ loadKg: null, rpe: 8 });
  });

  it("leaves the proven number in charge when there is one, whatever was reported", () => {
    const maxes = basisMaxesFor(
      "squat",
      [
        entry({ kind: "tested", valueKg: 250, source: "self_reported", recordedBy: "athlete" }),
        entry({ kind: "tested", valueKg: 220 }),
        entry({ valueKg: 200 }),
      ],
      new Map(),
      new Date("2026-09-28T00:00:00.000Z"),
    );
    expect(maxes).toEqual({ training: 200, tested: 220, estimated: null });
  });
});

describe("stamping the logger's new rows with their targets", () => {
  // Squat: 3 x 5 at a fixed 140, then 1 x 3 at RPE 8.
  const squat = () =>
    planDay([
      line({ id: "work", setCount: 3, reps: 5, load: "140" }),
      line({ id: "top", setCount: 1, reps: 3, load: "@8" }),
    ])[0];
  const row = (clientSetId: string, over: Partial<PlannedRow> = {}): PlannedRow => ({
    exerciseId: "squat",
    clientSetId,
    loadKg: null,
    reps: null,
    rpe: null,
    isWarmup: false,
    planned: false,
    ...over,
  });
  const context = (logged: ReturnType<typeof set>[]) => (exerciseId: string) =>
    exerciseId === "squat"
      ? { logged, targets: targetsFor(squat(), {}, logged) }
      : { logged: [], targets: null };

  it("prefills a fresh row with the first prescribed set and remembers what it answers", () => {
    const [stamped] = prescribeNewRows([], [row("r1")], context([]));
    expect(stamped).toMatchObject({ loadKg: 140, reps: 5, prescriptionId: "work" });
    expect(stamped.prescribed).toBe("5 reps · 140 kg");
  });

  it("counts logged working sets and the rows ahead, so a third row gets set 3 and a fourth the top set", () => {
    const logged = [set(60, 5, null, true), set(140, 5, 8)];
    const before = [row("r2", { loadKg: 140, reps: 5 })];
    const after = prescribeNewRows(before, [...before, row("r3"), row("r4", { loadKg: 140, reps: 5 })], context(logged));
    expect(after[1]).toMatchObject({ prescriptionId: "work", loadKg: 140, reps: 5 });
    // An RPE line names no weight, so the repeated load stays and the reps change.
    expect(after[2]).toMatchObject({ prescriptionId: "top", loadKg: 140, reps: 3 });
  });

  it("drops the suggested flag when the coach's number replaces the engine's", () => {
    const suggested = row("r1", { loadKg: 175, reps: 5, note: "suggested from RPE 7 @ 170", suggested: true });
    const [stamped] = prescribeNewRows([], [suggested], context([]));
    // The first squat line prescribes 140 kg: the coach's, not a suggestion.
    expect(stamped).toMatchObject({ loadKg: 140, suggested: false });
  });

  it("keeps the flag on a suggestion when the line prescribes RPE and no weight", () => {
    const logged = [set(140, 5, 8)];
    const suggested = row("r3", { loadKg: 145, reps: 5, note: "suggested from RPE 7 @ 140", suggested: true });
    // The third new row is the squat plan's RPE top set: reps and RPE, no load.
    const [, , kept] = prescribeNewRows([], [row("r1"), row("r2"), suggested], context(logged));
    expect(kept).toMatchObject({ loadKg: 145, suggested: true, note: "suggested from RPE 7 @ 140" });
  });

  it("never touches a row already on screen, whatever the athlete typed into it", () => {
    const typed = row("r1", { loadKg: 150, reps: 4 });
    expect(prescribeNewRows([typed], [typed], context([]))[0]).toEqual(typed);
  });

  it("keeps a typed row untouched when a new row is planned beside it", () => {
    // The case above exits early because nothing is new. Here one row is new,
    // so every row goes through the per-row check, and the typed one has to
    // survive it: 150 x 4 is what the athlete entered, not the coach's 140 x 5.
    const typed = row("r1", { loadKg: 150, reps: 4 });
    const [kept, added] = prescribeNewRows([typed], [typed, row("r2")], context([]));
    expect(kept).toEqual(typed);
    // The new row is still priced: set 2 of the 3 x 5, since r1 sits ahead of it.
    expect(added).toMatchObject({ prescriptionId: "work", loadKg: 140, reps: 5 });
  });

  it("leaves extra sets beyond the prescription, warm-ups and unprescribed exercises alone", () => {
    const logged = [set(140, 5, 7), set(140, 5, 7), set(140, 5, 7), set(150, 3, 8)];
    const [extra, warmup, bench] = prescribeNewRows(
      [],
      [row("x", { loadKg: 150, reps: 3 }), row("w", { isWarmup: true }), row("b", { exerciseId: "bench" })],
      context(logged),
    );
    expect(extra).toEqual(row("x", { loadKg: 150, reps: 3 }));
    expect(warmup.prescriptionId).toBeUndefined();
    expect(bench.prescriptionId).toBeUndefined();
  });
});

/**
 * docs/reference-lift.md §6, ported from the design's scratch script. Ruairi,
 * 6 Oct 2026: "Tempo Bench at 70%" is 70% of the competition bench max.
 */
describe("a percentage of another lift: the worked examples", () => {
  const max = (over: Partial<ReferenceMaxEntry>): ReferenceMaxEntry => ({
    id: rowId(),
    exerciseId: "bench",
    kind: "training",
    valueKg: 150,
    effectiveFrom: "2026-10-01T00:00:00.000Z",
    recordedBy: "ruairi",
    ...over,
  });
  const names = new Map([
    ["bench", "Bench Press"],
    ["tempo", "Tempo Bench"],
  ]);
  const lookup = (entries: ReferenceMaxEntry[], asOf: string, estimated = new Map()) =>
    referenceLookup(entries, estimated, new Date(asOf), (id) => names.get(id));
  /** A Tempo Bench line, referencing the comp bench unless told otherwise. */
  const tempo = (load: string, over: Partial<Prescription> = {}) =>
    planDay([line({ exerciseId: "tempo", setCount: 3, reps: 5, load, referenceExerciseId: "bench", ...over })])[0];
  const target = (
    load: string,
    entries: ReferenceMaxEntry[],
    asOf = "2026-10-15T09:00:00.000Z",
    extra: { own?: Parameters<typeof targetsFor>[1]; logged?: ReturnType<typeof set>[]; estimated?: Map<string, { valueKg: number; asOf: string }>; over?: Partial<Prescription> } = {},
  ) => targetsFor(tempo(load, extra.over), extra.own ?? {}, extra.logged ?? [], lookup(entries, asOf, extra.estimated))[0];

  it("1. comp bench training 150: Tempo Bench 70% referencing it is 105 kg, and the tempo max is not consulted", () => {
    const t = target("70%", [max({}), max({ exerciseId: "tempo", valueKg: 120 })], undefined, { own: { training: 120 } });
    expect(t).toMatchObject({ loadKg: 105, display: "105 kg (70% of Bench Press)", synced: false, unresolved: false });
    // The same row on its own max -- today's behaviour -- is 84 rounded down.
    const own = targetsFor(tempo("70%", { referenceExerciseId: null }), { training: 120 })[0];
    expect(own).toMatchObject({ loadKg: 82.5, display: "82.5 kg (70%)" });
    expect(target("72.5%", [max({})]).loadKg).toBe(107.5);
  });

  it("2. the kind is the load text's, on the reference lift", () => {
    const entries = [max({ kind: "tested", valueKg: 157.5, effectiveFrom: "2026-09-20T00:00:00.000Z" }), max({})];
    const estimated = new Map([["bench", { valueKg: 160, asOf: "2026-10-05T00:00:00.000Z" }]]);
    // A bare percentage prices from the reference lift's e1RM first (Dec 2026): 70% of 160 = 112, floored.
    expect(target("70%", entries, undefined, { estimated }).loadKg).toBe(110);
    // Without an e1RM it is the training max, exactly as before.
    expect(target("70%", entries).loadKg).toBe(105);
    // 110.25 and 112, both rounded down.
    expect(target("70% of tested", entries, undefined, { estimated }).loadKg).toBe(110);
    expect(target("70% of e1rm", entries, undefined, { estimated }).loadKg).toBe(110);
    expect(target("70% @8", entries, undefined, { estimated })).toMatchObject({ loadKg: 110, rpe: 8 });
    expect(target("70% @8", entries)).toMatchObject({ loadKg: 105, rpe: 8 });
    expect(target("70% of tested", entries).snapshot).toBe("5 reps · 110 kg (70% of Bench Press, tested 157.5)");
  });

  it("3. the reference max moves mid-block: the live line follows it, the logged set's snapshot does not", () => {
    const entries = [
      max({ valueKg: 150 }),
      max({ valueKg: 155, effectiveFrom: "2026-10-20T00:00:00.000Z" }),
      max({ valueKg: 160, effectiveFrom: "2026-11-01T00:00:00.000Z" }),
    ];
    const oct15 = target("70%", entries, "2026-10-15T09:00:00.000Z");
    expect(oct15.loadKg).toBe(105);
    const [logged] = prescribeNewRows(
      [],
      [{ exerciseId: "tempo", clientSetId: "s1", loadKg: null, reps: null, rpe: null, isWarmup: false, planned: false }],
      () => ({ logged: [], targets: [oct15] }),
    );
    expect(logged).toMatchObject({ loadKg: 105, prescribed: "5 reps · 105 kg (70% of Bench Press, training 150)" });

    // A week later: 70% of 155 = 108.5, floored. The 1 Nov entry is invisible.
    const oct22 = target("70%", entries, "2026-10-22T09:00:00.000Z");
    expect(oct22).toMatchObject({ loadKg: 107.5, snapshot: "5 reps · 107.5 kg (70% of Bench Press, training 155)" });
    // A typo fix dated 1 Oct, entered later, wins the tie for 15 Oct from now on.
    const fixed = target("70%", [...entries, max({ valueKg: 152.5 })], "2026-10-15T09:00:00.000Z");
    expect(fixed.snapshot).toBe("5 reps · 105 kg (70% of Bench Press, training 152.5)");
    // The set already on screen is never re-priced, and its snapshot stays put.
    expect(prescribeNewRows([logged], [logged], () => ({ logged: [], targets: [oct22] }))[0]).toEqual(logged);
    expect(logged.prescribed).toBe("5 reps · 105 kg (70% of Bench Press, training 150)");
  });

  it("4. the reference lift has no max: unresolved, the lift named, the own max not used", () => {
    const tempoOnly = [max({ exerciseId: "tempo", valueKg: 120 })];
    const future = [max({ effectiveFrom: "2026-12-01T00:00:00.000Z" })];
    for (const entries of [tempoOnly, future]) {
      expect(target("70%", entries, undefined, { own: { training: 120 } })).toMatchObject({
        loadKg: null,
        unresolved: true,
        display: "70% of Bench Press",
        snapshot: "5 reps · 70% of Bench Press",
      });
    }
    expect(target("70% @8", tempoOnly)).toMatchObject({ loadKg: null, rpe: 8, display: "70% of Bench Press, stop at RPE 8" });
    // No lookup at all is the same honest failure, never the own max.
    expect(targetsFor(tempo("70%"), { training: 120 })[0]).toMatchObject({ loadKg: null, unresolved: true });
  });

  it("5. a reference row is never priced off its own exercise's sets (phase 1)", () => {
    // Today's comp bench single: 145 x 1 @9 is an e1RM of 149.1. Priced off
    // it, 70% is 102.5 -- phase 2's answer, still [SME to confirm], so a bench
    // line of its own gets it and the tempo line does not.
    expect(estimateOneRepMax({ loadKg: 145, reps: 1, rpe: 9 })).toBeCloseTo(149.1, 1);
    const benchOwn = planDay([line({ exerciseId: "bench", setCount: 3, reps: 5, load: "70%" })])[0];
    // Changed Dec 2026 (upward-only session basis): the stored max here is 140,
    // under today's 149.1, so the session still prices the line. Against a
    // stored 150 it used to drag 70% DOWN to 102.5; it now stays on 105.
    expect(targetsFor(benchOwn, { training: 140 }, [set(145, 1, 9)])[0]).toMatchObject({ loadKg: 102.5, synced: true });
    expect(targetsFor(benchOwn, { training: 150 }, [set(145, 1, 9)])[0]).toMatchObject({ loadKg: 105, synced: false });

    // The tempo bench's own first set, 110 x 5 @8, is an e1RM of 132: 70% of
    // it is 90 kg, the wrong lift. The reference row stays on the stored bench max.
    const tempoSet = [set(110, 5, 8)];
    expect(estimateOneRepMax({ loadKg: 110, reps: 5, rpe: 8 })).toBeCloseTo(132, 0);
    const own = targetsFor(tempo("70%", { referenceExerciseId: null }), {}, tempoSet)[0];
    expect(own).toMatchObject({ loadKg: 90, synced: true });
    const referenced = target("70%", [max({})], undefined, { logged: tempoSet });
    expect(referenced).toMatchObject({ loadKg: 105, synced: false, anchor: null });
    expect(target("70% of tested", [max({ kind: "tested", valueKg: 157.5 })], undefined, { logged: tempoSet }).loadKg).toBe(110);
  });

  it("keeps the reference for a non-percentage load without consulting it", () => {
    const t = target("@8", [max({})]);
    expect(t).toMatchObject({ loadKg: null, rpe: 8, display: "RPE 8", unresolved: false });
    // A reference to the line's own exercise is no reference.
    const self = targetsFor(tempo("70%", { referenceExerciseId: "tempo" }), { training: 120 })[0];
    expect(self.display).toBe("82.5 kg (70%)");
  });

  it("names the lift on the line summary only when a reference is set", () => {
    const plan = planDay([
      line({ id: "ref", exerciseId: "tempo", setCount: 3, reps: 5, load: "70%", referenceExerciseId: "bench" }),
      line({ id: "own", exerciseId: "tempo", setCount: 2, reps: 5, load: "70%" }),
    ])[0];
    expect(lineSummaries(plan, targetsFor(plan, { training: 120 }, [], lookup([max({})], "2026-10-15T09:00:00.000Z")))).toEqual([
      "3 × 5 · 105 kg (70% of Bench Press)",
      "2 × 5 · 82.5 kg (70%)",
    ]);
  });
});

describe("for an athlete who reads pounds", () => {
  const squat = () =>
    planDay([
      line({ id: "top", setCount: 1, reps: 5, load: "@8" }),
      line({ id: "back", setCount: 3, reps: 5, load: "75%" }),
    ])[0];

  it("floors a percentage to pound plates and shows it in pounds", () => {
    // 75% of 203 kg is 152.25 kg, or 335.7 lb: 335 on pound plates.
    const back = targetsFor(squat(), { training: 203 }, [], undefined, "lb")[1];
    expect(back.display).toBe("335 lb (75%)");
    expect(loadIn(back.loadKg!, "lb")).toBe(335);
  });

  it("still writes the snapshot in kilos, which is what the coach reads back", () => {
    const back = targetsFor(squat(), { training: 203 }, [], undefined, "lb")[1];
    expect(back.snapshot).toBe("5 reps · 151.95 kg (75%)");
    expect(targetLine(back)).toBe("Set 2 of 4 · 5 reps · 335 lb (75%)");
  });

  it("summarises the line in pounds above the rows", () => {
    expect(lineSummaries(squat(), targetsFor(squat(), { training: 203 }, [], undefined, "lb"))).toEqual([
      "1 × 5 · RPE 8",
      "3 × 5 · 335 lb (75%)",
    ]);
  });

  it("shows a coach's fixed kilos in pounds without re-rounding the coach's number", () => {
    const [fixed] = targetsFor(planDay([line({ load: "140" })])[0], {}, [], undefined, "lb");
    expect(fixed).toMatchObject({ loadKg: 140, display: "308.6 lb", snapshot: "5 reps · 140 kg" });
  });

  it("names a reference lift's basis in pounds on screen and in kilos on the set", () => {
    const entries: ReferenceMaxEntry[] = [
      {
        id: "m-lb",
        exerciseId: "bench",
        kind: "training",
        valueKg: 150,
        effectiveFrom: "2026-10-01T00:00:00.000Z",
        recordedBy: "ruairi",
      },
    ];
    const references = referenceLookup(entries, new Map(), new Date("2026-10-15T09:00:00.000Z"), (id) =>
      id === "bench" ? "Bench Press" : null,
    );
    const plan = planDay([line({ exerciseId: "tempo", reps: 5, load: "70%", referenceExerciseId: "bench" })])[0];
    const [t] = targetsFor(plan, {}, [], references, "lb");
    // 70% of 150 kg is 105 kg, or 231.5 lb: 230 on pound plates.
    expect(t.display).toBe("230 lb (70% of Bench Press)");
    expect(t.snapshot).toBe("5 reps · 104.33 kg (70% of Bench Press, training 150)");
    expect(targetLine(t)).toBe("Set 1 of 1 · 5 reps · 230 lb (70% of Bench Press, training 330.7)");
  });

  it("explains a suggestion priced off today's top set in pounds", () => {
    const row: PlannedRow = {
      exerciseId: "squat",
      clientSetId: "r2",
      loadKg: null,
      reps: null,
      rpe: null,
      isWarmup: false,
      planned: false,
    };
    const topSet = set(loadFromInput(405, "lb"), 5, 8);
    const [stamped] = prescribeNewRows(
      [],
      [row],
      () => ({ logged: [topSet], targets: targetsFor(squat(), {}, [topSet], undefined, "lb") }),
      "lb",
    );
    expect(stamped.note).toBe("suggested from RPE 8 @ 405");
    expect(Number.isInteger(loadIn(stamped.loadKg!, "lb") / 5)).toBe(true);
  });
});

describe("laying out a prescribed exercise's rows (F5)", () => {
  const exercise = (...lines: Partial<Prescription>[]) => planDay(lines.map((over) => line(over)))[0];
  const shape = (ex: ReturnType<typeof exercise>, logged: ReturnType<typeof set>[] = [], maxes = { training: 200 }) =>
    remainingShape(ex, targetsFor(ex, maxes, logged), logged).map((r) => (r.isWarmup ? "W" : "S")).join("");

  it("lays out every working set of every line, backoffs included", () => {
    const ex = exercise(
      { id: "top", setCount: 1, reps: 3, load: "@8", backoff: "2 x 90%" },
      { id: "vol", setCount: 3, reps: 5, load: "75%" },
    );
    expect(shape(ex)).toBe("SSSSSS");
  });

  it("puts a line's warm-ups ahead of its first working set, and only that line's", () => {
    const ex = exercise(
      { id: "top", setCount: 1, reps: 3, load: "@8", warmupSets: 3 },
      { id: "vol", setCount: 2, reps: 5, load: "75%", warmupSets: 1 },
    );
    expect(shape(ex)).toBe("WWWSWSS");
  });

  it("treats null, zero and absent warm-ups alike", () => {
    expect(shape(exercise({ setCount: 2, warmupSets: null }))).toBe("SS");
    expect(shape(exercise({ setCount: 2, warmupSets: 0 }))).toBe("SS");
    expect(shape(exercise({ setCount: 2 }))).toBe("SS");
  });

  it("lays out only what is left after a reload, never the done sets again", () => {
    const ex = exercise({ id: "vol", setCount: 3, reps: 5, load: "75%", warmupSets: 2 });
    // Two warm-ups and one working set logged: the line is under way.
    expect(shape(ex, [set(60, 5, null, true), set(100, 3, null, true), set(150, 5, 8)])).toBe("SS");
  });

  it("owes only the warm-ups not yet logged for a line not started", () => {
    const ex = exercise({ id: "vol", setCount: 2, reps: 5, load: "75%", warmupSets: 3 });
    expect(shape(ex, [set(60, 5, null, true), set(100, 3, null, true)])).toBe("WSS");
    expect(shape(ex, [set(60, 5, null, true), set(80, 5, null, true), set(100, 3, null, true), set(110, 1, null, true)])).toBe("SS");
  });

  it("credits warm-ups to the line they led into, not the one before", () => {
    const ex = exercise(
      { id: "top", setCount: 1, reps: 1, load: "@8", warmupSets: 2 },
      { id: "vol", setCount: 2, reps: 5, load: "75%", warmupSets: 1 },
    );
    // Top single done after its ramp, then one warm-up for the volume work.
    const logged = [set(100, 3, null, true), set(150, 1, null, true), set(190, 1, 8), set(140, 3, null, true)];
    expect(shape(ex, logged)).toBe("SS");
  });

  it("is empty once the prescription is done, and extra sets do not make it negative", () => {
    const ex = exercise({ setCount: 1, reps: 5, load: "75%", warmupSets: 1 });
    expect(shape(ex, [set(150, 5, 8)])).toBe("");
    expect(shape(ex, [set(150, 5, 8), set(150, 5, 9)])).toBe("");
  });

  it("follows a drop-until-RPE backoff one set at a time", () => {
    const ex = exercise({ setCount: 1, reps: 3, load: "@8", backoff: "-5% until @9" });
    expect(shape(ex)).toBe("SS");
  });
});

describe("prescribing the rows laid out at once (F5)", () => {
  const plan = () =>
    planDay([
      line({ id: "top", setCount: 1, reps: 3, load: "@8", videoRequired: true, warmupSets: 2 }),
      line({ id: "vol", setCount: 2, reps: 5, load: "75%", pauseSeconds: 2 }),
    ])[0];
  const blank = (clientSetId: string, isWarmup = false): PlannedRow => ({
    exerciseId: "squat",
    clientSetId,
    loadKg: null,
    reps: null,
    rpe: null,
    isWarmup,
    planned: true,
  });
  const context = () => () => ({ logged: [], targets: targetsFor(plan(), { training: 200 }) });

  it("prices every working row to its own set, and leaves warm-ups blank", () => {
    const rows = [blank("w1", true), blank("w2", true), blank("s1"), blank("s2"), blank("s3")];
    const out = prescribeNewRows([], rows, context());
    expect(out[0]).toEqual(rows[0]);
    expect(out[1]).toEqual(rows[1]);
    expect(out[2]).toMatchObject({ prescriptionId: "top", reps: 3, loadKg: null, videoRequired: true });
    expect(out[3]).toMatchObject({
      prescriptionId: "vol",
      reps: 5,
      loadKg: 150,
      prescribed: "5 reps · 2s pause · 150 kg (75%)",
    });
    expect(out[3]).not.toHaveProperty("videoRequired");
    expect(out[4]).toMatchObject({ prescriptionId: "vol", loadKg: 150 });
  });

  it("drops the coach's load for a swapped variant, keeps the reps, and names what was prescribed", () => {
    const targets = asVariant(targetsFor(plan(), { training: 200 }), "Squat");
    expect(targets.every((t) => t.loadKg === null && !t.synced)).toBe(true);
    expect(targets[1].snapshot).toBe("5 reps · 2s pause · 150 kg (75%) · prescribed Squat");
    const [, row] = prescribeNewRows([], [blank("s1"), blank("s2")], () => ({ logged: [], targets }));
    expect(row).toMatchObject({ prescriptionId: "vol", reps: 5, loadKg: null });
  });

  it("keeps the variant's own repeated load rather than blanking it", () => {
    const targets = asVariant(targetsFor(plan(), { training: 200 }), "Squat");
    const [row] = prescribeNewRows([], [{ ...blank("s1"), loadKg: 30, reps: 10 }], () => ({ logged: [], targets }));
    expect(row).toMatchObject({ loadKg: 30, reps: 3, prescriptionId: "top" });
  });

  it("adds the variant note to a pound athlete's line too", () => {
    const [t] = asVariant(targetsFor(plan(), { training: 200 }, [], undefined, "lb"), "Squat");
    expect(t.shown).toBe("3 reps · RPE 8 · prescribed Squat");
  });
});

describe("which lines the default-target suggestion applies to", () => {
  // One set of one line, resolved the way the logger does, against a 200 kg training max.
  const first = (over: Partial<Prescription>, logged: ReturnType<typeof set>[] = []) =>
    targetsFor(planDay([line(over)])[0], { training: 200 }, logged)[0];
  const rows = {
    percent: first({ load: "75%" }),
    blank: first({ load: null }),
    emptyString: first({ load: "" }),
    spaces: first({ load: "   " }),
    rpe: first({ load: "@8" }),
    capped: first({ load: "75% @8" }),
    fixed: first({ load: "142.5" }),
    freeform: first({ load: "heavy" }),
  };
  const backoff = () => {
    const [, back] = targetsFor(
      planDay([line({ setCount: 1, reps: 3, load: "@8", backoff: "2 x 90%" })])[0],
      { training: 200 },
      [set(170, 5, 8)],
    );
    return back;
  };

  it("isPercentOnly: a bare percentage, and only that", () => {
    expect(isPercentOnly(rows.percent)).toBe(true);
    expect(isPercentOnly(rows.blank)).toBe(false);
    expect(isPercentOnly(rows.rpe)).toBe(false);
    expect(isPercentOnly(rows.capped)).toBe(false);
    expect(isPercentOnly(rows.fixed)).toBe(false);
    expect(isPercentOnly(rows.freeform)).toBe(false);
    expect(isPercentOnly(backoff())).toBe(false);
    expect(isPercentOnly(null)).toBe(false);
  });

  it("isBlankLoad: an empty Load cell, however empty, and only that", () => {
    expect(rows.blank.kind).toBeNull();
    expect(isBlankLoad(rows.blank)).toBe(true);
    expect(isBlankLoad(rows.emptyString)).toBe(true);
    expect(isBlankLoad(rows.spaces)).toBe(true);
    expect(isBlankLoad(rows.percent)).toBe(false);
    expect(isBlankLoad(rows.rpe)).toBe(false);
    expect(isBlankLoad(rows.capped)).toBe(false);
    expect(isBlankLoad(rows.fixed)).toBe(false);
    // The coach wrote something the app cannot read: not blank.
    expect(isBlankLoad(rows.freeform)).toBe(false);
    expect(isBlankLoad(null)).toBe(false);
  });

  it("a backoff slot is not blank, though its kind is null too", () => {
    const back = backoff();
    expect(back.backoff).toBeDefined();
    expect(back.kind).toBeNull();
    expect(isBlankLoad(back)).toBe(false);
    expect(usesDefaultTarget(back)).toBe(false);
  });

  it("usesDefaultTarget: percent-only or blank; never fixed, capped, RPE, backoff or words", () => {
    expect(usesDefaultTarget(rows.percent)).toBe(true);
    expect(usesDefaultTarget(rows.blank)).toBe(true);
    expect(usesDefaultTarget(rows.fixed)).toBe(false);
    expect(usesDefaultTarget(rows.capped)).toBe(false);
    expect(usesDefaultTarget(rows.rpe)).toBe(false);
    expect(usesDefaultTarget(rows.freeform)).toBe(false);
    expect(usesDefaultTarget(null)).toBe(false);
  });
});

describe("pricing an untouched waiting row on a blank-load line", () => {
  const rowOf = (clientSetId: string, over: Partial<PlannedRow> = {}): PlannedRow => ({
    exerciseId: "squat",
    clientSetId,
    loadKg: 100,
    reps: 2,
    rpe: null,
    isWarmup: false,
    planned: true,
    ...over,
  });
  // What log-screen passes: the engine's default-target answer off the latest set.
  const suggest = (latest: { loadKg: number; reps: number; rpe?: number | null } | null) =>
    latest && latest.rpe === 6 ? { loadKg: 105, reps: latest.reps, fromRpe: 6, fromLoadKg: latest.loadKg } : null;
  const price = (over: Partial<Prescription>, logged: ReturnType<typeof set>[], waiting = suggest) => {
    const plan = planDay([line({ setCount: 3, ...over })])[0];
    const rows = [rowOf("w1")];
    return prescribeNewRows(
      rows,
      rows,
      () => ({ logged, targets: targetsFor(plan, { training: 150 }, logged) }),
      "kg",
      new Set(["w1"]),
      false,
      waiting,
    )[0];
  };
  const logged = [set(60, 3, 5), set(100, 2, 6)];

  it("carries the suggestion, marked, with the logged reps", () => {
    const row = price({ reps: null, load: null }, logged);
    expect(row).toMatchObject({ loadKg: 105, reps: 2, suggested: true, note: "suggested from RPE 6 @ 100" });
  });

  it("goes back to the plain repeat when the latest set gives none (a later hard set)", () => {
    const row = price({ setCount: 4, reps: null, load: null }, [...logged, set(105, 2, 9)]);
    expect(row).toMatchObject({ loadKg: 100, suggested: false });
    expect(row.note ?? null).toBeNull();
  });

  it("reads only the latest working set, warm-ups aside", () => {
    // The latest working set is the 100 x 2 @ 6; the warm-up after it is not an anchor.
    const row = price({ reps: null, load: null }, [...logged, set(40, 5, null, true)]);
    expect(row).toMatchObject({ loadKg: 105, suggested: true });
  });

  it("does not price a row that is not being repriced (the athlete touched it)", () => {
    const plan = planDay([line({ setCount: 3, reps: null, load: null })])[0];
    const touched = rowOf("t1", { loadKg: 102.5, touched: true });
    const [kept] = prescribeNewRows(
      [touched],
      [touched],
      () => ({ logged, targets: targetsFor(plan, {}, logged) }),
      "kg",
      new Set(),
      false,
      suggest,
    );
    expect(kept).toEqual(touched);
  });

  it("does nothing without a callback (held), and nothing on fixed, percent-only, capped or backoff lines", () => {
    expect(price({ reps: null, load: null }, logged, () => null)).toMatchObject({ loadKg: 100, suggested: false });
    for (const load of ["142.5", "75%", "75% @8", "@8", "heavy"]) {
      const row = price({ reps: 2, load }, logged);
      expect(row.suggested).not.toBe(true);
      expect(row.note ?? null).toBeNull();
    }
    const withBackoff = price({ reps: 2, load: "@8", backoff: "2 x 90%" }, logged);
    expect(withBackoff.suggested).not.toBe(true);
  });
});

describe("a bare percentage priced from the e1RM (Joey, 18 Dec 2026)", () => {
  const asOf = new Date("2026-12-18T00:00:00.000Z");
  const best = (valueKg: number) => new Map([["squat", { valueKg, asOf: "2026-12-01T00:00:00.000Z" }]]);
  const training = (valueKg: number): ReferenceMaxEntry => ({
    id: rowId(),
    exerciseId: "squat",
    kind: "training",
    valueKg,
    effectiveFrom: "2026-09-01T00:00:00.000Z",
    recordedBy: "ruairi",
  });
  const plan = (load: string) => planDay([line({ id: "sq", setCount: 2, reps: 5, load })])[0];

  it("prices, labels and prefills a line for an athlete who has only an e1RM", () => {
    const targets = targetsFor(plan("80%"), basisMaxesFor("squat", [], best(161), asOf));
    // 80% of 161 = 128.8, floored to 127.5.
    expect(targets[0]).toMatchObject({
      loadKg: 127.5,
      unresolved: false,
      synced: false,
      display: "127.5 kg (80%, e1RM 161)",
      snapshot: "5 reps · 127.5 kg (80%, e1RM 161)",
      // The sighted label stays "80%"; a screen reader hears what really priced it.
      percentLabel: { percent: 80, basis: "training max", pricedOff: "e1RM" },
    });
    expect(targets[1]).toMatchObject({ loadKg: 127.5, setNumber: 2 });
    expect(lineSummaries(plan("80%"), targets)).toEqual(["2 × 5 · 127.5 kg (80%, e1RM 161)"]);
    // The Log screen's KG box opens filled.
    expect(prefillFrom(targets[0]).prescription).toMatchObject({ loadKg: 127.5 });
  });

  it("still offers the easy-set bump on such a line: the gate is 'priced off a stored number', not 'off the training max'", () => {
    const [first] = targetsFor(plan("80%"), basisMaxesFor("squat", [], best(161), asOf));
    expect(first.percent).toBe(80);
  });

  it("changes nothing for an athlete whose only max is a training max", () => {
    const [first] = targetsFor(plan("80%"), basisMaxesFor("squat", [training(150)], new Map(), asOf));
    expect(first).toMatchObject({ loadKg: 120, display: "120 kg (80%)", snapshot: "5 reps · 120 kg (80%)", percent: 80 });
    expect(first.percentLabel).toEqual({ percent: 80, basis: "training max" });
  });

  it("prices off the e1RM for an athlete with both, which is the one behaviour change", () => {
    const [first] = targetsFor(plan("80%"), basisMaxesFor("squat", [training(150)], best(161.2), asOf));
    expect(first).toMatchObject({ loadKg: 127.5, display: "127.5 kg (80%, e1RM 161)" });
  });

  it("shows the percentage alone when the athlete has no max of any kind", () => {
    const [first] = targetsFor(plan("80%"), basisMaxesFor("squat", [], new Map(), asOf));
    expect(first).toMatchObject({ loadKg: null, unresolved: true, display: "80%", snapshot: "5 reps · 80%" });
    expect(prefillFrom(first).prescription).toMatchObject({ loadKg: null });
  });

  it("keeps a named basis exactly as written: no e1RM stands in for a missing tested max", () => {
    const maxes = basisMaxesFor("squat", [training(150)], best(161), asOf);
    expect(targetsFor(plan("80% of tested"), maxes)[0]).toMatchObject({ loadKg: null, unresolved: true, display: "80%" });
    expect(targetsFor(plan("80% of e1rm"), maxes)[0]).toMatchObject({ loadKg: 127.5, display: "127.5 kg (80%)" });
    // A named number is not the easy-set offer's to move.
    expect(targetsFor(plan("80% of e1rm"), maxes)[0].percent).toBeUndefined();
  });

  it("leaves a coach-written weight alone whatever maxes exist", () => {
    const maxes = basisMaxesFor("squat", [training(150)], best(300), asOf);
    expect(targetsFor(plan("100kg"), maxes)[0]).toMatchObject({ loadKg: 100, display: "100 kg" });
  });

  it("autoregulates against the resolved e1RM: up when today's set is higher, never down", () => {
    const maxes = basisMaxesFor("squat", [], best(161), asOf);
    // 5 @ RPE 8 on 170 estimates 204: higher, so it takes over.
    expect(targetsFor(plan("80%"), maxes, [{ loadKg: 170, reps: 5, rpe: 8 }])[1]).toMatchObject({ loadKg: 162.5, synced: true });
    // 100 x 2 @ RPE 6 estimates 116: lower, so the line stays on the e1RM.
    expect(targetsFor(plan("80%"), maxes, [{ loadKg: 100, reps: 2, rpe: 6 }])[1]).toMatchObject({ loadKg: 127.5, synced: false });
  });

  it("prices a reference row from the reference lift's own e1RM, never the line's own lift", () => {
    const bench = planDay([line({ id: "tb", exerciseId: "tempo", setCount: 1, reps: 5, load: "70%", referenceExerciseId: "bench" })])[0];
    const estimated = new Map([
      ["bench", { valueKg: 160, asOf: "2026-12-01T00:00:00.000Z" }],
      ["tempo", { valueKg: 300, asOf: "2026-12-01T00:00:00.000Z" }],
    ]);
    const maxes = basisMaxesFor("tempo", [], estimated, asOf);
    const lookup = referenceLookup([], estimated, asOf, () => "Bench Press");
    expect(targetsFor(bench, maxes, [], lookup)[0]).toMatchObject({
      loadKg: 110,
      display: "110 kg (70% of Bench Press, e1RM 160)",
      snapshot: "5 reps · 110 kg (70% of Bench Press, e1RM 160)",
    });
  });
});
