import { describe, expect, it } from "vitest";
import { TEST_CTX } from "@/lib/marketing/email/kit/testing";
import { weeklySummaryTemplate } from "@/lib/marketing/email/templates/weekly-summary";
import { COMPETITION_LIFTS } from "@/lib/strength/dots";
import { estimateOneRepMax } from "@/lib/strength/e1rm";
import { rollupFrom } from "@/lib/strength/rollup";
import { competitionLiftOf, weekdayName, weeklySummaryInput, type WeeklyExerciseInfo, type WeeklyInput, type WeeklySessionRow, type WeeklySetRow } from "./weekly-input";

const EXERCISES = new Map<string, WeeklyExerciseInfo>([
  ["sq", { name: "Squat", lift: "squat" }],
  ["bp", { name: "Bench press", lift: "bench" }],
  ["dl", { name: "Deadlift", lift: "deadlift" }],
  ["row", { name: "Barbell row", lift: null }],
  ["run", { name: "Treadmill", lift: null }],
]);

let n = 0;
const set = (exerciseId: string, loadKg: number, reps: number, at: string, over: Partial<WeeklySetRow> = {}): WeeklySetRow => {
  const rpe = over.rpe === undefined ? 8 : over.rpe;
  const warm = over.isWarmup ?? false;
  return {
    clientSetId: `set-${++n}`,
    sessionId: "s-unset",
    exerciseId,
    loadKg,
    reps,
    rpe,
    isWarmup: warm,
    e1rmKg: warm ? null : estimateOneRepMax({ loadKg, reps, rpe, isWarmup: false }),
    loggedAt: new Date(at),
    ...over,
  };
};
const session = (id: string, startedAt: string, finished = true): WeeklySessionRow => ({ id, startedAt: new Date(startedAt), finished });
const inSession = (id: string, rows: WeeklySetRow[]): WeeklySetRow[] => rows.map((r) => ({ ...r, sessionId: id }));

const base = (over: Partial<WeeklyInput>): WeeklyInput => ({
  athleteName: "Sam Example",
  weekOf: new Date("2026-12-09T12:00:00Z"),
  sessions: [],
  sets: [],
  exercises: EXERCISES,
  sessionsPlanned: null,
  next: null,
  ...over,
});

describe("a week with no finished session sends nothing", () => {
  it("returns null for no sessions, for an unfinished one, and for sessions in other weeks", () => {
    const sets = inSession("a", [set("sq", 100, 5, "2026-12-08T10:00:00Z")]);
    expect(weeklySummaryInput(base({ sessions: [], sets }))).toBeNull();
    expect(weeklySummaryInput(base({ sessions: [session("a", "2026-12-08T09:30:00Z", false)], sets }))).toBeNull();
    expect(weeklySummaryInput(base({ sessions: [session("a", "2026-12-01T09:30:00Z")], sets }))).toBeNull();
    expect(weeklySummaryInput(base({ sessions: [session("a", "2026-12-14T09:30:00Z")], sets }))).toBeNull();
  });
});

