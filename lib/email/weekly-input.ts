import type { CardioValues } from "@/lib/logging/cardio";
import { isStrengthSet } from "@/lib/logging/cardio";
import type { DayTonnage, WeeklyDay, WeeklyPr, WeeklySummaryData, WeeklyTopSet } from "@/lib/marketing/email/templates/weekly-summary";
import { detectPrs, priorBests, repBests, sessionPrs, type PrKind, type SessionPr } from "@/lib/strength/pr";
import { rollupFrom, weekStart, WEEK_TIME_ZONE, type RollupSet } from "@/lib/strength/rollup";

/**
 * Builds the input of the "Your week" email (templates/weekly-summary.ts) from
 * one athlete's sessions and sets. Pure: no Appwrite, no clock, no network. The
 * generator that will send it reads the rows, calls this, and skips the athlete
 * when it returns null.
 *
 * Every number comes from the helpers the app already uses, so the email and the
 * app cannot disagree: `weekStart` decides which week an instant is in (Monday
 * to Sunday, Europe/London, DST included), `rollupFrom` decides what counts as
 * a set and as tonnage (warm-ups out, cardio out, a failed set counted but never
 * a best), and `priorBests`, `repBests`, `detectPrs` and `sessionPrs` decide what
 * is a personal record, session by session, exactly as the Log's finish screen does.
 *
 * What it never reads: notes, bodyweight, comment text, clips. There is no
 * field for them on the input, so they cannot leak by mistake.
 */

export type WeeklyLift = "squat" | "bench" | "deadlift";

/** One logged set. A superset of what `pr.ts` and `rollup.ts` read. */
export interface WeeklySetRow extends CardioValues {
  clientSetId: string;
  sessionId: string;
  exerciseId: string;
  loadKg: number;
  reps: number;
  rpe: number | null;
  isWarmup: boolean;
  failed?: boolean;
  e1rmKg: number | null;
  loggedAt: Date;
}

export interface WeeklySessionRow {
  id: string;
  startedAt: Date;
  /** Only a finished session counts as done. */
  finished: boolean;
}

export interface WeeklyExerciseInfo {
  name: string;
  /** Set for the three competition lifts only; see `competitionLiftOf`. */
  lift: WeeklyLift | null;
}

export interface WeeklyInput {
  athleteName: string;
  /** Any instant in the week. The week is read with `weekStart`. */
  weekOf: Date;
  /** The athlete's sessions. Those outside the week are ignored. */
  sessions: readonly WeeklySessionRow[];
  /**
   * The athlete's sets: the week's, and every earlier one (the previous week
   * gives the comparison; the rest gives the records to beat). A record is
   * measured against the whole history, so a caller that read only part of it
   * must say so by passing `historyComplete: false`: then no record is claimed.
   * Sets after the week are ignored.
   */
  sets: readonly WeeklySetRow[];
  historyComplete?: boolean;
  /** Every exercise a set refers to. */
  exercises: ReadonlyMap<string, WeeklyExerciseInfo>;
  /**
   * [Unverified source] Where "planned" comes from is not defined. The wiring PR decides (for example
   * the training days in that week's published program) and must check the program is published. Pass
   * null when there is no defined source: the email then shows no "of N planned" at all.
   */
  sessionsPlanned: number | null;
  next: { day: WeeklyDay; name: string } | null;
}

const NAMES: Record<string, WeeklyLift> = { squat: "squat", "bench press": "bench", deadlift: "deadlift" };

/**
 * The competition lift a library exercise is, by exact normalised name and only
 * a global row, as `COMPETITION_LIFTS` in lib/strength/dots.ts defines it: a
 * tempo bench or an athlete's own "Squat" is not the competition lift.
 */
export function competitionLiftOf(exercise: { normalisedName: string; isGlobal: boolean }): WeeklyLift | null {
  return exercise.isGlobal ? (NAMES[exercise.normalisedName] ?? null) : null;
}

const DAY_MS = 86_400_000;
const WEEKDAYS: readonly WeeklyDay[] = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const tenth = (value: number): number => Math.round(value * 10) / 10;
const isoDay = (utcMidnight: number): string => new Date(utcMidnight).toISOString().slice(0, 10);

