import type { BodyweightEntry } from "@/lib/bodyweight/bodyweight";
import type { LiftSlot } from "@/lib/onboarding/stats";
import type { EstimatedWeek, ReferenceMaxEntry } from "@/lib/strength/reference-max";
import { axisFor, bestLiftLines, bestLiftsFrame, bodyweightFrame } from "./chart-math";

const row = (id: string, exerciseId: string, valueKg: number, effectiveFrom: string, extra: Partial<ReferenceMaxEntry> = {}): ReferenceMaxEntry => ({
  id,
  exerciseId,
  kind: "tested",
  valueKg,
  effectiveFrom,
  recordedBy: "joey",
  ...extra,
});

const slot = (lift: LiftSlot["lift"], exerciseId: string, proven: number | null, reported: number | null = null): LiftSlot => ({
  lift,
  label: lift,
  exerciseId,
  hasRow: true,
  proven: proven === null ? null : { kind: "tested", valueKg: proven, asOf: "2026-01-01" },
  training: null,
  reported: reported === null ? null : { kind: "tested", valueKg: reported, asOf: "2026-01-01", selfReported: true },
});

const NOW = new Date("2026-12-11T12:00:00Z");

describe("axisFor", () => {
  it("fits the values on whole-number ticks with at most four intervals", () => {
    const axis = axisFor([100, 180], 10, [25, 50, 100]);
    expect(axis).toEqual({ lo: 50, hi: 200, ticks: [50, 100, 150, 200] });
  });
});

describe("best lifts", () => {
  const slots = [slot("squat", "sq", 180), slot("bench press", "bp", 120), slot("deadlift", "dl", null, 200)];

  it("draws every tested best, oldest first, and leaves coach training maxes out", () => {
    const lines = bestLiftLines(
      [
        row("2", "sq", 180, "2026-11-01T00:00:00Z"),
        row("1", "sq", 170, "2026-06-01T00:00:00Z"),
        row("3", "sq", 999, "2026-11-02T00:00:00Z", { kind: "training" }),
      ],
      slots,
      "kg",
      NOW,
    );
    expect(lines[0].points.map((p) => p.value)).toEqual([170, 180]);
    expect(lines[0].current).toBe(180);
  });

  it("does not draw a best dated in the future", () => {
    const lines = bestLiftLines([row("1", "sq", 190, "2027-01-01T00:00:00Z")], slots, "kg", NOW);
    expect(lines[0].points).toEqual([]);
  });

  it("lets the later-created row win a tie on the same instant (the correction)", () => {
    const lines = bestLiftLines(
      [row("b", "sq", 185, "2026-11-01T00:00:00Z"), row("a", "sq", 158, "2026-11-01T00:00:00Z")],
      slots,
      "kg",
      NOW,
    );
    expect(lines[0].points.map((p) => p.value)).toEqual([185]);
  });

  it("uses the athlete's own word for the legend when nothing is proven, and says nothing for a lift with no best", () => {
    const lines = bestLiftLines([row("1", "dl", 200, "2026-10-01T00:00:00Z", { source: "self_reported" })], slots, "kg", NOW);
    expect(lines[2].current).toBe(200);
    expect(lines[1].current).toBe(120);
    expect(lines[1].points).toEqual([]);
  });

  it("converts to pounds for an athlete who reads them", () => {
    const lines = bestLiftLines([row("1", "sq", 100, "2026-10-01T00:00:00Z")], slots, "lb", NOW);
    expect(lines[0].points[0].value).toBeCloseTo(220.5, 0);
  });

  it("has no frame when no lift has a point, so the empty state shows instead of a blank graph", () => {
    expect(bestLiftsFrame(bestLiftLines([], slots, "kg", NOW), "kg")).toBeNull();
  });

  it("plots a lone point in the middle rather than dividing by zero", () => {
    const frame = bestLiftsFrame(bestLiftLines([row("1", "sq", 180, "2026-10-01T00:00:00Z")], slots, "kg", NOW), "kg");
    expect(frame?.lines[0].path[0].x).toBeCloseTo(34 + (358 - 34 - 12) / 2);
    expect(Number.isFinite(frame?.lines[0].path[0].y)).toBe(true);
  });
});