describe("an ordinary week, 7 to 13 Dec 2026", () => {
  const prev = inSession("p", [set("sq", 100, 5, "2026-12-02T10:00:00Z"), set("sq", 100, 5, "2026-12-02T10:10:00Z")]); // 1000 kg last week
  const mon = inSession("m", [
    set("sq", 60, 5, "2026-12-07T09:50:00Z", { isWarmup: true }),
    set("sq", 100, 5, "2026-12-07T10:00:00Z"), // 500
    set("sq", 100, 5, "2026-12-07T10:10:00Z"), // 500
    set("sq", 110, 3, "2026-12-07T10:20:00Z", { failed: true }), // counts for sets and tonnage (330), never a best
  ]);
  const sun = inSession("u", [set("bp", 80, 5, "2026-12-13T17:59:00Z"), set("run", 0, 0, "2026-12-13T18:05:00Z", { durationSeconds: 600, level: 9 })]);
  const sessions = [session("p", "2026-12-02T09:30:00Z"), session("m", "2026-12-07T09:30:00Z"), session("u", "2026-12-13T17:30:00Z")];
  const after = inSession("x", [set("sq", 300, 1, "2026-12-14T10:00:00Z")]);
  const d = weeklySummaryInput(base({ sessions, sets: [...prev, ...mon, ...sun, ...after], sessionsPlanned: 3, next: { day: "Monday", name: "Squat" } }))!;

  it("counts the week, Monday to Sunday, in the same numbers as the rollups", () => {
    expect(d.weekStart).toBe("2026-12-07");
    expect(d.weekEnd).toBe("2026-12-13");
    expect(d.sessions).toBe(2);
    expect(d.sessionsPlanned).toBe(3);
    const roll = rollupFrom([...mon, ...sun].filter((s) => s.exerciseId !== "run"));
    expect(d.sets).toBe(roll.setCount);
    expect(d.sets).toBe(4);
    expect(d.tonnageKg).toBe(roll.tonnageKg);
    expect(d.tonnageKg).toBe(1730);
  });

  it("puts each day's tonnage on its own day, and the days sum to the total", () => {
    expect(d.dayTonnageKg).toEqual([1330, 0, 0, 0, 0, 0, 400]);
    expect(Math.round(d.dayTonnageKg.reduce((a, b) => a + b, 0) * 10) / 10).toBe(d.tonnageKg);
  });

  it("compares with the previous week as a signed percentage", () => {
    expect(d.changePct).toBeCloseTo(73, 5);
    expect(d.firstWeek).toBe(false);
  });

  it("takes the heaviest set per competition lift, never a failed set, and null for a lift not trained", () => {
    expect(d.topSets.squat).toEqual({ loadKg: 100, reps: 5 });
    expect(d.topSets.bench).toEqual({ loadKg: 80, reps: 5 });
    expect(d.topSets.deadlift).toBeNull();
  });

  it("ignores cardio, warm-ups and sets after the week", () => {
    expect(d.tonnageKg).toBeLessThan(2000);
    expect(d.dayTonnageKg[0]).toBe(1330);
  });

  it("carries only the fields the template takes, and renders in it", () => {
    expect(Object.keys(d).sort()).toEqual(
      ["athleteName", "changePct", "dayTonnageKg", "firstWeek", "next", "prs", "sessions", "sessionsPlanned", "sets", "tonnageKg", "topSets", "weekEnd", "weekStart"].sort(),
    );
    const mail = weeklySummaryTemplate.render(d, TEST_CTX);
    expect(mail.text).toContain("Sessions: 2 (of 3 planned)");
    expect(mail.text).toContain("Tonnage: 1,730");
    expect(mail.text).toContain("(+73% on last week)");
  });
});

describe("comparison and first week", () => {
  it("has no comparison when the week before had no tonnage, and is a first week with no earlier working set", () => {
    const sets = inSession("a", [set("sq", 100, 5, "2026-12-08T10:00:00Z")]);
    const d = weeklySummaryInput(base({ sessions: [session("a", "2026-12-08T09:30:00Z")], sets }))!;
    expect(d.changePct).toBeNull();
    expect(d.firstWeek).toBe(true);
    expect(d.prs).toEqual([]);
  });

  it("is not a first week when there is older history, though nothing last week means no comparison", () => {
    const sets = [...inSession("old", [set("sq", 100, 5, "2026-11-10T10:00:00Z")]), ...inSession("a", [set("sq", 100, 5, "2026-12-08T10:00:00Z")])];
    const d = weeklySummaryInput(base({ sessions: [session("a", "2026-12-08T09:30:00Z")], sets }))!;
    expect(d.firstWeek).toBe(false);
    expect(d.changePct).toBeNull();
  });

  it("gives a negative change for a lighter week", () => {
    const sets = [...inSession("p", [set("sq", 100, 10, "2026-12-01T10:00:00Z")]), ...inSession("a", [set("sq", 100, 5, "2026-12-08T10:00:00Z")])];
    const d = weeklySummaryInput(base({ sessions: [session("a", "2026-12-08T09:30:00Z")], sets }))!;
    expect(d.changePct).toBe(-50);
  });
});