/** The London calendar day of an instant, as a UTC midnight, so two of them subtract to whole days across a clock change. */
function londonDay(date: Date): number {
  const text = new Intl.DateTimeFormat("en-CA", { timeZone: WEEK_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  const [y, m, d] = text.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/** The weekday name of a London date given as a UTC midnight. For the caller's `next`. */
export function weekdayName(date: Date): WeeklyDay {
  return WEEKDAYS[(londonDay(date) / DAY_MS + 3) % 7];
}

const rollupSet = (s: WeeklySetRow): RollupSet => s;
const workingStrength = (s: WeeklySetRow): boolean => isStrengthSet(s) && !s.isWarmup;

const KIND_RANK: Record<PrKind, number> = { weight: 0, reps: 1, e1rm: 2 };

/** The records of the week: what each session's finish screen would list, folded to the ones standing at the end of the week. */
function weekPrs(
  weekSets: readonly WeeklySetRow[],
  allSets: readonly WeeklySetRow[],
  sessions: ReadonlyMap<string, Date>,
  exercises: ReadonlyMap<string, WeeklyExerciseInfo>,
): WeeklyPr[] {
  const found: Array<SessionPr & { order: number }> = [];

  const byExercise = new Map<string, WeeklySetRow[]>();
  for (const s of weekSets) byExercise.set(s.exerciseId, [...(byExercise.get(s.exerciseId) ?? []), s]);

  for (const [exerciseId, sets] of byExercise) {
    const history = allSets.filter((s) => s.exerciseId === exerciseId);
    const bySession = new Map<string, WeeklySetRow[]>();
    for (const s of sets) bySession.set(s.sessionId, [...(bySession.get(s.sessionId) ?? []), s]);
    const starts = [...bySession].map(([id, rows]) => ({ id, rows, start: sessions.get(id) ?? new Date(Math.min(...rows.map((r) => r.loggedAt.getTime()))) }));
    starts.sort((a, b) => a.start.getTime() - b.start.getTime());

    for (const { rows, start } of starts) {
      const before = history.filter((s) => s.loggedAt.getTime() < start.getTime());
      const base = priorBests([], before, start);
      if (!base) continue;
      const bests = { ...base, repsAt: repBests(before, start) };
      const ordered = [...rows].sort((a, b) => a.loggedAt.getTime() - b.loggedAt.getTime());
      const hits = detectPrs(ordered, bests);
      for (const pr of sessionPrs(ordered.map((r) => ({ ...r, exerciseId })), hits)) found.push({ ...pr, order: start.getTime() });
    }
  }

  // Fold across the week: the later, better record covers the earlier one.
  const standing = found.filter((a) =>
    !found.some((b) => {
      if (a === b || a.exerciseId !== b.exerciseId || a.kind !== b.kind) return false;
      if (a.kind === "weight") return b.loadKg > a.loadKg || (b.loadKg === a.loadKg && b.order > a.order);
      if (a.kind === "e1rm") return (b.e1rmKg ?? 0) > (a.e1rmKg ?? 0) || ((b.e1rmKg ?? 0) === (a.e1rmKg ?? 0) && b.order > a.order);
      return tenth(b.loadKg) >= tenth(a.loadKg) && b.reps >= a.reps && (b.loadKg > a.loadKg || b.reps > a.reps || b.order > a.order);
    }),
  );

  // One badge per set: a set that is a weight record and an estimate record says the weight.
  const perSet = new Map<string, SessionPr & { order: number }>();
  for (const pr of standing) {
    const have = perSet.get(pr.clientSetId);
    if (!have || KIND_RANK[pr.kind] < KIND_RANK[have.kind]) perSet.set(pr.clientSetId, pr);
  }

  const rank = (exerciseId: string): number => {
    const lift = exercises.get(exerciseId)?.lift;
    return lift === "squat" ? 0 : lift === "bench" ? 1 : lift === "deadlift" ? 2 : 3;
  };
  return [...perSet.values()]
    .sort((a, b) => rank(a.exerciseId) - rank(b.exerciseId) || KIND_RANK[a.kind] - KIND_RANK[b.kind] || b.loadKg - a.loadKg || a.exerciseId.localeCompare(b.exerciseId))
    .slice(0, 5)
    .map((pr) => ({ lift: exercises.get(pr.exerciseId)?.name ?? "Exercise", loadKg: pr.loadKg, reps: pr.reps, kind: pr.kind, e1rmKg: pr.kind === "e1rm" ? pr.e1rmKg : null }));
}

/**
 * The email's input for one athlete and week, or null when the athlete finished
 * no session that week: such a week sends nothing.
 */
export function weeklySummaryInput(input: WeeklyInput): WeeklySummaryData | null {
  const start = weekStart(input.weekOf);
  const startMs = start.getTime();
  const prevMs = weekStart(new Date(startMs - DAY_MS)).getTime();
  const inWeek = (d: Date) => weekStart(d).getTime() === startMs;

  const sessions = input.sessions.filter((s) => s.finished && inWeek(s.startedAt));
  if (sessions.length === 0) return null;

  const upTo = input.sets.filter((s) => weekStart(s.loggedAt).getTime() <= startMs);
  const weekSets = upTo.filter((s) => inWeek(s.loggedAt));
  const earlier = upTo.filter((s) => !inWeek(s.loggedAt));

  const days: number[] = [0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 7; i++) {
    const daySets = weekSets.filter((s) => (londonDay(s.loggedAt) - startMs) / DAY_MS === i);
    days[i] = rollupFrom(daySets.map(rollupSet)).tonnageKg;
  }
  const tonnageKg = tenth(days.reduce((a, b) => a + b, 0));
  const sets = rollupFrom(weekSets.map(rollupSet)).setCount;

  const previous = rollupFrom(earlier.filter((s) => weekStart(s.loggedAt).getTime() === prevMs).map(rollupSet)).tonnageKg;
  const changePct = previous > 0 ? ((tonnageKg - previous) / previous) * 100 : null;

  const top = (lift: WeeklyLift): WeeklyTopSet | null => {
    const roll = rollupFrom(weekSets.filter((s) => input.exercises.get(s.exerciseId)?.lift === lift).map(rollupSet));
    return roll.bestSingleKg !== null && roll.bestSingleReps !== null ? { loadKg: roll.bestSingleKg, reps: roll.bestSingleReps } : null;
  };

  const sessionStarts = new Map(sessions.map((s) => [s.id, s.startedAt] as const));
  const working = weekSets.filter((s) => workingStrength(s) && !s.failed);

  return {
    athleteName: input.athleteName,
    weekStart: isoDay(startMs),
    weekEnd: isoDay(startMs + 6 * DAY_MS),
    sessions: sessions.length,
    sessionsPlanned: input.sessionsPlanned,
    sets,
    tonnageKg,
    changePct,
    firstWeek: !earlier.some(workingStrength),
    dayTonnageKg: days as unknown as DayTonnage,
    prs: input.historyComplete === false ? [] : weekPrs(working, upTo, sessionStarts, input.exercises),
    topSets: { squat: top("squat"), bench: top("bench"), deadlift: top("deadlift") },
    next: input.next,
  };
}
