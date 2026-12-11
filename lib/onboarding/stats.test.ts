import { describe, expect, it } from "vitest";
import type { Exercise } from "@/lib/exercises/match";
import type { ReferenceMaxEntry } from "@/lib/strength/reference-max";
import {
  askableLifts,
  existingLines,
  hasGaps,
  isEmptyPlan,
  liftSlots,
  readLiftWeight,
  readStats,
  showStatsCard,
  STATS_COPY,
  statsGaps,
  type StatsDraft,
} from "./stats";

const LIBRARY: Exercise[] = [
  { id: "sq", name: "Squat", normalisedName: "squat", isGlobal: true },
  { id: "bn", name: "Bench Press", normalisedName: "bench press", isGlobal: true },
  { id: "dl", name: "Deadlift", normalisedName: "deadlift", isGlobal: true },
  { id: "psq", name: "Pause Squat", normalisedName: "pause squat", isGlobal: true },
  { id: "mine", name: "Squat", normalisedName: "squat", isGlobal: false, ownerId: "joey" },
];

const NOW = new Date("2026-12-11T12:00:00.000Z");

const row = (over: Partial<ReferenceMaxEntry> & { id: string }): ReferenceMaxEntry => ({
  exerciseId: "sq",
  kind: "tested",
  valueKg: 200,
  effectiveFrom: "2026-10-01T00:00:00.000Z",
  recordedBy: "coach",
  ...over,
});

describe("which lifts to ask about", () => {
  it("has a slot for each competition lift the library holds, in competition order", () => {
    expect(liftSlots([], LIBRARY, NOW).map((s) => [s.lift, s.label, s.exerciseId])).toEqual([
      ["squat", "Squat", "sq"],
      ["bench press", "Bench", "bn"],
      ["deadlift", "Deadlift", "dl"],
    ]);
  });

  it("never takes a variation or an athlete's own hand-typed exercise for the lift", () => {
    const slots = liftSlots([], [LIBRARY[3], LIBRARY[4]], NOW);
    expect(slots).toEqual([]);
  });

  it("has no slot for a lift the library lacks, so an unseeded instance asks about nothing it cannot store", () => {
    expect(liftSlots([], LIBRARY.slice(0, 2), NOW).map((s) => s.lift)).toEqual(["squat", "bench press"]);
  });

  it("asks about every lift when there are no rows", () => {
    expect(askableLifts(liftSlots([], LIBRARY, NOW)).map((s) => s.lift)).toEqual(["squat", "bench press", "deadlift"]);
  });

  describe("a lift that already has a row from anyone is not asked about", () => {
    const cases: Array<[string, Partial<ReferenceMaxEntry>]> = [
      ["a coach's tested max", { kind: "tested" }],
      ["a coach's training max", { kind: "training" }],
      ["the athlete's own earlier reported max", { source: "self_reported", recordedBy: "joey" }],
      ["a max dated ahead, which is not in effect yet", { effectiveFrom: "2027-02-01T00:00:00.000Z" }],
    ];
    for (const [name, over] of cases) {
      it(`${name}`, () => {
        const slots = liftSlots([row({ id: "r1", ...over })], LIBRARY, NOW);
        expect(slots.find((s) => s.lift === "squat")?.hasRow).toBe(true);
        expect(askableLifts(slots).map((s) => s.lift)).toEqual(["bench press", "deadlift"]);
      });
    }

    it("and another lift's row, or another exercise's, does not skip this one", () => {
      const slots = liftSlots([row({ id: "r1", exerciseId: "psq" }), row({ id: "r2", exerciseId: "bn" })], LIBRARY, NOW);
      expect(askableLifts(slots).map((s) => s.lift)).toEqual(["squat", "deadlift"]);
    });
  });
});

describe("what a lift that already has a row shows", () => {
  const lines = (entries: ReferenceMaxEntry[]) => existingLines(liftSlots(entries, LIBRARY, NOW)[0]);

  it("puts the proven figure first, the coach's training max next, the athlete's own word last", () => {
    expect(
      lines([
        row({ id: "a", source: "self_reported", valueKg: 220, recordedBy: "joey" }),
        row({ id: "b", kind: "training", valueKg: 190 }),
        row({ id: "c", kind: "tested", valueKg: 230 }),
      ]),
    ).toEqual([
      { kind: "tested", valueKg: 230 },
      { kind: "training", valueKg: 190 },
      { kind: "reported", valueKg: 220 },
    ]);
  });

  it("shows a reported number as reported, never as tested", () => {
    expect(lines([row({ id: "a", source: "self_reported", valueKg: 220 })])).toEqual([{ kind: "reported", valueKg: 220 }]);
  });

  it("says a row exists when none is in effect yet, rather than showing nothing", () => {
    expect(lines([row({ id: "a", effectiveFrom: "2027-02-01T00:00:00.000Z" })])).toEqual([{ kind: "set" }]);
  });
});

