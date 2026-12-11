import { OUTBOX_KINDS } from "./outbox";
import { PRIORITY_KINDS, SENDS_PER_SECOND, WEEKLY_KINDS, WEEKLY_RESERVE_FRACTION, createLedger, createPacer, nextUtcMidnight, parseDailyBudget, utcDayStart, weeklyCeiling } from "./budget";

describe("EMAIL_DAILY_BUDGET", () => {
  it("is a whole number of 1 or more, digits only, trimmed", () => {
    expect(parseDailyBudget("100")).toBe(100);
    expect(parseDailyBudget(" 100 ")).toBe(100);
    expect(parseDailyBudget("1")).toBe(1);
    expect(parseDailyBudget("007")).toBe(7);
    expect(parseDailyBudget("1000000")).toBe(1_000_000);
  });

  it.each([[undefined], [null], [""], ["  "], ["0"], ["-1"], ["1.5"], ["1e3"], ["100/day"], ["unlimited"], ["*"], ["0x10"], ["1000001"], ["12345678"], ["١٢٣"]])("rejects %j", (raw) => {
    expect(parseDailyBudget(raw as string | undefined | null)).toBeNull();
  });
});

describe("the UTC day", () => {
  it("starts at 00:00:00.000 UTC and the next one is exactly 24 hours later, whatever the machine's zone", () => {
    expect(utcDayStart(new Date("2026-12-12T23:59:59.999Z")).toISOString()).toBe("2026-12-12T00:00:00.000Z");
    expect(utcDayStart(new Date("2026-12-13T00:00:00.000Z")).toISOString()).toBe("2026-12-13T00:00:00.000Z");
    expect(utcDayStart(new Date("2026-12-13T00:00:00.001Z")).toISOString()).toBe("2026-12-13T00:00:00.000Z");
    expect(nextUtcMidnight(new Date("2026-12-12T23:59:59.999Z")).toISOString()).toBe("2026-12-13T00:00:00.000Z");
    // Strictly after: at midnight exactly, the next reset is a day on.
    expect(nextUtcMidnight(new Date("2026-12-13T00:00:00.000Z")).toISOString()).toBe("2026-12-14T00:00:00.000Z");
  });

  it("does not move for a clock change in London (UTC has none) and crosses month and year ends", () => {
    expect(nextUtcMidnight(new Date("2027-03-28T00:30:00.000Z")).toISOString()).toBe("2027-03-29T00:00:00.000Z");
    expect(nextUtcMidnight(new Date("2027-10-31T12:00:00.000Z")).toISOString()).toBe("2027-11-01T00:00:00.000Z");
    expect(nextUtcMidnight(new Date("2026-12-31T23:00:00.000Z")).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("priority: who may spend what", () => {
  it("splits the kinds: every kind but the weekly summary is priority, and the two lists cover every kind exactly once", () => {
    expect(WEEKLY_KINDS).toEqual(["weekly_summary"]);
    expect([...PRIORITY_KINDS, ...WEEKLY_KINDS].sort()).toEqual([...OUTBOX_KINDS].sort());
    expect(PRIORITY_KINDS).not.toContain("weekly_summary");
  });

  it("holds a share of the day back from the weekly summary, never less than one send", () => {
    expect(WEEKLY_RESERVE_FRACTION).toBe(0.2);
    const table: Array<[number, number]> = [
      [1, 0],
      [2, 1],
      [5, 4],
      [10, 8],
      [100, 80],
      [101, 80],
      [1000, 800],
    ];
    for (const [daily, ceiling] of table) expect(weeklyCeiling(daily), String(daily)).toBe(ceiling);
  });

  it("lets every other kind spend the whole budget and the weekly summary only its ceiling", () => {
    const ledger = createLedger(10, 0);
    for (let i = 0; i < 8; i += 1) {
      expect(ledger.canSpend("weekly_summary")).toBe(true);
      ledger.spend();
    }
    expect(ledger.canSpend("weekly_summary")).toBe(false);
    expect(ledger.canSpend("welcome")).toBe(true);
    ledger.spend();
    ledger.spend();
    expect(ledger.used).toBe(10);
    for (const kind of OUTBOX_KINDS) expect(ledger.canSpend(kind), kind).toBe(false);
  });

  it("starts from what is already spent today, and closes for everything on exhaust()", () => {
    const ledger = createLedger(10, 9);
    expect(ledger.canSpend("welcome")).toBe(true);
    expect(ledger.canSpend("weekly_summary")).toBe(false);
    const fresh = createLedger(10, 0);
    fresh.exhaust();
    for (const kind of OUTBOX_KINDS) expect(fresh.canSpend(kind), kind).toBe(false);
    expect(createLedger(10, 25).canSpend("welcome")).toBe(false);
  });
});

describe("the pacer", () => {
  function clock() {
    let t = 1_000_000;
    const sleeps: number[] = [];
    return { now: () => t, sleep: async (ms: number) => void (sleeps.push(ms), (t += ms)), advance: (ms: number) => void (t += ms), sleeps, at: () => t };
  }

  it("sends at 5 a second: the first goes at once and each later one waits until 200 ms after the one before", async () => {
    expect(SENDS_PER_SECOND).toBe(5);
    const c = clock();
    const pace = createPacer({ perSecond: SENDS_PER_SECOND, now: c.now, sleep: c.sleep });
    const start = c.at();
    const stamps: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      await pace();
      stamps.push(c.at() - start);
    }
    expect(stamps).toEqual([0, 200, 400, 600, 800, 1000]);
  });

  it("counts the time a send itself took, so a slow request is not waited for twice", async () => {
    const c = clock();
    const pace = createPacer({ perSecond: 5, now: c.now, sleep: c.sleep });
    await pace();
    c.advance(150); // the request took 150 ms
    await pace();
    expect(c.sleeps).toEqual([50]);
  });

  it("does not sleep after a long gap, and never more than five in any second", async () => {
    const c = clock();
    const pace = createPacer({ perSecond: 5, now: c.now, sleep: c.sleep });
    await pace();
    c.advance(10_000);
    await pace();
    expect(c.sleeps).toEqual([]);
    const stamps: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      await pace();
      stamps.push(c.at());
    }
    for (let i = 5; i < stamps.length; i += 1) expect(stamps[i] - stamps[i - 5]).toBeGreaterThanOrEqual(1000);
  });
});
