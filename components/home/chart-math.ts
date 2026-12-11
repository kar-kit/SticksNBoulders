import { AVERAGE_DAYS, dayDate, rollingAverage, sortedByDay, type BodyweightEntry } from "@/lib/bodyweight/bodyweight";
import type { LiftSlot } from "@/lib/onboarding/stats";
import type { CompetitionLift } from "@/lib/strength/dots";
import type { ReferenceMaxEntry } from "@/lib/strength/reference-max";
import { loadIn, type UnitPreference } from "@/lib/units";

/**
 * The numbers behind the two Home graphs. Pure: no network, no clock of its
 * own, no React. Both graphs share one frame (358 x 138 with a 110px plot) so
 * the carousel does not change height between slides.
 */

export const CHART = {
  width: 358,
  height: 138,
  pad: { top: 8, right: 12, bottom: 20, left: 34 },
} as const;
const PLOT_W = CHART.width - CHART.pad.left - CHART.pad.right;
const PLOT_H = CHART.height - CHART.pad.top - CHART.pad.bottom;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface Pt {
  x: number;
  y: number;
}

export interface Axis {
  lo: number;
  hi: number;
  ticks: number[];
}

/**
 * A y axis that fits `values` with `pad` to spare, on the first of `steps`
 * that needs no more than four intervals. Whole numbers on the axis, so a
 * label never reads 62.5.
 */
export function axisFor(values: readonly number[], pad: number, steps: readonly number[]): Axis {
  const min = Math.min(...values) - pad;
  const max = Math.max(...values) + pad;
  let chosen = steps[steps.length - 1];
  for (const step of steps) {
    if (Math.ceil(max / step) - Math.floor(min / step) <= 4) {
      chosen = step;
      break;
    }
  }
  const lo = Math.floor(min / chosen) * chosen;
  const hi = Math.ceil(max / chosen) * chosen;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + 1e-9; v += chosen) ticks.push(Math.round(v * 100) / 100);
  return { lo, hi, ticks };
}

export const yFor = (axis: Axis, value: number): number =>
  CHART.pad.top + (1 - (value - axis.lo) / (axis.hi - axis.lo || 1)) * PLOT_H;

/** Time to x. A span of zero (one day of data) sits in the middle. */
export const xFor = (t: number, t0: number, t1: number): number =>
  CHART.pad.left + (t1 === t0 ? 0.5 : (t - t0) / (t1 - t0)) * PLOT_W;

// --- best lifts ---------------------------------------------------------------

export interface LiftLine {
  lift: CompetitionLift;
  label: string;
  /** Oldest first, in the athlete's unit. */
  points: { t: number; value: number }[];
  /** What the legend says: the proven best, else the athlete's own word. */
  current: number | null;
}

const time = (iso: string) => new Date(iso).getTime();

/**
 * One line per competition lift: every best the athlete has entered or tested,
 * dated from when it took effect. Coach training maxes are left out, because a
 * number a coach prices percentages against is not a best lift. A row dated in
 * the future is not drawn yet. Self-reported bests are drawn (they are the
 * athlete's own word, which is what the Me screen shows them as), but the
 * legend leads with a proven figure when there is one.
 */
export function bestLiftLines(
  entries: readonly ReferenceMaxEntry[],
  slots: readonly LiftSlot[],
  unit: UnitPreference,
  asOf: Date,
): LiftLine[] {
  return slots.map((slot) => {
    const rows = entries
      .filter(
        (e) =>
          e.exerciseId === slot.exerciseId &&
          e.kind === "tested" &&
          Number.isFinite(time(e.effectiveFrom)) &&
          time(e.effectiveFrom) <= asOf.getTime(),
      )
      // Same instant: the later-created row is the correction, so it sorts last and wins.
      .sort((a, b) => time(a.effectiveFrom) - time(b.effectiveFrom) || (a.id < b.id ? -1 : 1));
    const byInstant = new Map<number, ReferenceMaxEntry>();
    for (const row of rows) byInstant.set(time(row.effectiveFrom), row);
    const currentKg = slot.proven?.valueKg ?? slot.reported?.valueKg ?? null;
    return {
      lift: slot.lift,
      label: slot.label,
      points: [...byInstant.values()].map((row) => ({ t: time(row.effectiveFrom), value: loadIn(row.valueKg, unit) })),
      current: currentKg === null ? null : loadIn(currentKg, unit),
    };
  });
}