describe("daylight saving", () => {
  it.each([
    ["spring: 22 to 28 Mar 2027 (clocks go forward on the 28th)", "2027-03-22", "2027-03-28", "2027-03-24T12:00:00Z"],
    ["autumn: 25 to 31 Oct 2027 (clocks go back on the 31st)", "2027-10-25", "2027-10-31", "2027-10-27T12:00:00Z"],
  ])("%s", (_name, mon, sun, mid) => {
    const isSpring = mon === "2027-03-22";
    const at = isSpring
      ? { monEarly: "2027-03-21T23:30:00Z", monLate: "2027-03-22T00:10:00Z", sunLate: "2027-03-28T22:30:00Z", nextMon: "2027-03-28T23:30:00Z", prevSun: "2027-03-21T22:30:00Z" }
      : { monEarly: "2027-10-24T23:30:00Z", monLate: "2027-10-25T00:10:00Z", sunLate: "2027-10-31T23:30:00Z", nextMon: "2027-11-01T00:30:00Z", prevSun: "2027-10-24T22:30:00Z" };
    // Spring, 21 Mar is GMT, so 23:30Z is still Sunday 21st: last week. Autumn, 25 Oct is BST, so 23:30Z on the 24th is 00:30 Monday: this week.
    const monEarlyIsThisWeek = !isSpring;
    const sets = [
      ...inSession("prev", [set("sq", 100, 10, at.prevSun)]), // 1000 kg, last week's Sunday evening
      ...inSession("a", [set("sq", 100, 1, at.monEarly), set("sq", 100, 2, at.monLate), set("sq", 100, 4, at.sunLate)]),
      ...inSession("b", [set("sq", 100, 8, at.nextMon)]), // next week's Monday, 00:30 local
    ];
    const d = weeklySummaryInput(base({ weekOf: new Date(mid), sessions: [session("a", at.monLate), session("prev", at.prevSun), session("b", at.nextMon)], sets }))!;
    expect(d.weekStart).toBe(mon);
    expect(d.weekEnd).toBe(sun);
    const mondayKg = 100 * ((monEarlyIsThisWeek ? 1 : 0) + 2);
    expect(d.dayTonnageKg[0]).toBe(mondayKg);
    expect(d.dayTonnageKg[6]).toBe(400);
    expect(d.dayTonnageKg.slice(1, 6)).toEqual([0, 0, 0, 0, 0]);
    expect(d.tonnageKg).toBe(mondayKg + 400);
    expect(Math.round(d.dayTonnageKg.reduce((a, b) => a + b, 0) * 10) / 10).toBe(d.tonnageKg);
    expect(d.sets).toBe(monEarlyIsThisWeek ? 3 : 2);
    expect(d.sessions).toBe(1);
  });

  it("names the weekday in London time", () => {
    expect(weekdayName(new Date("2027-03-28T22:30:00Z"))).toBe("Sunday");
    expect(weekdayName(new Date("2027-03-28T23:30:00Z"))).toBe("Monday");
    expect(weekdayName(new Date("2027-10-31T23:30:00Z"))).toBe("Sunday");
    expect(weekdayName(new Date("2026-12-09T12:00:00Z"))).toBe("Wednesday");
  });
});

