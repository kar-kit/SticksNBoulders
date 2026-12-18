import { describe, expect, it } from "vitest";
import {
  STORED_KINDS,
  buildMaxRows,
  currentMax,
  currentReportedMax,
  isSelfReported,
  MAX_PLAUSIBLE_MAX_KG,
  formatMaxKg,
  kindLabel,
  maxDateLabel,
  preferredMax,
  pricingMax,
  PRICING_ORDER,
  resolveMaxes,
  type ReferenceMaxEntry,
} from "./reference-max";

const SQUAT = "ex-squat";

function entry(over: Partial<ReferenceMaxEntry> & { id: string }): ReferenceMaxEntry {
  return {
    exerciseId: SQUAT,
    kind: "training",
    valueKg: 180,
    effectiveFrom: "2026-08-12T00:00:00.000Z",
    recordedBy: "coach-1",
    ...over,
  };
}

const at = (iso: string) => new Date(iso);

describe("STORED_KINDS", () => {
  /**
   * The guard on the decision, not a restatement of the literal. "Estimated"
   * is the best e1RM in stats_rollups; if it ever becomes writable here there
   * are two implementations of one aggregate and the rollup rebuild script
   * stops being the repair path. Adding a third kind must break this test.
   */
  it("holds exactly the two kinds a human enters", () => {
    expect([...STORED_KINDS]).toEqual(["tested", "training"]);
  });
});

describe("currentMax", () => {
  it("returns nothing when the athlete has never had one set", () => {
    expect(currentMax([], "training", at("2026-09-15T10:00:00.000Z"))).toBeNull();
  });

  it("picks the newest entry that has come into effect", () => {
    const entries = [
      entry({ id: "a", valueKg: 170, effectiveFrom: "2026-07-01T00:00:00.000Z" }),
      entry({ id: "b", valueKg: 180, effectiveFrom: "2026-08-12T00:00:00.000Z" }),
    ];
    expect(currentMax(entries, "training", at("2026-09-15T10:00:00.000Z"))).toMatchObject({
      valueKg: 180,
      entryId: "b",
    });
  });

  it("ignores input order", () => {
    const entries = [
      entry({ id: "b", valueKg: 180, effectiveFrom: "2026-08-12T00:00:00.000Z" }),
      entry({ id: "a", valueKg: 170, effectiveFrom: "2026-07-01T00:00:00.000Z" }),
    ];
    expect(currentMax(entries, "training", at("2026-09-15T10:00:00.000Z"))?.valueKg).toBe(180);
  });

  /**
   * The case the effective date exists for. A coach setting next block's
   * training max on Friday must not change Friday's percentages.
   */
  it("does not let a future-dated entry take effect early", () => {
    const entries = [
      entry({ id: "now", valueKg: 180, effectiveFrom: "2026-08-12T00:00:00.000Z" }),
      entry({ id: "next", valueKg: 190, effectiveFrom: "2026-10-01T00:00:00.000Z" }),
    ];
    expect(currentMax(entries, "training", at("2026-09-15T10:00:00.000Z"))?.valueKg).toBe(180);
    expect(currentMax(entries, "training", at("2026-10-02T10:00:00.000Z"))?.valueKg).toBe(190);
  });

  it("takes effect exactly on its own date, not the day after", () => {
    const entries = [entry({ id: "a", valueKg: 190, effectiveFrom: "2026-10-01T00:00:00.000Z" })];
    expect(currentMax(entries, "training", at("2026-10-01T00:00:00.000Z"))?.valueKg).toBe(190);
  });

  /**
   * A typo correction re-enters the same date, and the correction must win.
   *
   * Ids shaped like Appwrite's ID.unique(): hex seconds, hex milliseconds, then
   * random padding -- so the later-created row has the larger id. Both list
   * orders, because the store reads newest-first: a tie broken on list
   * position let the 1800kg typo outrank the fix that came after it, and every
   * percentage, DOTS and the coach panel priced off it.
   */
  it("breaks a same-date tie on the later-created entry, whatever order the list is in", () => {
    const typo = entry({ id: "68c3a1f00012a3b4c5d", valueKg: 1800, effectiveFrom: "2026-08-12T00:00:00.000Z" });
    const fixed = entry({ id: "68c3a1f3001f0a9b8c7", valueKg: 180, effectiveFrom: "2026-08-12T00:00:00.000Z" });
    const asOf = at("2026-09-15T10:00:00.000Z");
    expect(currentMax([typo, fixed], "training", asOf)?.valueKg).toBe(180);
    expect(currentMax([fixed, typo], "training", asOf)?.valueKg).toBe(180);
  });

  it("keeps the kinds apart", () => {
    const entries = [
      entry({ id: "t", kind: "tested", valueKg: 195 }),
      entry({ id: "m", kind: "training", valueKg: 180 }),
    ];
    const asOf = at("2026-09-15T10:00:00.000Z");
    expect(currentMax(entries, "tested", asOf)?.valueKg).toBe(195);
    expect(currentMax(entries, "training", asOf)?.valueKg).toBe(180);
  });

  it("skips an unparseable date rather than sorting it randomly", () => {
    const entries = [
      entry({ id: "good", valueKg: 180 }),
      entry({ id: "bad", valueKg: 999, effectiveFrom: "not a date" }),
    ];
    expect(currentMax(entries, "training", at("2026-09-15T10:00:00.000Z"))?.entryId).toBe("good");
  });
});

