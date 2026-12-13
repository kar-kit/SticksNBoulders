import { applyLineOp, commitCell } from "./editor";
import type { Prescription, ProgramOpInput } from "./program";
import { planDay, targetsFor } from "./session-plan";
import { offerFromEasySet } from "@/lib/strength/easy-set-offer";
import {
  applySetOp,
  composeRpe,
  mergeLoad,
  rpeBlockedReason,
  parseRpeCell,
  splitRpe,
  groupLines,
  headerOf,
  isSingleUpdate,
  planGroup,
  resizeSets,
  runPlan,
  setRowsOf,
  specOf,
  type GroupPlan,
  type SetSpec,
} from "./set-rows";

let seq = 0;
let added = 0;
beforeEach(() => {
  seq = 0;
  added = 0;
});
const line = (over: Partial<Prescription> = {}): Prescription => ({
  id: `l${++seq}`,
  programId: "p1",
  weekId: "w1",
  dayId: "d1",
  exerciseId: "squat",
  position: seq,
  setCount: 3,
  reps: 5,
  repMax: null,
  load: "75%",
  loadKind: "percent",
  restSeconds: null,
  notes: null,
  backoff: null,
  videoRequired: false,
  referenceExerciseId: null,
  warmupSets: null,
  pauseSeconds: null,
  updatedAt: "2026-09-20T00:00:00.000Z",
  ...over,
});

/** The stored lines after a plan is sent, as the server would hold them. */
function apply(group: Prescription[], plan: GroupPlan): Prescription[] {
  const removed = new Set(plan.removes);
  const kept = group
    .filter((l) => !removed.has(l.id))
    .map((l) => plan.updates.reduce<Prescription>((acc, op) => applyLineOp(acc, op), l));
  const created = plan.adds.map((op) =>
    line({
      id: `new${++added}`,
      setCount: op.setCount,
      reps: op.reps ?? null,
      repMax: op.repMax ?? null,
      load: op.load ?? null,
      restSeconds: op.restSeconds ?? null,
      notes: op.notes ?? null,
      backoff: op.backoff ?? null,
      videoRequired: op.videoRequired ?? false,
      referenceExerciseId: op.referenceExerciseId ?? null,
      warmupSets: op.warmupSets ?? null,
      pauseSeconds: op.pauseSeconds ?? null,
    }),
  );
  return [...kept, ...created];
}

const edit = (group: Prescription[], index: number, column: "reps" | "load" | "rest" | "notes", text: string) => {
  const rows = setRowsOf(group);
  const virtual = { ...rows[index].line, setCount: 1, ...rows[index].spec };
  const result = commitCell(virtual, column, text);
  if (!("op" in result)) throw new Error("no op");
  const sets = rows.map((row, i) => (i === index ? applySetOp(row.spec, result.op) : row.spec));
  return planGroup(group, sets, headerOf(group));
};

describe("grouping lines into exercise blocks", () => {
  it("joins adjacent lines of one exercise and starts a new block for another", () => {
    const groups = groupLines([line(), line({ setCount: 1, load: "@8" }), line({ exerciseId: "bench" }), line()]);
    expect(groups.map((g) => g.length)).toEqual([2, 1, 1]);
  });

  it("ends a block at a backoff, and at a line the header could not speak for", () => {
    expect(groupLines([line({ backoff: "3 x 90%" }), line()]).length).toBe(2);
    expect(groupLines([line(), line({ warmupSets: 2 })]).length).toBe(2);
    expect(groupLines([line(), line({ pauseSeconds: 2 })]).length).toBe(2);
    expect(groupLines([line(), line({ videoRequired: true })]).length).toBe(2);
  });

  it("keeps a line the editor says to keep apart", () => {
    const [a, b] = [line(), line()];
    expect(groupLines([a, b], (l) => l.id === b.id).length).toBe(2);
  });
});