describe("personal records of the week", () => {
  const history = inSession("old", [set("sq", 140, 5, "2026-11-02T10:00:00Z"), set("bp", 100, 5, "2026-11-02T10:30:00Z"), set("dl", 180, 5, "2026-11-04T10:00:00Z", { rpe: 5 }), set("dl", 150, 5, "2026-11-04T10:20:00Z")]);
  const run = (weekRows: WeeklySetRow[], sessions: WeeklySessionRow[], extra: Partial<WeeklyInput> = {}) =>
    weeklySummaryInput(base({ sessions, sets: [...history, ...weekRows], ...extra }))!;

  it("lists a new heaviest set once, as a weight record, even when it is also an estimate record", () => {
    const d = run(inSession("a", [set("sq", 145, 3, "2026-12-08T10:00:00Z", { rpe: 9 })]), [session("a", "2026-12-08T09:30:00Z")]);
    expect(d.prs).toEqual([{ lift: "Squat", loadKg: 145, reps: 3, kind: "weight", e1rmKg: null }]);
  });

  it("keeps only the standing weight record when a later session beats the earlier one", () => {
    const d = run(
      [...inSession("a", [set("sq", 145, 3, "2026-12-08T10:00:00Z", { rpe: 9 })]), ...inSession("b", [set("sq", 150, 1, "2026-12-11T10:00:00Z", { rpe: 9 })])],
      [session("a", "2026-12-08T09:30:00Z"), session("b", "2026-12-11T09:30:00Z")],
    );
    const weights = d.prs.filter((p) => p.kind === "weight");
    expect(weights).toEqual([{ lift: "Squat", loadKg: 150, reps: 1, kind: "weight", e1rmKg: null }]);
  });

  it("calls a rep record a rep record, and an estimate-only record an estimate record with its number", () => {
    const reps = run(inSession("a", [set("bp", 100, 7, "2026-12-08T10:00:00Z", { rpe: 7 })]), [session("a", "2026-12-08T09:30:00Z")]);
    expect(reps.prs.map((p) => p.kind)).toContain("reps");
    const est = run(inSession("a", [set("dl", 160, 5, "2026-12-08T10:00:00Z", { rpe: 9 })]), [session("a", "2026-12-08T09:30:00Z")]);
    const e = est.prs.find((p) => p.lift === "Deadlift")!;
    expect(e.kind).toBe("e1rm");
    expect(e.e1rmKg).toBeGreaterThan(185);
    expect(e).toMatchObject({ loadKg: 160, reps: 5 });
  });

  it("badges nothing for a failed set, a warm-up, a cardio set or a lift never logged before", () => {
    const d = run(
      inSession("a", [
        set("sq", 200, 1, "2026-12-08T10:00:00Z", { failed: true }),
        set("sq", 150, 5, "2026-12-08T09:50:00Z", { isWarmup: true }),
        set("run", 0, 0, "2026-12-08T10:30:00Z", { durationSeconds: 900, level: 8 }),
        set("row", 80, 8, "2026-12-08T10:40:00Z"),
      ]),
      [session("a", "2026-12-08T09:30:00Z")],
    );
    expect(d.prs).toEqual([]);
  });

  it("claims nothing when the history was not read in full", () => {
    const d = run(inSession("a", [set("sq", 160, 3, "2026-12-08T10:00:00Z")]), [session("a", "2026-12-08T09:30:00Z")], { historyComplete: false });
    expect(d.prs).toEqual([]);
  });

  it("lists competition lifts first in squat, bench, deadlift order, and at most five", () => {
    const week = inSession("a", [
      set("dl", 190, 3, "2026-12-08T10:00:00Z"),
      set("bp", 105, 5, "2026-12-08T10:10:00Z"),
      set("sq", 150, 5, "2026-12-08T10:20:00Z"),
      set("sq", 150, 6, "2026-12-08T10:30:00Z"),
      set("sq", 155, 1, "2026-12-08T10:40:00Z"),
      set("bp", 110, 1, "2026-12-08T10:50:00Z"),
      set("dl", 195, 1, "2026-12-08T11:00:00Z"),
    ]);
    const d = run(week, [session("a", "2026-12-08T09:30:00Z")]);
    expect(d.prs.length).toBeLessThanOrEqual(5);
    expect(d.prs[0].lift).toBe("Squat");
    const order = d.prs.map((p) => p.lift);
    expect(order).toEqual([...order].sort((a, b) => ["Squat", "Bench press", "Deadlift"].indexOf(a) - ["Squat", "Bench press", "Deadlift"].indexOf(b)));
  });
});

describe("helpers", () => {
  it("competitionLiftOf matches the three global competition lifts exactly", () => {
    expect(COMPETITION_LIFTS.map((n) => competitionLiftOf({ normalisedName: n, isGlobal: true }))).toEqual(["squat", "bench", "deadlift"]);
    expect(competitionLiftOf({ normalisedName: "squat", isGlobal: false })).toBeNull();
    expect(competitionLiftOf({ normalisedName: "pause squat", isGlobal: true })).toBeNull();
    expect(competitionLiftOf({ normalisedName: "romanian deadlift", isGlobal: true })).toBeNull();
  });
});