describe("what is still missing, and whether the card shows", () => {
  const slots = liftSlots([], LIBRARY, NOW);
  const none = { slots, sex: null, hasBodyweight: false, bodyweightAsked: true };

  it("is everything for an athlete who has given nothing", () => {
    expect(statsGaps(none)).toEqual({ lifts: ["squat", "bench press", "deadlift"], sex: true, bodyweight: true });
  });

  it("is nothing for an athlete who has all three maxes, a sex and a bodyweight", () => {
    const full = liftSlots(
      [row({ id: "1", exerciseId: "sq" }), row({ id: "2", exerciseId: "bn" }), row({ id: "3", exerciseId: "dl", source: "self_reported" })],
      LIBRARY,
      NOW,
    );
    const gaps = statsGaps({ slots: full, sex: "female", hasBodyweight: true, bodyweightAsked: true });
    expect(hasGaps(gaps)).toBe(false);
    expect(showStatsCard({ isCoach: false, promptDone: false, gaps })).toBe(false);
  });

  it("does not count bodyweight as missing when it cannot be asked, so an athlete who withheld the consent can complete", () => {
    const gaps = statsGaps({ ...none, bodyweightAsked: false });
    expect(gaps.bodyweight).toBe(false);
  });

  it("shows for an athlete with something missing", () => {
    expect(showStatsCard({ isCoach: false, promptDone: false, gaps: statsGaps(none) })).toBe(true);
    // Only sex missing is enough.
    const onlySex = statsGaps({ slots: liftSlots([row({ id: "1" }), row({ id: "2", exerciseId: "bn" }), row({ id: "3", exerciseId: "dl" })], LIBRARY, NOW), sex: null, hasBodyweight: true, bodyweightAsked: true });
    expect(showStatsCard({ isCoach: false, promptDone: false, gaps: onlySex })).toBe(true);
  });

  it("never shows to a coach", () => {
    expect(showStatsCard({ isCoach: true, promptDone: false, gaps: statsGaps(none) })).toBe(false);
  });

  it("never shows again once dismissed, finished or skipped", () => {
    expect(showStatsCard({ isCoach: false, promptDone: true, gaps: statsGaps(none) })).toBe(false);
  });
});

describe("reading a typed lift", () => {
  it("skips a blank field", () => {
    expect(readLiftWeight("", "kg")).toEqual({ ok: true, valueKg: null });
    expect(readLiftWeight("   ", "lb")).toEqual({ ok: true, valueKg: null });
  });

  it("takes kilograms as typed, with a comma for a decimal point and a trailing unit", () => {
    expect(readLiftWeight("182.5", "kg")).toEqual({ ok: true, valueKg: 182.5 });
    expect(readLiftWeight("182,5", "kg")).toEqual({ ok: true, valueKg: 182.5 });
    expect(readLiftWeight(" 182.5 kg", "kg")).toEqual({ ok: true, valueKg: 182.5 });
  });

  it("converts pounds to kilograms, to the gram, with the helper the rest of the app uses", () => {
    // 225 lb is 102.058 kg; 405 lb is 183.705 kg.
    expect(readLiftWeight("225", "lb")).toEqual({ ok: true, valueKg: 102.058 });
    expect(readLiftWeight("405 lb", "lb")).toEqual({ ok: true, valueKg: 183.705 });
  });

  it("does not take a pound figure typed against the kilogram toggle", () => {
    expect(readLiftWeight("225 lb", "kg")).toEqual({ ok: false, message: "That isn’t a number." });
  });

  it("refuses what is not a number, and zero", () => {
    for (const bad of ["abc", "1e3", "-5", "12.3.4", "1 800"]) {
      expect(readLiftWeight(bad, "kg")).toMatchObject({ ok: false });
    }
    expect(readLiftWeight("0", "kg")).toEqual({ ok: false, message: "A max has to be more than zero." });
  });

  it("refuses over 600 kg, and says so in the unit being used", () => {
    expect(readLiftWeight("600", "kg")).toEqual({ ok: true, valueKg: 600 });
    expect(readLiftWeight("600.01", "kg")).toMatchObject({ ok: false, message: expect.stringContaining("600 kg") });
    expect(readLiftWeight("1800", "kg")).toMatchObject({ ok: false });
    // 1323 lb is 600.1 kg.
    expect(readLiftWeight("1323", "lb")).toMatchObject({ ok: false, message: expect.stringContaining("1322.8 lb") });
    expect(readLiftWeight("1322", "lb")).toMatchObject({ ok: true });
  });
});