describe("one row per set", () => {
  it("expands a 3 x 5 line into three rows that read the same", () => {
    const rows = setRowsOf([line()]);
    expect(rows.map((r) => r.index)).toEqual([0, 1, 2]);
    expect(rows.every((r) => r.spec.load === "75%" && r.spec.reps === 5)).toBe(true);
  });

  it("an untouched group writes nothing", () => {
    const group = [line()];
    const plan = planGroup(group, setRowsOf(group).map((r) => r.spec), headerOf(group));
    expect(plan).toEqual({ updates: [], removes: [], adds: [], kept: [group[0].id] });
  });
});

describe("collapse: identical rows save compactly", () => {
  it("three identical rows are one line of 3 sets", () => {
    const group = [line({ setCount: 1 }), line({ setCount: 1 }), line({ setCount: 1 })];
    const plan = planGroup(group, setRowsOf(group).map((r) => r.spec), headerOf(group));
    // Existing separate-but-identical lines merge into the first, the rest go.
    expect(plan.updates).toEqual([{ op: "updatePrescription", prescriptionId: group[0].id, setCount: 3 }]);
    expect(plan.removes).toEqual([group[1].id, group[2].id]);
    expect(plan.adds).toEqual([]);
  });

  it("editing a row back to match its neighbours collapses the split again", () => {
    const group = [line()];
    const split = apply(group, edit(group, 1, "load", "@8"));
    expect(split.map((l) => [l.setCount, l.load])).toEqual([[1, "75%"], [1, "@8"], [1, "75%"]]);
    const back = apply(split, edit(split, 1, "load", "75%"));
    expect(back.map((l) => [l.setCount, l.load])).toEqual([[3, "75%"]]);
  });
});

describe("expansion: a different row saves as distinct lines", () => {
  it("row 2 at @8 becomes 75%, @8, 75% and the first line keeps its id", () => {
    const group = [line()];
    const plan = edit(group, 1, "load", "@8");
    expect(plan.updates).toEqual([{ op: "updatePrescription", prescriptionId: group[0].id, setCount: 1 }]);
    expect(plan.adds.map((a) => [a.setCount, a.load, a.reps])).toEqual([[1, "@8", 5], [1, "75%", 5]]);
    expect(plan.removes).toEqual([]);
  });

  it("the last row differing is two lines, not three", () => {
    const group = [line()];
    const lines = apply(group, edit(group, 2, "reps", "3"));
    expect(lines.map((l) => [l.setCount, l.reps])).toEqual([[2, 5], [1, 3]]);
  });

  it("each set carries its own reps, load, rest and note", () => {
    let lines = [line()];
    lines = apply(lines, edit(lines, 0, "load", "142.5"));
    lines = apply(lines, edit(lines, 1, "reps", "3"));
    lines = apply(lines, edit(lines, 2, "rest", "3:00"));
    lines = apply(lines, edit(lines, 2, "notes", "pause the last rep"));
    expect(setRowsOf(lines).map((r) => [r.spec.reps, r.spec.load, r.spec.restSeconds, r.spec.notes])).toEqual([
      [5, "142.5", null, null],
      [3, "75%", null, null],
      [5, "75%", 180, "pause the last rep"],
    ]);
  });
});

describe("Sets adds and removes rows", () => {
  it("3 to 4 adds a row that copies the last, and stays one compact line", () => {
    const group = [line()];
    const plan = planGroup(group, resizeSets(setRowsOf(group).map((r) => r.spec), 4), headerOf(group));
    expect(plan.updates).toEqual([{ op: "updatePrescription", prescriptionId: group[0].id, setCount: 4 }]);
    expect(isSingleUpdate(plan)).toBe(true);
  });

  it("3 to 2 removes the last row", () => {
    const group = [line()];
    const plan = planGroup(group, resizeSets(setRowsOf(group).map((r) => r.spec), 2), headerOf(group));
    expect(plan.updates).toEqual([{ op: "updatePrescription", prescriptionId: group[0].id, setCount: 2 }]);
  });

  it("growing a split group copies the last row's own values", () => {
    let lines = [line()];
    lines = apply(lines, edit(lines, 2, "load", "@8"));
    const sets = resizeSets(setRowsOf(lines).map((r) => r.spec), 4);
    expect(sets.at(-1)).toEqual(sets.at(-2));
    const grown = apply(lines, planGroup(lines, sets, headerOf(lines)));
    expect(grown.map((l) => [l.setCount, l.load])).toEqual([[2, "75%"], [2, "@8"]]);
  });

  it("shrinking a split group removes from the end, dropping a line that empties", () => {
    let lines = [line()];
    lines = apply(lines, edit(lines, 2, "load", "@8"));
    const plan = planGroup(lines, resizeSets(setRowsOf(lines).map((r) => r.spec), 2), headerOf(lines));
    expect(plan.removes).toEqual([lines[1].id]);
    expect(apply(lines, plan).map((l) => [l.setCount, l.load])).toEqual([[2, "75%"]]);
  });
});