describe("best lifts with e1RM history", () => {
  const week = (exerciseId: string, weekStart: string, valueKg: number): EstimatedWeek => ({ exerciseId, weekStart, valueKg });
  const noProof = [slot("squat", "sq", null), slot("bench press", "bp", null), slot("deadlift", "dl", null)];
  const provenSquat = [slot("squat", "sq", 180), slot("bench press", "bp", null), slot("deadlift", "dl", null)];
  const W1 = "2026-09-07T00:00:00.000Z";
  const W2 = "2026-09-14T00:00:00.000Z";
  const W3 = "2026-09-21T00:00:00.000Z";

  it("has no frame, so the empty state shows, with neither e1RM history nor a tested entry", () => {
    const lines = bestLiftLines([], noProof, "kg", NOW, []);
    expect(bestLiftsFrame(lines, "kg")).toBeNull();
    // Rollups for a lift that is not one of the three, or with no usable number, are not history.
    const other = bestLiftLines([], noProof, "kg", NOW, [week("curl", W1, 40), week("sq", W2, 0), week("sq", W3, Number.NaN)]);
    expect(bestLiftsFrame(other, "kg")).toBeNull();
  });

  it("plots the weekly e1RM as the line and quotes the highest as current, with no tested entry at all", () => {
    const lines = bestLiftLines([], noProof, "kg", NOW, [week("sq", W1, 150), week("sq", W2, 155), week("sq", W3, 161)]);
    expect(lines[0].points.map((p) => p.value)).toEqual([150, 155, 161]);
    expect(lines[0].points.map((p) => p.t)).toEqual([W1, W2, W3].map((w) => new Date(w).getTime()));
    expect(lines[0].markers).toEqual([]);
    expect(lines[0].e1rm).toBe(161);
    expect(lines[0].current).toBe(161);
    expect(lines[0].proven).toBeNull();
    const frame = bestLiftsFrame(lines, "kg")!;
    expect(frame.lines[0].path).toHaveLength(3);
    expect(frame.t0).toBe(new Date(W1).getTime());
    expect(frame.t1).toBe(new Date(W3).getTime());
  });

  it("keeps tested-only behaviour exactly as it was: the tested entries are the line", () => {
    const lines = bestLiftLines(
      [row("1", "sq", 170, "2026-06-01T00:00:00Z"), row("2", "sq", 180, "2026-11-01T00:00:00Z")],
      provenSquat,
      "kg",
      NOW,
      [],
    );
    expect(lines[0].points.map((p) => p.value)).toEqual([170, 180]);
    expect(lines[0].markers).toEqual([]);
    expect(lines[0].e1rm).toBeNull();
    expect(lines[0].current).toBe(180);
    expect(lines[0].proven).toEqual({ kind: "tested", value: 180 });
  });

  it("draws the e1RM line and the tested entries as separate markers when a lift has both", () => {
    const lines = bestLiftLines(
      [row("1", "sq", 170, "2026-06-01T00:00:00Z"), row("2", "sq", 180, "2026-09-10T00:00:00Z")],
      provenSquat,
      "kg",
      NOW,
      [week("sq", W1, 150), week("sq", W2, 155), week("sq", W3, 161)],
    );
    expect(lines[0].points.map((p) => p.value)).toEqual([150, 155, 161]);
    expect(lines[0].markers.map((p) => p.value)).toEqual([170, 180]);
    // The headline is the e1RM; the proven max stays a separate figure.
    expect(lines[0].current).toBe(161);
    expect(lines[0].proven).toEqual({ kind: "tested", value: 180 });
    // One axis and one time span for both series: the 170 from June stretches the span left.
    const frame = bestLiftsFrame(lines, "kg")!;
    expect(frame.t0).toBe(new Date("2026-06-01T00:00:00Z").getTime());
    expect(frame.axis.hi).toBeGreaterThanOrEqual(180);
    expect(frame.lines[0].markerPath).toHaveLength(2);
    expect(frame.lines[0].path).toHaveLength(3);
  });

  it("shows the athlete's own word beside the e1RM when nothing is proven", () => {
    const reported = [slot("squat", "sq", null, 200), slot("bench press", "bp", null), slot("deadlift", "dl", null)];
    const lines = bestLiftLines([], reported, "kg", NOW, [week("sq", W1, 150)]);
    expect(lines[0].current).toBe(150);
    expect(lines[0].proven).toEqual({ kind: "reported", value: 200 });
  });

  it("converts the line, the markers and both figures to pounds", () => {
    const lines = bestLiftLines([row("1", "sq", 100, "2026-09-10T00:00:00Z")], [slot("squat", "sq", 100)], "lb", NOW, [week("sq", W1, 100)]);
    expect(lines[0].points[0].value).toBeCloseTo(220.5, 0);
    expect(lines[0].markers[0].value).toBeCloseTo(220.5, 0);
    expect(lines[0].e1rm).toBeCloseTo(220.5, 0);
    expect(lines[0].proven?.value).toBeCloseTo(220.5, 0);
  });

  it("reads an e1RM the way the Today line does: kilos to the nearest half, not 161.37", () => {
    const lines = bestLiftLines([], noProof, "kg", NOW, [week("sq", W1, 161.37), week("sq", W2, 88.74)]);
    expect(lines[0].points.map((p) => p.value)).toEqual([161.5, 88.5]);
    expect(lines[0].e1rm).toBe(161.5);
  });

  it("orders weeks oldest first whatever order they were read in", () => {
    const lines = bestLiftLines([], noProof, "kg", NOW, [week("sq", W3, 161), week("sq", W1, 150), week("sq", W2, 155)]);
    expect(lines[0].points.map((p) => p.value)).toEqual([150, 155, 161]);
  });

  it("takes the best e1RM of a week when the week appears more than once", () => {
    const lines = bestLiftLines([], noProof, "kg", NOW, [week("sq", W1, 150), week("sq", W1, 158.5), week("sq", W1, 140), week("sq", W2, 155)]);
    expect(lines[0].points.map((p) => p.value)).toEqual([158.5, 155]);
  });

  it("does not let a deload week lower current: the highest on record, not the latest week", () => {
    const lines = bestLiftLines([], noProof, "kg", NOW, [week("sq", W1, 150), week("sq", W2, 190), week("sq", W3, 160)]);
    expect(lines[0].points.map((p) => p.value)).toEqual([150, 190, 160]);
    expect(lines[0].current).toBe(190);
    expect(lines[0].e1rm).toBe(190);
  });

  it("does not draw a week that has not begun yet", () => {
    const lines = bestLiftLines([], noProof, "kg", NOW, [week("sq", "2026-12-14T00:00:00.000Z", 200), week("sq", W1, 150)]);
    expect(lines[0].points.map((p) => p.value)).toEqual([150]);
    expect(lines[0].current).toBe(150);
  });

  it("keeps each lift's history on its own line", () => {
    const lines = bestLiftLines([], noProof, "kg", NOW, [week("sq", W1, 150), week("bp", W1, 90), week("dl", W2, 200)]);
    expect(lines.map((l) => l.points.map((p) => p.value))).toEqual([[150], [90], [200]]);
  });
});

