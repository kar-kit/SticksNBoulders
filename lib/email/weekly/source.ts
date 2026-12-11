import { weeklySummaryInput, type WeeklyExerciseInfo, type WeeklySessionRow, type WeeklySetRow } from "@/lib/email/weekly-input";
import type { WeeklySummaryData } from "@/lib/marketing/email/templates/weekly-summary";
import { weekStart } from "@/lib/strength/rollup";
import type { WeekRun } from "./week";

/**
 * What the weekly summary reads, as a port, so the generator is tested against
 * fakes and the script can run its dry run with no Appwrite at all.
 *
 * Every number the email shows comes from `weeklySummaryInput`
 * (lib/email/weekly-input.ts), the pure builder the app's own helpers back, fed
 * with this source's rows. This file adds the only parts that need data access:
 * which athletes, which sessions and sets to read, and the "of N planned" figure.
 */

export interface WeeklyAthlete {
  userId: string;
  /** For the email's greeting at render time. Never printed by the script. */
  displayName: string;
}

export interface WeeklySource {
  /** Every user with a profile. Paged internally; never an unbounded list. */
  athletes(): AsyncIterable<WeeklyAthlete>;
  /** The athlete's sessions that started in [from, to). */
  sessions(athleteId: string, from: Date, to: Date): Promise<WeeklySessionRow[]>;
  /**
   * The athlete's sets logged before `until`, oldest first. `complete` is false
   * when the read stopped at its cap: records are then not claimed, because a
   * record is measured against the whole history.
   */
  sets(athleteId: string, until: Date): Promise<{ rows: WeeklySetRow[]; complete: boolean }>;
  exercises(ids: readonly string[]): Promise<Map<string, WeeklyExerciseInfo>>;
  /**
   * Training days the athlete's PUBLISHED program has dated in this Monday to
   * Sunday, or null when there is no defined answer (no published program days
   * that week). Never a guess.
   */
  plannedSessions(athleteId: string, monday: string, sunday: string): Promise<number | null>;
}

const DAY_MS = 86_400_000;

/**
 * The email's data for one athlete and week, or null when the athlete finished
 * no session that week (such a week sends nothing, and nothing further is read).
 *
 * "Of N planned" is the program's own count: N published training days dated in
 * that week. It is dropped (null) when there are none, or when the athlete did
 * more sessions than were planned, because "5 of 3 planned" would be a claim the
 * data does not support.
 */
export async function buildWeeklySummary(source: WeeklySource, athlete: WeeklyAthlete, week: WeekRun): Promise<WeeklySummaryData | null> {
  const mondayMs = Date.parse(`${week.monday}T00:00:00Z`);
  // A day either side of the week, then `weeklySummaryInput` applies the London week exactly.
  const sessions = await source.sessions(athlete.userId, new Date(week.start.getTime() - DAY_MS), new Date(week.end.getTime() + DAY_MS));
  const finishedThisWeek = sessions.some((s) => s.finished && weekStart(s.startedAt).getTime() === mondayMs);
  if (!finishedThisWeek) return null;

  const { rows: sets, complete } = await source.sets(athlete.userId, week.end);
  const exercises = await source.exercises([...new Set(sets.map((s) => s.exerciseId))]);
  const planned = await source.plannedSessions(athlete.userId, week.monday, week.sunday);

  const data = weeklySummaryInput({
    athleteName: athlete.displayName,
    weekOf: new Date(mondayMs + 12 * 60 * 60_000),
    sessions,
    sets,
    historyComplete: complete,
    exercises,
    sessionsPlanned: planned,
    next: null,
  });
  if (data === null) return null;
  return data.sessionsPlanned !== null && (data.sessionsPlanned < 1 || data.sessions > data.sessionsPlanned) ? { ...data, sessionsPlanned: null } : data;
}