describe("exercise-level fields stay where the athlete side reads them", () => {
  const header = { warmupSets: 2, pauseSeconds: 2, videoRequired: true, backoff: "3 x 90%" };

  it("warm-up on the first line, backoff on the last, pause and video on every line", () => {
    const group = [line({ ...{ warmupSets: 2, pauseSeconds: 2, videoRequired: true, backoff: "3 x 90%" } })];
    const lines = apply(group, edit(group, 1, "load", "@8"));
    expect(lines.map((l) => [l.warmupSets, l.pauseSeconds, l.videoRequired, l.backoff])).toEqual([
      [2, 2, true, null],
      [null, 2, true, null],
      [null, 2, true, "3 x 90%"],
    ]);
    expect(headerOf(lines)).toEqual(header);
  });
});

describe("existing shapes round trip", () => {
  const shapes: Array<[string, Partial<Prescription>]> = [
    ["3x5 @75%", { setCount: 3, reps: 5, load: "75%" }],
    ["3x5 @8", { setCount: 3, reps: 5, load: "@8" }],
    ["1x1 142.5", { setCount: 1, reps: 1, load: "142.5" }],
    ["3x8-10 @7", { setCount: 3, reps: 8, repMax: 10, load: "@7" }],
    ["top set with a backoff", { setCount: 1, reps: 3, load: "@8", backoff: "3 x 90%" }],
    ["no load at all", { setCount: 4, reps: null, load: null }],
  ];

  it.each(shapes)("%s opens and saves back as itself", (_name, over) => {
    const group = [line(over)];
    const sets = setRowsOf(group).map((r) => r.spec);
    expect(sets).toHaveLength(group[0].setCount);
    const plan = planGroup(group, sets, headerOf(group));
    expect(plan.updates).toEqual([]);
    expect(plan.adds).toEqual([]);
    expect(plan.removes).toEqual([]);
  });

  it("a backoff line keeps its rule through a per-set edit and still ends its block", () => {
    const group = [line({ setCount: 3, load: "75%", backoff: "-5% until @9" })];
    const lines = apply(group, edit(group, 0, "load", "@8"));
    expect(lines.at(-1)?.backoff).toBe("-5% until @9");
    expect(groupLines([...lines, line({ setCount: 2 })]).map((g) => g.length)).toEqual([2, 1]);
  });
});

describe("sending a plan", () => {
  it("adds go last in the day, so a block in the middle is reordered back into place", async () => {
    const before = line({ exerciseId: "bench", setCount: 1 });
    const group = [line()];
    const after = line({ exerciseId: "row", setCount: 1 });
    const sent: ProgramOpInput[] = [];
    let n = 0;
    const send = async (op: ProgramOpInput) => {
      sent.push(op);
      return { rowId: `n${++n}` };
    };
    const plan = edit(group, 1, "load", "@8");
    await runPlan(plan, { send, dayId: "d1", dayLineIds: [before.id, group[0].id, after.id] }, group);
    const reorder = sent.at(-1);
    expect(reorder).toEqual({
      op: "reorder",
      level: "prescriptions",
      parentId: "d1",
      orderedIds: [before.id, group[0].id, "n2", "n3", after.id],
    });
  });

  it("does not reorder when the block is already last", async () => {
    const group = [line()];
    const sent: ProgramOpInput[] = [];
    const send = async (op: ProgramOpInput) => {
      sent.push(op);
      return { rowId: "n" };
    };
    await runPlan(edit(group, 1, "load", "@8"), { send, dayId: "d1", dayLineIds: [group[0].id] }, group);
    expect(sent.some((op) => op.op === "reorder")).toBe(false);
  });
});

