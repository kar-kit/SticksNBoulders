import { describe, expect, it } from "vitest";
import { LATE_AFTER_MS, isLate, londonWallToInstant, parseMonday, weekForRun, weekRunOf, weeklyRowIsLate } from "./week";

const z = (text: string) => new Date(text);
const label = (monday: string) => parseMonday(monday)!;

describe("londonWallToInstant", () => {
  it.each([
    ["GMT, before the March change", [2027, 3, 21, 18], "2027-03-21T18:00:00.000Z"],
    ["BST, the evening of the March change itself", [2027, 3, 28, 18], "2027-03-28T17:00:00.000Z"],
    ["BST, the Sunday before the October change", [2027, 10, 24, 18], "2027-10-24T17:00:00.000Z"],
    ["GMT, the evening of the October change itself", [2027, 10, 31, 18], "2027-10-31T18:00:00.000Z"],
    ["midnight after the March change is 23:00 UTC the night before", [2027, 3, 29, 0], "2027-03-28T23:00:00.000Z"],
    ["midnight after the October change is plain UTC", [2027, 11, 1, 0], "2027-11-01T00:00:00.000Z"],
    ["midnight on the October change day is still BST", [2027, 10, 31, 0], "2027-10-30T23:00:00.000Z"],
  ] as const)("%s", (_name, [y, m, d, h], iso) => {
    expect(londonWallToInstant(y, m, d, h).toISOString()).toBe(iso);
  });
});

describe("weekRunOf across the clock changes", () => {
  it("the week of 2027-03-22 is 167 hours long and its Sunday 18:00 is 17:00 UTC", () => {
    const week = weekRunOf(label("2027-03-22"));
    expect(week).toMatchObject({ monday: "2027-03-22", sunday: "2027-03-28", nextMonday: "2027-03-29" });
    expect(week.start.toISOString()).toBe("2027-03-22T00:00:00.000Z");
    expect(week.end.toISOString()).toBe("2027-03-28T23:00:00.000Z");
    expect((week.end.getTime() - week.start.getTime()) / 3_600_000).toBe(167);
    expect(week.sundayEvening.toISOString()).toBe("2027-03-28T17:00:00.000Z");
  });

  it("the week of 2027-10-25 is 169 hours long and its Sunday 18:00 is 18:00 UTC", () => {
    const week = weekRunOf(label("2027-10-25"));
    expect(week.start.toISOString()).toBe("2027-10-24T23:00:00.000Z");
    expect(week.end.toISOString()).toBe("2027-11-01T00:00:00.000Z");
    expect((week.end.getTime() - week.start.getTime()) / 3_600_000).toBe(169);
    expect(week.sundayEvening.toISOString()).toBe("2027-10-31T18:00:00.000Z");
  });

  it("an ordinary winter week is 168 hours", () => {
    const week = weekRunOf(label("2026-12-07"));
    expect((week.end.getTime() - week.start.getTime()) / 3_600_000).toBe(168);
    expect(week.sundayEvening.toISOString()).toBe("2026-12-13T18:00:00.000Z");
  });
});

describe("weekForRun: which week a run at this instant is for", () => {
  it.each([
    ["ordinary Sunday 18:00", "2026-12-13T18:00:00Z", "2026-12-07"],
    ["a minute before 18:00 is still the week before", "2026-12-13T17:59:00Z", "2026-11-30"],
    ["Monday morning, catching up, is the week just ended", "2026-12-14T08:00:00Z", "2026-12-07"],
    ["the March change: 17:00 UTC is 18:00 BST", "2027-03-28T17:00:00Z", "2027-03-22"],
    ["the March change: 16:59 UTC is 17:59 BST, not yet", "2027-03-28T16:59:59Z", "2027-03-15"],
    ["the March change: 18:00 UTC would be 19:00 BST, still that week", "2027-03-28T18:00:00Z", "2027-03-22"],
    ["the October change: 18:00 UTC is 18:00 GMT", "2027-10-31T18:00:00Z", "2027-10-25"],
    ["the October change: 17:59 UTC is 17:59 GMT, not yet", "2027-10-31T17:59:00Z", "2027-10-18"],
    ["the October change: 17:00 UTC would be 18:00 BST, but BST has ended", "2027-10-31T17:00:00Z", "2027-10-18"],
    ["Monday just after the October change", "2027-11-01T00:30:00Z", "2027-10-25"],
  ])("%s", (_name, now, monday) => {
    expect(weekForRun(z(now)).monday).toBe(monday);
  });
});

describe("the late skip", () => {
  const march = weekRunOf(label("2027-03-22"));
  const october = weekRunOf(label("2027-10-25"));

  it("on time at 18:00, an hour late, and exactly 12 hours late", () => {
    expect(isLate(march, march.sundayEvening)).toBe(false);
    expect(isLate(march, new Date(march.sundayEvening.getTime() + 3_600_000))).toBe(false);
    expect(isLate(march, new Date(march.sundayEvening.getTime() + LATE_AFTER_MS))).toBe(false);
  });

  it("late the moment it passes 12 hours", () => {
    expect(isLate(march, new Date(march.sundayEvening.getTime() + LATE_AFTER_MS + 1))).toBe(true);
    expect(isLate(october, new Date(october.sundayEvening.getTime() + LATE_AFTER_MS + 1))).toBe(true);
  });

  it("measures 12 real hours, so across the March change 06:00 BST Monday is still on time and 08:00 is late", () => {
    expect(isLate(march, z("2027-03-29T04:00:00Z"))).toBe(false); // 05:00 BST
    expect(isLate(march, z("2027-03-29T05:00:00Z"))).toBe(false); // 06:00 BST, exactly 12h
    expect(isLate(march, z("2027-03-29T07:00:00Z"))).toBe(true); // 08:00 BST
  });

  it("and across the October change, where Sunday is 25 hours long", () => {
    expect(isLate(october, z("2027-11-01T06:00:00Z"))).toBe(false); // 06:00 GMT, exactly 12h
    expect(isLate(october, z("2027-11-01T06:00:01Z"))).toBe(true);
  });

  it("is available to the flusher from a row's subject id, and is false for a label that is not a Monday", () => {
    expect(weeklyRowIsLate("2026-12-07", z("2026-12-14T08:00:00Z"))).toBe(true);
    expect(weeklyRowIsLate("2026-12-07", z("2026-12-13T18:05:00Z"))).toBe(false);
    expect(weeklyRowIsLate("2026-12-08", z("2027-06-01T00:00:00Z"))).toBe(false);
    expect(weeklyRowIsLate("not a date", z("2027-06-01T00:00:00Z"))).toBe(false);
  });
});

describe("parseMonday", () => {
  it("accepts a Monday and nothing else", () => {
    expect(parseMonday("2027-03-22")?.toISOString()).toBe("2027-03-22T00:00:00.000Z");
    for (const bad of ["2027-03-23", "2027-02-30", "2027-3-22", "", "2027-03-22T00:00:00Z", "monday"]) expect(parseMonday(bad), bad).toBeNull();
  });
});
