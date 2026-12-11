/**
 * Fake data for the throwaway UI mock-up (branch `ui-mockup`). Nothing here is
 * real, nothing reads Appwrite, and none of it should ever reach `prod`.
 */

export const MOCK_USER = { name: "Joey Pang", initials: "JP" } as const;
export const MOCK_COACH = { name: "Ruairi" } as const;

export type LiftKey = "squat" | "bench" | "deadlift";

export const LIFTS: readonly { key: LiftKey; label: string }[] = [
  { key: "squat", label: "Squat" },
  { key: "bench", label: "Bench" },
  { key: "deadlift", label: "Deadlift" },
];

export interface BestPoint {
  /** ISO date of the day the best was set. */
  date: string;
  kg: number;
  /** DOTS points for the athlete's bodyweight on that day. */
  dots: number;
}

/** Best-lift history, oldest first. Roughly one data point a month. */
export const BEST_HISTORY: Record<LiftKey, readonly BestPoint[]> = {
  squat: [
    { date: "2026-04-18", kg: 170, dots: 98.4 },
    { date: "2026-05-23", kg: 175, dots: 101.2 },
    { date: "2026-07-04", kg: 180, dots: 104.1 },
    { date: "2026-08-15", kg: 187.5, dots: 108.3 },
    { date: "2026-09-26", kg: 192.5, dots: 111.0 },
    { date: "2026-11-07", kg: 200, dots: 115.2 },
  ],
  bench: [
    { date: "2026-04-25", kg: 110, dots: 63.4 },
    { date: "2026-06-06", kg: 112.5, dots: 64.9 },
    { date: "2026-07-18", kg: 115, dots: 66.3 },
    { date: "2026-08-29", kg: 120, dots: 69.2 },
    { date: "2026-10-10", kg: 122.5, dots: 70.6 },
    { date: "2026-11-21", kg: 125, dots: 72.0 },
  ],
  deadlift: [
    { date: "2026-04-11", kg: 215, dots: 124.0 },
    { date: "2026-05-30", kg: 222.5, dots: 128.3 },
    { date: "2026-07-11", kg: 230, dots: 132.5 },
    { date: "2026-08-22", kg: 237.5, dots: 136.8 },
    { date: "2026-10-03", kg: 245, dots: 141.1 },
    { date: "2026-11-28", kg: 250, dots: 143.9 },
  ],
};

export interface BodyweightEntry {
  date: string;
  kg: number;
}

/**
 * Newest first. Today is 11 Dec 2026 in the mock, so yesterday is the 10th. Two
 * and a half weeks of readings, so the 7-day average on the Home graph has
 * something to smooth.
 */
export const BODYWEIGHT: readonly BodyweightEntry[] = [
  { date: "2026-12-10", kg: 82.4 },
  { date: "2026-12-09", kg: 82.7 },
  { date: "2026-12-08", kg: 82.2 },
  { date: "2026-12-07", kg: 82.9 },
  { date: "2026-12-05", kg: 83.1 },
  { date: "2026-12-03", kg: 82.6 },
  { date: "2026-12-02", kg: 83.0 },
  { date: "2026-12-01", kg: 82.8 },
  { date: "2026-11-30", kg: 83.3 },
  { date: "2026-11-29", kg: 83.0 },
  { date: "2026-11-27", kg: 83.5 },
  { date: "2026-11-26", kg: 83.2 },
  { date: "2026-11-24", kg: 83.6 },
  { date: "2026-11-22", kg: 83.4 },
  { date: "2026-11-21", kg: 83.8 },
];

export const UNREAD_FEEDBACK = 2;

export interface PlannedLift {
  name: string;
  lines: readonly string[];
}

export const SESSION_LABEL = "Today's session";

export const TODAY_SESSION: readonly PlannedLift[] = [
  { name: "Squat", lines: ["4 × 5 @ 170 kg", "RPE 7"] },
  { name: "Paused bench press", lines: ["3 × 6 @ 100 kg"] },
  { name: "Romanian deadlift", lines: ["3 × 8 @ 140 kg"] },
  { name: "Chest-supported row", lines: ["3 × 10 @ 65 kg"] },
];

export const COACH_NOTE = "Keep the squats crisp, stop at RPE 7. Send me the top set.";

/** Short date label for a chart axis or a "last weigh-in" line, e.g. "7 Nov". */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function shortDate(iso: string): string {
  const [, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

export function kgLabel(kg: number): string {
  return Number.isInteger(kg) ? `${kg}` : `${kg}`;
}