export interface BestLiftsFrame {
  axis: Axis;
  t0: number;
  t1: number;
  lines: (LiftLine & { path: Pt[] })[];
}

/** Null when no lift has a single point: the empty state, not a blank graph. */
export function bestLiftsFrame(lines: readonly LiftLine[], unit: UnitPreference): BestLiftsFrame | null {
  const all = lines.flatMap((l) => l.points);
  if (all.length === 0) return null;
  const axis = axisFor(
    all.map((p) => p.value),
    unit === "lb" ? 20 : 10,
    unit === "lb" ? [50, 100, 200] : [25, 50, 100, 200],
  );
  const t0 = Math.min(...all.map((p) => p.t));
  const t1 = Math.max(...all.map((p) => p.t));
  return {
    axis,
    t0,
    t1,
    lines: lines.map((l) => ({
      ...l,
      path: l.points.map((p) => ({ x: xFor(p.t, t0, t1), y: yFor(axis, p.value) })),
    })),
  };
}

// --- bodyweight ---------------------------------------------------------------

export const BODYWEIGHT_DAYS = 14;

export interface BodyweightFrame {
  axis: Axis;
  t0: number;
  t1: number;
  /** The faint raw weigh-ins. */
  raw: Pt[];
  /** The 7-day rolling average at each weigh-in. */
  average: Pt[];
  /** The newest weigh-in, in the athlete's unit, and its day. */
  nowValue: number;
  nowOn: string;
  /** The average's change across the window, in the athlete's unit; null with a single weigh-in. */
  change: number | null;
  /** The first day in the window with a weigh-in. */
  sinceOn: string;
}

const dayTime = (key: string) => dayDate(key)?.getTime() ?? Number.NaN;

/**
 * The last 14 days of weigh-ins, ending on the newest one. The graph ends where
 * the data does rather than at today, so a week away does not push every dot
 * off the left edge. The average at each point looks back over the full
 * history (`rollingAverage`), so the first points are not averaged over a
 * window that was cut short by the graph's own edge.
 */
export function bodyweightFrame(entries: readonly BodyweightEntry[], unit: UnitPreference): BodyweightFrame | null {
  const newestFirst = sortedByDay(entries);
  const newest = newestFirst[0];
  if (!newest) return null;

  const t1 = dayTime(newest.measuredOn);
  const t0 = t1 - (BODYWEIGHT_DAYS - 1) * DAY_MS;
  const shown = newestFirst.filter((e) => dayTime(e.measuredOn) >= t0).reverse();

  const average = shown.map((e) => ({
    t: dayTime(e.measuredOn),
    kg: rollingAverage(entries, e.measuredOn, AVERAGE_DAYS)?.kg ?? e.weightKg,
  }));
  const rawValues = shown.map((e) => loadIn(e.weightKg, unit));
  const avgValues = average.map((p) => loadIn(p.kg, unit));
  const axis = axisFor([...rawValues, ...avgValues], 0.5, unit === "lb" ? [1, 2, 5, 10] : [1, 2, 5, 10]);

  const first = average[0];
  const last = average[average.length - 1];
  return {
    axis,
    t0,
    t1,
    raw: shown.map((e, i) => ({ x: xFor(dayTime(e.measuredOn), t0, t1), y: yFor(axis, rawValues[i]) })),
    average: average.map((p, i) => ({ x: xFor(p.t, t0, t1), y: yFor(axis, avgValues[i]) })),
    nowValue: loadIn(newest.weightKg, unit),
    nowOn: newest.measuredOn,
    change: shown.length < 2 ? null : Math.round((loadIn(last.kg, unit) - loadIn(first.kg, unit)) * 10) / 10,
    sinceOn: shown[0].measuredOn,
  };
}