describe("resolveMaxes", () => {
  it("combines the two stored kinds with the derived one", () => {
    const entries = [
      entry({ id: "t", kind: "tested", valueKg: 195, effectiveFrom: "2026-08-12T00:00:00.000Z" }),
      entry({ id: "m", kind: "training", valueKg: 180 }),
    ];
    const maxes = resolveMaxes(entries, at("2026-09-15T10:00:00.000Z"), {
      valueKg: 191.5,
      asOf: "2026-09-11T00:00:00.000Z",
    });
    expect(maxes.tested?.valueKg).toBe(195);
    expect(maxes.training?.valueKg).toBe(180);
    expect(maxes.estimated).toMatchObject({ valueKg: 191.5, kind: "estimated" });
    // Nobody entered the estimate, so there is no row to edit.
    expect(maxes.estimated?.entryId).toBeUndefined();
  });

  it("has no estimate for an athlete who has logged nothing", () => {
    expect(resolveMaxes([], at("2026-09-15T10:00:00.000Z"), null).estimated).toBeNull();
  });
});

describe("preferredMax", () => {
  const asOf = at("2026-09-15T10:00:00.000Z");
  const estimate = { valueKg: 191.5, asOf: "2026-09-11T00:00:00.000Z" };

  /** The entire point of a training max is that it outranks the tested one. */
  it("prefers the training max over a higher tested max", () => {
    const entries = [
      entry({ id: "t", kind: "tested", valueKg: 195 }),
      entry({ id: "m", kind: "training", valueKg: 180 }),
    ];
    expect(preferredMax(resolveMaxes(entries, asOf, estimate))?.valueKg).toBe(180);
  });

  it("falls back to tested, then to the estimate", () => {
    const tested = [entry({ id: "t", kind: "tested", valueKg: 195 })];
    expect(preferredMax(resolveMaxes(tested, asOf, estimate))?.valueKg).toBe(195);
    expect(preferredMax(resolveMaxes([], asOf, estimate))?.valueKg).toBe(191.5);
    expect(preferredMax(resolveMaxes([], asOf, null))).toBeNull();
  });
});

describe("pricingMax: the number a bare percentage is priced from", () => {
  const asOf = at("2026-09-15T10:00:00.000Z");
  const estimate = { valueKg: 161.2, asOf: "2026-09-11T00:00:00.000Z" };
  const training = entry({ id: "m", kind: "training", valueKg: 150 });
  const tested = entry({ id: "t", kind: "tested", valueKg: 160 });

  it("is the e1RM, then the training max, then the tested max", () => {
    expect(PRICING_ORDER).toEqual(["estimated", "training", "tested"]);
    expect(pricingMax(resolveMaxes([training, tested], asOf, estimate))).toMatchObject({ kind: "estimated", valueKg: 161.2 });
    expect(pricingMax(resolveMaxes([training, tested], asOf, null))).toMatchObject({ kind: "training", valueKg: 150 });
    expect(pricingMax(resolveMaxes([tested], asOf, null))).toMatchObject({ kind: "tested", valueKg: 160 });
    expect(pricingMax(resolveMaxes([], asOf, null))).toBeNull();
  });

  it("skips a number that cannot price a line, as chooseBasis does", () => {
    expect(pricingMax(resolveMaxes([training], asOf, { valueKg: 0, asOf: estimate.asOf }))).toMatchObject({ kind: "training" });
  });

  it("is not preferredMax: the panel order is untouched", () => {
    const maxes = resolveMaxes([training, tested], asOf, estimate);
    expect(preferredMax(maxes)?.kind).toBe("training");
    expect(pricingMax(maxes)?.kind).toBe("estimated");
  });

  it("never offers a self-reported max", () => {
    const reported = entry({ id: "r", kind: "tested", valueKg: 250, source: "self_reported" });
    expect(pricingMax(resolveMaxes([reported], asOf, null))).toBeNull();
  });
});