describe("the logger reads a per-set program unchanged", () => {
  const specs = (group: Prescription[]): SetSpec[] => setRowsOf(group).map((r) => specOf(r.line));

  it("75% then @8 prices the percent sets off the training max and leaves the RPE set to the athlete", () => {
    let lines = [line({ setCount: 3, reps: 5, load: "75%" })];
    lines = apply(lines, edit(lines, 1, "load", "@8"));
    const [exercise] = planDay(lines);
    const targets = targetsFor(exercise, { training: 200 });
    expect(targets.map((t) => [t.setNumber, t.kind, t.loadKg, t.rpe])).toEqual([
      [1, "percent", 150, null],
      [2, "rpe", null, 8],
      [3, "percent", 150, null],
    ]);
    // The easy-set offer keys off `percent` on a set priced off the stored max.
    expect(targets.map((t) => t.percent)).toEqual([75, undefined, 75]);
    expect(specs(lines).map((s) => s.load)).toEqual(["75%", "@8", "75%"]);
  });

  it("an easy set before a percent set still earns the same offer as on a compact line", () => {
    const compactLine = [line({ setCount: 1, reps: 5, load: "75%" })];
    let split = [line({ setCount: 2, reps: 5, load: "75%" })];
    split = apply(split, edit(split, 0, "load", "@5"));
    const compact = targetsFor(planDay(compactLine)[0], { training: 100 })[0];
    const afterSplit = targetsFor(planDay(split)[0], { training: 100 })[1];
    expect(afterSplit.percent).toBe(compact.percent);
    expect(afterSplit.loadKg).toBe(compact.loadKg);
    const offer = offerFromEasySet(
      { loadKg: 90, reps: 5, rpe: 4, isWarmup: false },
      { percent: afterSplit.percent!, loadKg: afterSplit.loadKg! },
    );
    expect(offer).not.toBeNull();
  });

  it("an unchanged program expands to the same sets as before", () => {
    const stored = [line({ id: "a", setCount: 1, reps: 5, load: "@8" }), line({ id: "b", setCount: 3, reps: 5, load: "75%" })];
    const before = targetsFor(planDay(stored)[0], { training: 200 }).map((t) => [t.prescriptionId, t.display]);
    const group = groupLines(stored)[0];
    const plan = planGroup(group, setRowsOf(group).map((r) => r.spec), headerOf(group));
    // Opening the editor and leaving a cell alone saves nothing, so the targets cannot move.
    expect(plan).toMatchObject({ updates: [], adds: [], removes: [] });
    expect(before).toEqual([["a", "RPE 8"], ["b", "150 kg (75%)"], ["b", "150 kg (75%)"], ["b", "150 kg (75%)"]]);
  });
});