describe("bodyweight", () => {
  const entry = (day: string, kg: number): BodyweightEntry => ({ id: day, athleteId: "joey", weightKg: kg, measuredOn: day, recordedAt: "" });

  it("is null with no weigh-ins", () => {
    expect(bodyweightFrame([], "kg")).toBeNull();
  });

  it("ends on the newest weigh-in and quotes the change on the 7-day average", () => {
    const entries = [entry("2026-12-01", 83), entry("2026-12-02", 83), entry("2026-12-08", 82), entry("2026-12-09", 82), entry("2026-12-10", 82)];
    const frame = bodyweightFrame(entries, "kg")!;
    expect(frame.nowOn).toBe("2026-12-10");
    expect(frame.nowValue).toBe(82);
    expect(frame.sinceOn).toBe("2026-12-01");
    // Average on the 1st is 83; on the 10th it covers the 4th to the 10th: 82.
    expect(frame.change).toBe(-1);
    expect(frame.raw).toHaveLength(5);
    expect(frame.average).toHaveLength(5);
  });

  it("drops weigh-ins older than 14 days from the graph but not from the averages", () => {
    const frame = bodyweightFrame([entry("2026-11-01", 90), entry("2026-12-10", 82)], "kg")!;
    expect(frame.raw).toHaveLength(1);
    expect(frame.change).toBeNull();
  });

  it("shows the weigh-in in pounds for a pound athlete", () => {
    expect(bodyweightFrame([entry("2026-12-10", 82)], "lb")!.nowValue).toBeCloseTo(180.8, 1);
  });
});
