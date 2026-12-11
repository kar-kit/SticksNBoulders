import { describe, expect, it, vi } from "vitest";
import { memoryOutbox } from "@/lib/email/producers/memory-outbox";
import { outboxRowId } from "@/lib/email/outbox-id";
import { weeklySummaryTemplate } from "@/lib/marketing/email/templates/weekly-summary";
import { PROMOTIONAL, TEST_CTX, visibleText } from "@/lib/marketing/email/kit/testing";
import { FIXTURE_EXERCISES, demoAthletes, fixtureSession, fixtureSet, fixtureSource, type FixtureAthlete } from "./fixture-source";
import { formatWeeklyResult, runWeekly } from "./generate";
import { buildWeeklySummary } from "./source";
import { weekRunOf, parseMonday } from "./week";

const SUNDAY_EVENING = new Date("2026-12-13T18:00:05Z");
const MONDAY = "2026-12-07";

const run = (athletes: FixtureAthlete[], over: Partial<Parameters<typeof runWeekly>[0]> = {}) => {
  const outbox = memoryOutbox();
  const source = fixtureSource(athletes);
  const log = vi.fn();
  return { outbox, source, log, go: () => runWeekly({ source, outbox, now: SUNDAY_EVENING, dryRun: false, log, ...over }) };
};

describe("who gets a row", () => {
  it("only athletes with a finished session that week, one row each, keyed by the London Monday", async () => {
    const { outbox, go } = run(demoAthletes());
    const result = await go();
    expect(result).toMatchObject({ week: MONDAY, late: false, candidates: 5, eligible: 2, created: 2, alreadyQueued: 0, noSession: 3, failed: 0 });
    expect([...outbox.rows.values()].map((r) => [r.kind, r.recipientId, r.subjectId, r.seq, r.status]).sort()).toEqual([
      ["weekly_summary", "fx_a", MONDAY, 1, "pending"],
      ["weekly_summary", "fx_b", MONDAY, 1, "pending"],
    ]);
    // Due straight away: the flusher sends it on its next pass.
    expect([...outbox.rows.values()].every((r) => r.dueAt.getTime() === SUNDAY_EVENING.getTime())).toBe(true);
  });

  it("skips an athlete who only started a session, one who trained the week before, and one who did nothing", async () => {
    const { outbox, go } = run(demoAthletes());
    await go();
    for (const id of ["fx_c", "fx_d", "fx_e"]) expect([...outbox.rows.values()].some((r) => r.recipientId === id)).toBe(false);
  });

  it("reads no sets for an athlete with no finished session that week", async () => {
    const { source, go } = run(demoAthletes().filter((a) => a.userId === "fx_c" || a.userId === "fx_e"));
    await go();
    expect(source.reads.sets).toBe(0);
  });

  it("stores ids and a date only: no name, no figure, no address", async () => {
    const { outbox, go } = run(demoAthletes());
    await go();
    const stored = JSON.stringify([...outbox.rows.values()]);
    expect(stored).not.toMatch(/Athlete [A-E]|@|tonnage|kg/i);
  });
});

describe("idempotency", () => {
  it("a rerun, a retry and a catch-up of the timer all hit the same ids and create nothing new", async () => {
    const { outbox, go } = run(demoAthletes());
    const first = await go();
    const second = await go();
    const third = await go();
    expect(first.created).toBe(2);
    expect([second.created, second.alreadyQueued]).toEqual([0, 2]);
    expect([third.created, third.alreadyQueued]).toEqual([0, 2]);
    expect(outbox.rows.size).toBe(2);
    expect(outbox.rows.has(outboxRowId({ kind: "weekly_summary", subjectId: MONDAY, recipientId: "fx_a", seq: 1 }))).toBe(true);
  });

  it("a rerun after the flusher has sent a row does not queue it again", async () => {
    const { outbox, go } = run(demoAthletes());
    await go();
    for (const row of outbox.rows.values()) row.status = "sent";
    expect((await go()).created).toBe(0);
    expect([...outbox.rows.values()].every((r) => r.status === "sent")).toBe(true);
  });

  it("an athlete who trains after the first run (a new session that week) is picked up by the next run, without duplicating the others", async () => {
    const athletes = demoAthletes();
    const { outbox, go } = run(athletes);
    const first = athletes.find((a) => a.userId === "fx_c")!;
    first.sessions = [fixtureSession("fx_c-s1", "2026-12-08T09:00:00Z", false)];
    await go();
    expect(outbox.rows.size).toBe(2);
    first.sessions = [fixtureSession("fx_c-s1", "2026-12-08T09:00:00Z", true)];
    const again = await go();
    expect([again.created, again.alreadyQueued]).toEqual([1, 2]);
  });
});