describe("reading the whole form", () => {
  const ALL = { lifts: ["squat", "bench press", "deadlift"] as const, sex: true, bodyweight: true };
  const draft = (over: Partial<StatsDraft> = {}): StatsDraft => ({ unit: "kg", lifts: {}, sex: null, bodyweight: "", ...over });

  it("is an empty plan when nothing is typed or chosen, which is the same as skipping", () => {
    const read = readStats(draft(), ALL);
    expect(read.ok).toBe(true);
    if (read.ok) expect(isEmptyPlan(read.plan)).toBe(true);
  });

  it("takes a partial form: one lift and nothing else", () => {
    const read = readStats(draft({ lifts: { squat: "220" } }), ALL);
    expect(read).toEqual({ ok: true, plan: { maxes: [{ lift: "squat", valueKg: 220 }], sex: null, bodyweight: null } });
  });

  it("takes everything, in competition order", () => {
    const read = readStats(
      draft({ lifts: { deadlift: "300", squat: "220", "bench press": "150" }, sex: "female", bodyweight: "72.4" }),
      ALL,
    );
    expect(read.ok && read.plan.maxes.map((m) => m.lift)).toEqual(["squat", "bench press", "deadlift"]);
    expect(read.ok && read.plan.sex).toBe("female");
    expect(read.ok && read.plan.bodyweight).toEqual({ value: 72.4, unit: "kg", weightKg: 72.4 });
  });

  it("converts pounds for the lifts and keeps the typed bodyweight and unit for the Bodyweight path", () => {
    const read = readStats(draft({ unit: "lb", lifts: { squat: "225" }, bodyweight: "180" }), ALL);
    if (!read.ok) throw new Error("expected ok");
    expect(read.plan.maxes).toEqual([{ lift: "squat", valueKg: 102.058 }]);
    expect(read.plan.bodyweight).toEqual({ value: 180, unit: "lb", weightKg: 81.647 });
  });

  it("refuses an over-600 lift by field and writes no plan, whatever else was typed", () => {
    const read = readStats(draft({ lifts: { squat: "700", "bench press": "150" }, sex: "male" }), ALL);
    expect(read).toMatchObject({ ok: false, errors: { squat: expect.stringContaining("600 kg") } });
    expect(read.ok === false && Object.keys(read.errors)).toEqual(["squat"]);
  });

  it("holds bodyweight to the weigh-in range, 20 to 400 kg", () => {
    expect(readStats(draft({ bodyweight: "19" }), ALL)).toMatchObject({ ok: false, errors: { bodyweight: expect.any(String) } });
    expect(readStats(draft({ bodyweight: "401" }), ALL)).toMatchObject({ ok: false });
    expect(readStats(draft({ bodyweight: "20" }), ALL).ok).toBe(true);
    expect(readStats(draft({ bodyweight: "400" }), ALL).ok).toBe(true);
    expect(readStats(draft({ bodyweight: "heavy" }), ALL)).toMatchObject({ ok: false });
    // In pounds the same range applies to the kilos it converts to.
    expect(readStats(draft({ unit: "lb", bodyweight: "40" }), ALL)).toMatchObject({ ok: false });
  });

  it("ignores a field that is not on screen, whatever the draft holds", () => {
    const read = readStats(
      draft({ lifts: { squat: "999999", deadlift: "300" }, sex: "male", bodyweight: "banana" }),
      { lifts: ["deadlift"], sex: false, bodyweight: false },
    );
    expect(read).toEqual({ ok: true, plan: { maxes: [{ lift: "deadlift", valueKg: 300 }], sex: null, bodyweight: null } });
  });
});

describe("the words", () => {
  const text = JSON.stringify(STATS_COPY);

  it("carry Joey's wording for the unproven number and the card", () => {
    expect(STATS_COPY.reportedNote).toBe("Reported by you, not yet proven in the app");
    expect(STATS_COPY.badge).toBe("self-reported");
    expect(STATS_COPY.card.title).toBe("Add your best lifts, sex and bodyweight");
    expect(STATS_COPY.card.dismiss).toBe("Not now");
    expect(STATS_COPY.bodyweightOff).toBe(
      "Bodyweight stays off because you have not agreed to share health data. You can change this in Me.",
    );
  });

  it("explain why sex is asked in one line", () => {
    expect(STATS_COPY.sexReason).toBe("Used to work out your DOTS score. Your coach can see it.");
  });

  it("have no em dash, and no word the repo's voice rules forbid", () => {
    expect(text).not.toMatch(/[—–]/);
    expect(text).not.toMatch(/\bsick\b/i);
  });
});
