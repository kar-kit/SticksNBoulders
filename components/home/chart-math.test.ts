import type { BodyweightEntry } from "@/lib/bodyweight/bodyweight";
import type { LiftSlot } from "@/lib/onboarding/stats";
import type { ReferenceMaxEntry } from "@/lib/strength/reference-max";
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