describe("dry run", () => {
  it("counts what it would queue and writes nothing", async () => {
    const { outbox, go } = run(demoAthletes(), { dryRun: true });
    const result = await go();
    expect(result).toMatchObject({ dryRun: true, eligible: 2, created: 0, alreadyQueued: 0 });
    expect(outbox.rows.size).toBe(0);
  });

  it("prints counts and the week label only", async () => {
    const { go } = run(demoAthletes(), { dryRun: true });
    const text = formatWeeklyResult(await go());
    expect(text).toContain("week of 2026-12-07");
    expect(text).toContain("would queue 2");
    expect(text).not.toMatch(/Athlete|fx_|@/);
  });
});

describe("the late skip", () => {
  it("queues nothing, and reads nothing, more than 12 hours after Sunday 18:00", async () => {
    const { outbox, source, go } = run(demoAthletes(), { now: new Date("2026-12-14T06:00:01Z") });
    const result = await go();
    expect(result).toMatchObject({ late: true, week: MONDAY, candidates: 0, created: 0 });
    expect(outbox.rows.size).toBe(0);
    expect(source.reads).toEqual({ sets: 0, sessions: 0 });
    expect(formatWeeklyResult(result)).toContain("late");
  });

  it("exactly 12 hours after is still on time", async () => {
    const { go } = run(demoAthletes(), { now: new Date("2026-12-14T06:00:00Z") });
    expect((await go()).created).toBe(2);
  });

  it("a Monday-morning catch-up of last week is late, and runs for last week's Monday, not this one", async () => {
    const { go } = run(demoAthletes(), { now: new Date("2026-12-14T09:00:00Z") });
    expect(await go()).toMatchObject({ late: true, week: MONDAY });
  });

  it("a week named by hand is never late: it is the operator's call", async () => {
    const { go } = run(demoAthletes(), { now: new Date("2027-06-01T09:00:00Z"), week: MONDAY });
    expect(await go()).toMatchObject({ late: false, created: 2 });
  });

  it("refuses a named day that is not a Monday", async () => {
    const { go } = run(demoAthletes(), { week: "2026-12-08" });
    await expect(go()).rejects.toThrow(/Monday/);
  });
});

describe("one athlete failing never stops the others, and the log names an id, not a person", () => {
  it("counts it and carries on", async () => {
    const { outbox, log, go } = run(demoAthletes());
    const create = outbox.create.bind(outbox);
    outbox.create = async (row) => {
      if (row.recipientId === "fx_a") throw new Error("boom");
      return create(row);
    };
    const result = await go();
    expect(result).toMatchObject({ created: 1, failed: 1 });
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).toContain("fx_a");
    expect(String(log.mock.calls[0][0])).not.toMatch(/Athlete A|@/);
  });

  it("a failing read counts as that athlete's failure too", async () => {
    const { source, go } = run(demoAthletes());
    const sets = source.sets.bind(source);
    source.sets = async (id, until) => {
      if (id === "fx_b") throw new Error("read failed");
      return sets(id, until);
    };
    expect(await go()).toMatchObject({ created: 1, failed: 1 });
  });
});

describe("week boundaries across the clock changes", () => {
  const athlete = (id: string, startedAt: string): FixtureAthlete => ({
    userId: id,
    displayName: id,
    sessions: [fixtureSession(`${id}-s`, startedAt)],
    sets: [fixtureSet(`${id}-s`, "sq", 100, 5, startedAt)],
  });
  const who = async (week: string, athletes: FixtureAthlete[]) => {
    const outbox = memoryOutbox();
    await runWeekly({ source: fixtureSource(athletes), outbox, now: new Date("2027-06-01T00:00:00Z"), dryRun: false, week, log: vi.fn() });
    return [...outbox.rows.values()].map((r) => r.recipientId).sort();
  };

  it("March 2027: Sunday 28th 18:30 BST is in week 03-22; Monday 29th 00:30 BST (23:30 UTC on the Sunday) is in week 03-29, not 03-22", async () => {
    const athletes = [
      athlete("sunday-evening", "2027-03-28T17:30:00Z"),
      athlete("monday-just-after-midnight", "2027-03-28T23:30:00Z"),
      athlete("monday-before-change", "2027-03-22T00:30:00Z"),
      athlete("sunday-before", "2027-03-21T23:30:00Z"),
    ];
    expect(await who("2027-03-22", athletes)).toEqual(["monday-before-change", "sunday-evening"]);
    expect(await who("2027-03-29", athletes)).toEqual(["monday-just-after-midnight"]);
    expect(await who("2027-03-15", athletes)).toEqual(["sunday-before"]);
  });

  it("October 2027: Monday 25th 00:30 BST (23:30 UTC the night before) opens week 10-25; Sunday 31st 23:30 GMT closes it; Monday 1 Nov 00:10 GMT opens the next", async () => {
    const athletes = [
      athlete("opens", "2027-10-24T23:30:00Z"),
      athlete("closes", "2027-10-31T23:30:00Z"),
      athlete("next", "2027-11-01T00:10:00Z"),
      athlete("before", "2027-10-24T22:30:00Z"),
    ];
    expect(await who("2027-10-25", athletes)).toEqual(["closes", "opens"]);
    expect(await who("2027-11-01", athletes)).toEqual(["next"]);
    expect(await who("2027-10-18", athletes)).toEqual(["before"]);
  });

  it("a real Sunday-18:00 timer run on each change day picks the week that is ending", async () => {
    const athletes = [athlete("a", "2027-03-27T10:00:00Z"), athlete("b", "2027-10-30T10:00:00Z")];
    for (const [now, monday, expected] of [
      ["2027-03-28T17:00:03Z", "2027-03-22", ["a"]],
      ["2027-10-31T18:00:03Z", "2027-10-25", ["b"]],
    ] as const) {
      const outbox = memoryOutbox();
      const result = await runWeekly({ source: fixtureSource(athletes), outbox, now: new Date(now), dryRun: false, log: vi.fn() });
      expect(result.week).toBe(monday);
      expect(result.late).toBe(false);
      expect([...outbox.rows.values()].map((r) => r.recipientId)).toEqual(expected);
    }
  });
});