describe("labels", () => {
  it("names each kind the way the panel does", () => {
    expect(kindLabel("tested")).toBe("tested");
    expect(kindLabel("estimated")).toBe("e1RM");
    expect(kindLabel("training")).toBe("training max");
  });

  it("keeps halves and drops everything finer", () => {
    expect(formatMaxKg(180)).toBe("180");
    expect(formatMaxKg(182.5)).toBe("182.5");
    expect(formatMaxKg(191.4732)).toBe("191.5");
    expect(formatMaxKg(180.2)).toBe("180");
  });
});

describe("maxDateLabel", () => {
  it("dates a row the way the blueprint does", () => {
    expect(maxDateLabel("2026-08-12T00:00:00.000Z")).toBe("12 Aug");
  });

  it("says nothing rather than 'Invalid Date' for a broken date", () => {
    expect(maxDateLabel("nonsense")).toBe("");
  });
});

describe("buildMaxRows", () => {
  const asOf = at("2026-09-15T10:00:00.000Z");
  const BENCH = "ex-bench";

  const library = [
    { exerciseId: SQUAT, exerciseName: "Squat" },
    { exerciseId: BENCH, exerciseName: "Bench Press" },
  ];

  it("drops exercises with no max at all", () => {
    const entries = [entry({ id: "m", kind: "training", valueKg: 180 })];
    const rows = buildMaxRows(entries, library, asOf);
    expect(rows.map((r) => r.exerciseName)).toEqual(["Squat"]);
  });

  it("is empty for an athlete who has never trained", () => {
    expect(buildMaxRows([], library, asOf)).toEqual([]);
  });

  /**
   * The blueprint's panel reads Squat, Bench, Deadlift -- competition order,
   * which is the order the seeded library is in. Sorting by weight would put
   * most lifters' deadlift first and diverge from the spec, so the rows come
   * out in library order even when that is not descending by weight.
   */
  it("keeps library order rather than sorting by weight", () => {
    const entries = [
      entry({ id: "s", exerciseId: SQUAT, kind: "training", valueKg: 142 }),
      entry({ id: "b", exerciseId: BENCH, kind: "training", valueKg: 180 }),
    ];
    expect(buildMaxRows(entries, library, asOf).map((r) => r.exerciseName)).toEqual([
      "Squat",
      "Bench Press",
    ]);
  });

  it("falls back to the estimate for a lift with no entered max", () => {
    const entries = [entry({ id: "s", exerciseId: SQUAT, kind: "tested", valueKg: 180 })];
    const rows = buildMaxRows(
      entries,
      [library[0], { ...library[1], estimated: { valueKg: 142, asOf: "2026-09-11T00:00:00.000Z" } }],
      asOf,
    );
    expect(rows).toEqual([
      expect.objectContaining({ exerciseName: "Squat", max: expect.objectContaining({ kind: "tested" }) }),
      expect.objectContaining({ exerciseName: "Bench Press", max: expect.objectContaining({ kind: "estimated" }) }),
    ]);
  });

  /** Entries for other athletes' lifts must never leak into a row. */
  it("only uses entries belonging to the exercise", () => {
    const entries = [entry({ id: "other", exerciseId: "ex-unrelated", valueKg: 999 })];
    expect(buildMaxRows(entries, library, asOf)).toEqual([]);
  });
});

/**
 * v33. The athlete's own unproven word, stored as a `tested` row carrying a
 * marker. The tests are about what it must NEVER be: a number a percentage,
 * a record or DOTS can read. `currentMax` is the one place every consumer asks,
 * so that is where the exclusion is pinned.
 */