describe("a set's RPE is its own cell, stored in the load text the logger parses", () => {
  it("reads and writes the forms a coach types", () => {
    expect(splitRpe("@7")).toEqual({ load: "", rpe: 7 });
    expect(splitRpe("75% @8")).toEqual({ load: "75%", rpe: 8 });
    expect(splitRpe("75%")).toEqual({ load: "75%", rpe: null });
    expect(splitRpe("142.5")).toEqual({ load: "142.5", rpe: null });
    expect(splitRpe(null)).toEqual({ load: "", rpe: null });
    expect(composeRpe("", 7)).toEqual({ ok: true, load: "@7" });
    expect(composeRpe("75%", 8.5)).toEqual({ ok: true, load: "75% @8.5" });
    expect(composeRpe("75%", null)).toEqual({ ok: true, load: "75%" });
    expect(composeRpe("", null)).toEqual({ ok: true, load: null });
  });

  it("refuses an RPE with a kilo load or words, rather than store text that loses the RPE", () => {
    expect(composeRpe("142.5", 8)).toMatchObject({ ok: false });
    expect(composeRpe("work up", 8)).toMatchObject({ ok: false });
    // A typed weight over a row that had an RPE keeps the weight and drops the RPE: the cell is off beside it.
    expect(mergeLoad("142.5", 8)).toEqual({ ok: true, load: "142.5" });
    expect(mergeLoad("work up", 8)).toEqual({ ok: true, load: "work up" });
    expect(mergeLoad("142.5", null)).toEqual({ ok: true, load: "142.5" });
  });

  it("says why an RPE cell is off: a fixed weight or words, never a percentage, an RPE or nothing", () => {
    expect(rpeBlockedReason("142.5")).toBe("RPE does not apply to a fixed weight");
    expect(rpeBlockedReason("140 kg")).toBe("RPE does not apply to a fixed weight");
    expect(rpeBlockedReason("work up")).toBe("RPE does not apply to a load written as words");
    for (const ok of [null, "", "75%", "@8", "75% @8"]) expect(rpeBlockedReason(ok)).toBeNull();
  });

  it("a typed @7 in the load cell is RPE 7, and a typed load keeps the row's RPE", () => {
    expect(mergeLoad("@7", 6)).toEqual({ ok: true, load: "@7" });
    expect(mergeLoad("75% @8", 6)).toEqual({ ok: true, load: "75% @8" });
    expect(mergeLoad("75%", 8)).toEqual({ ok: true, load: "75% @8" });
    expect(mergeLoad("", 8)).toEqual({ ok: true, load: "@8" });
  });

  it("the RPE cell takes 7, @7 or rpe 7, on the coach's scale, or nothing", () => {
    expect(parseRpeCell("7")).toEqual({ ok: true, value: 7 });
    expect(parseRpeCell("@7.5")).toEqual({ ok: true, value: 7.5 });
    expect(parseRpeCell("rpe 8")).toEqual({ ok: true, value: 8 });
    expect(parseRpeCell("")).toEqual({ ok: true, value: null });
    for (const bad of ["5", "10.5", "7.25", "hard"]) expect(parseRpeCell(bad)).toMatchObject({ ok: false });
  });

  it("three rows at RPE 6, 7, 8 save as three lines and the logger reads three targets with those RPEs", () => {
    let lines = [line({ setCount: 3, reps: 5, load: null, loadKind: null })];
    const sets = setRowsOf(lines).map((r) => r.spec);
    [6, 7, 8].forEach((rpe, i) => {
      const composed = composeRpe(splitRpe(sets[i].load).load, rpe);
      if (!composed.ok) throw new Error(composed.reason);
      sets[i] = { ...sets[i], load: composed.load };
    });
    const plan = planGroup(lines, sets, headerOf(lines));
    lines = apply(lines, plan);
    expect(lines.map((l) => [l.setCount, l.reps, l.load])).toEqual([[1, 5, "@6"], [1, 5, "@7"], [1, 5, "@8"]]);
    const targets = targetsFor(planDay(lines)[0], { training: 200 });
    expect(targets.map((t) => [t.setNumber, t.kind, t.rpe, t.loadKg, t.display])).toEqual([
      [1, "rpe", 6, null, "RPE 6"],
      [2, "rpe", 7, null, "RPE 7"],
      [3, "rpe", 8, null, "RPE 8"],
    ]);
  });

  it("identical rows (same RPE) still save compactly, and a differing RPE is never merged away", () => {
    const group = [line({ setCount: 3, load: null, loadKind: null })];
    const same = setRowsOf(group).map((r) => ({ ...r.spec, load: "@7" }));
    expect(planGroup(group, same, headerOf(group)).adds).toEqual([]);
    const mixed = same.map((spec, i) => (i === 1 ? { ...spec, load: "@8" } : spec));
    expect(apply(group, planGroup(group, mixed, headerOf(group))).map((l) => [l.setCount, l.load])).toEqual([
      [1, "@7"],
      [1, "@8"],
      [1, "@7"],
    ]);
  });

  it("an RPE on a percentage is the capped form the logger already reads", () => {
    const lines = [line({ setCount: 1, load: "75% @8", loadKind: "capped" })];
    const [target] = targetsFor(planDay(lines)[0], { training: 200 });
    expect([target.kind, target.rpe, target.loadKg]).toEqual(["capped", 8, 150]);
  });
});