describe("the figures come from the real data, and nothing is invented", () => {
  const week = weekRunOf(parseMonday(MONDAY)!);
  const sessions = [fixtureSession("s1", "2026-12-07T09:00:00Z"), fixtureSession("s2", "2026-12-10T09:00:00Z")];
  const sets = [
    fixtureSet("s1", "sq", 100, 5, "2026-12-07T09:20:00Z"),
    fixtureSet("s1", "sq", 100, 5, "2026-12-07T09:30:00Z"),
    fixtureSet("s2", "bp", 80, 5, "2026-12-10T09:20:00Z"),
  ];
  const athlete = (planned?: Record<string, number>): FixtureAthlete => ({ userId: "u", displayName: "Sam Example", sessions, sets, planned });
  const build = (a: FixtureAthlete, setCap?: number) => buildWeeklySummary(fixtureSource([a], { setCap }), a, week);

  it("counts the week's sessions, sets and tonnage from the rows", async () => {
    const data = (await build(athlete()))!;
    expect(data).toMatchObject({ weekStart: MONDAY, weekEnd: "2026-12-13", sessions: 2, sets: 3, tonnageKg: 1400, firstWeek: true, changePct: null });
    expect(data.dayTonnageKg).toEqual([1000, 0, 0, 400, 0, 0, 0]);
    expect(data.topSets).toMatchObject({ squat: { loadKg: 100, reps: 5 }, bench: { loadKg: 80, reps: 5 }, deadlift: null });
  });

  it("'of N planned' is the program's count when it has one, and only then", async () => {
    expect((await build(athlete({ [MONDAY]: 3 })))!.sessionsPlanned).toBe(3);
    expect((await build(athlete({ [MONDAY]: 2 })))!.sessionsPlanned).toBe(2);
    expect((await build(athlete()))!.sessionsPlanned).toBeNull();
    expect((await build(athlete({ "2026-11-30": 4 })))!.sessionsPlanned).toBeNull();
  });

  it("drops the figure rather than print 'two of one planned', or a plan of zero", async () => {
    expect((await build(athlete({ [MONDAY]: 1 })))!.sessionsPlanned).toBeNull();
    expect((await build(athlete({ [MONDAY]: 0 })))!.sessionsPlanned).toBeNull();
  });

  it("claims no personal record when the history read stopped at its cap", async () => {
    const withHistory: FixtureAthlete = {
      ...athlete(),
      sessions: [fixtureSession("s0", "2026-11-20T09:00:00Z"), ...sessions],
      sets: [
        fixtureSet("s0", "sq", 90, 5, "2026-11-20T09:20:00Z"),
        fixtureSet("s0", "sq", 90, 5, "2026-11-20T09:30:00Z"),
        fixtureSet("s0", "bp", 70, 5, "2026-11-20T09:40:00Z"),
        ...sets,
      ],
    };
    const full = (await build(withHistory))!;
    const capped = (await build(withHistory, 4))!;
    expect(full.prs.length).toBeGreaterThan(0);
    expect(capped.prs).toEqual([]);
  });

  it("has no next-up session: nothing defines one yet, so none is shown", async () => {
    expect((await build(athlete()))!.next).toBeNull();
  });

  it("renders as a service message: no promotional word, no link but the app, and the real numbers", async () => {
    const data = (await build(athlete({ [MONDAY]: 3 })))!;
    const mail = weeklySummaryTemplate.render(data, TEST_CTX);
    expect(visibleText(mail.html)).not.toMatch(PROMOTIONAL);
    expect(mail.text).not.toMatch(PROMOTIONAL);
    expect(mail.text).toContain("Sessions: 2 (of 3 planned)");
    expect(mail.text).toContain("Tonnage: 1,400");
  });

  it("knows its exercises", () => {
    expect(FIXTURE_EXERCISES.get("sq")?.lift).toBe("squat");
  });
});