describe("a self-reported max", () => {
  const reported = (over: Partial<ReferenceMaxEntry> & { id: string }) =>
    entry({ kind: "tested", source: "self_reported", recordedBy: "athlete-1", valueKg: 220, ...over });

  it("is not the tested max, however new and however heavy", () => {
    const entries = [
      entry({ id: "a", kind: "tested", valueKg: 180, recordedBy: "coach-1" }),
      reported({ id: "b", effectiveFrom: "2026-09-01T00:00:00.000Z" }),
    ];
    expect(currentMax(entries, "tested", at("2026-10-01T00:00:00.000Z"))?.valueKg).toBe(180);
  });

  it("leaves the tested slot empty when it is all there is", () => {
    expect(currentMax([reported({ id: "b" })], "tested", at("2026-10-01T00:00:00.000Z"))).toBeNull();
  });

  it("is never what a percentage uses: not the preferred max, not a candidate at all", () => {
    const maxes = resolveMaxes([reported({ id: "b" })], at("2026-10-01T00:00:00.000Z"));
    expect(maxes.tested).toBeNull();
    expect(maxes.training).toBeNull();
    expect(preferredMax(maxes)).toBeNull();
    // Even a rolling e1RM far below it is what a percentage falls back to.
    const withEstimate = resolveMaxes([reported({ id: "b" })], at("2026-10-01T00:00:00.000Z"), {
      valueKg: 150,
      asOf: "2026-09-14T00:00:00.000Z",
    });
    expect(preferredMax(withEstimate)).toMatchObject({ kind: "estimated", valueKg: 150 });
  });

  it("is kept on its own slot, with the marker, so a screen can show it as reported", () => {
    const maxes = resolveMaxes([reported({ id: "b" })], at("2026-10-01T00:00:00.000Z"));
    expect(maxes.reported).toMatchObject({ kind: "tested", valueKg: 220, entryId: "b", selfReported: true });
    expect(currentReportedMax([reported({ id: "b" })], at("2026-10-01T00:00:00.000Z"))?.selfReported).toBe(true);
  });

  it("stays visible beside a proven figure that has overtaken it: proven first, reported as history", () => {
    // The athlete reported 220, then logged and had a coach test 230.
    const entries = [
      reported({ id: "a", valueKg: 220, effectiveFrom: "2026-09-01T00:00:00.000Z" }),
      entry({ id: "b", kind: "tested", valueKg: 230, effectiveFrom: "2026-10-01T00:00:00.000Z" }),
    ];
    const maxes = resolveMaxes(entries, at("2026-10-10T00:00:00.000Z"));
    expect(maxes.tested?.valueKg).toBe(230);
    expect(maxes.reported?.valueKg).toBe(220);
  });

  it("is not a training max and does not touch one", () => {
    const entries = [entry({ id: "t", kind: "training", valueKg: 170 }), reported({ id: "b" })];
    const maxes = resolveMaxes(entries, at("2026-10-01T00:00:00.000Z"));
    expect(maxes.training?.valueKg).toBe(170);
    expect(preferredMax(maxes)?.valueKg).toBe(170);
  });

  it("is invisible to buildMaxRows, the athlete-side panel rows", () => {
    const rows = buildMaxRows(
      [reported({ id: "b" })],
      [{ exerciseId: SQUAT, exerciseName: "Squat" }],
      at("2026-10-01T00:00:00.000Z"),
    );
    expect(rows).toEqual([]);
  });

  it("is told apart by the marker alone, and only the known marker counts", () => {
    expect(isSelfReported({ source: "self_reported" })).toBe(true);
    expect(isSelfReported({})).toBe(false);
    expect(isSelfReported({ source: undefined })).toBe(false);
  });

  it("takes the newest one when there are two, ties to the later row", () => {
    const entries = [
      reported({ id: "a", valueKg: 200, effectiveFrom: "2026-09-01T00:00:00.000Z" }),
      reported({ id: "b", valueKg: 210, effectiveFrom: "2026-09-01T00:00:00.000Z" }),
      reported({ id: "c", valueKg: 190, effectiveFrom: "2026-08-01T00:00:00.000Z" }),
    ];
    expect(currentReportedMax(entries, at("2026-10-01T00:00:00.000Z"))?.valueKg).toBe(210);
  });

  it("shares the 600 kg cap with the route", () => {
    expect(MAX_PLAUSIBLE_MAX_KG).toBe(600);
  });
});
