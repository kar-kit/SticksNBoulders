import { estimateOneRepMax } from "@/lib/strength/e1rm";
import type { WeeklyExerciseInfo, WeeklySessionRow, WeeklySetRow } from "@/lib/email/weekly-input";
import type { WeeklyAthlete, WeeklySource } from "./source";

/**
 * An in-memory world for the weekly generator: invented athletes and a handful
 * of weeks. It backs the tests and the script's fixture run, so the generator
 * can be exercised end to end without Appwrite, an address or a real person.
 *
 * Every name here is invented and never printed by the script.
 */

export interface FixtureAthlete extends WeeklyAthlete {
  sessions: WeeklySessionRow[];
  sets: WeeklySetRow[];
  /** What `plannedSessions` answers per Monday label; absent means no defined answer. */
  planned?: Record<string, number>;
}

export const FIXTURE_EXERCISES = new Map<string, WeeklyExerciseInfo>([
  ["sq", { name: "Squat", lift: "squat" }],
  ["bp", { name: "Bench press", lift: "bench" }],
  ["dl", { name: "Deadlift", lift: "deadlift" }],
  ["row", { name: "Barbell row", lift: null }],
]);

let counter = 0;
export function fixtureSet(sessionId: string, exerciseId: string, loadKg: number, reps: number, at: string, over: Partial<WeeklySetRow> = {}): WeeklySetRow {
  const rpe = over.rpe === undefined ? 8 : over.rpe;
  return {
    clientSetId: `fx-${++counter}`,
    sessionId,
    exerciseId,
    loadKg,
    reps,
    rpe,
    isWarmup: false,
    e1rmKg: estimateOneRepMax({ loadKg, reps, rpe, isWarmup: false }),
    loggedAt: new Date(at),
    ...over,
  };
}

export function fixtureSession(id: string, startedAt: string, finished = true): WeeklySessionRow {
  return { id, startedAt: new Date(startedAt), finished };
}

export function fixtureSource(athletes: readonly FixtureAthlete[], options: { setCap?: number } = {}): WeeklySource & { reads: { sets: number; sessions: number } } {
  const reads = { sets: 0, sessions: 0 };
  return {
    reads,
    async *athletes() {
      for (const a of athletes) yield { userId: a.userId, displayName: a.displayName };
    },
    async sessions(athleteId, from, to) {
      reads.sessions++;
      const a = athletes.find((x) => x.userId === athleteId);
      return (a?.sessions ?? []).filter((s) => s.startedAt >= from && s.startedAt < to);
    },
    async sets(athleteId, until) {
      reads.sets++;
      const a = athletes.find((x) => x.userId === athleteId);
      const all = (a?.sets ?? []).filter((s) => s.loggedAt < until).sort((x, y) => x.loggedAt.getTime() - y.loggedAt.getTime());
      const cap = options.setCap ?? Infinity;
      return all.length > cap ? { rows: all.slice(0, cap), complete: false } : { rows: all, complete: true };
    },
    async exercises(ids) {
      return new Map(ids.flatMap((id) => (FIXTURE_EXERCISES.has(id) ? [[id, FIXTURE_EXERCISES.get(id)!] as const] : [])));
    },
    async plannedSessions(athleteId, monday) {
      return athletes.find((x) => x.userId === athleteId)?.planned?.[monday] ?? null;
    },
  };
}

/**
 * A small fixed world around the week of Monday 7 December 2026, for the
 * script's fixture run: one athlete who trained, one who only started a
 * session, one who trained the week before, one who has done nothing.
 */
export function demoAthletes(): FixtureAthlete[] {
  const trained = (id: string, name: string, planned?: number): FixtureAthlete => {
    const s1 = `${id}-s1`;
    const s2 = `${id}-s2`;
    return {
      userId: id,
      displayName: name,
      sessions: [fixtureSession(s1, "2026-12-07T09:00:00Z"), fixtureSession(s2, "2026-12-10T09:00:00Z")],
      sets: [
        fixtureSet(s1, "sq", 100, 5, "2026-12-07T09:20:00Z"),
        fixtureSet(s1, "sq", 100, 5, "2026-12-07T09:30:00Z"),
        fixtureSet(s2, "bp", 80, 5, "2026-12-10T09:20:00Z"),
      ],
      planned: planned === undefined ? undefined : { "2026-12-07": planned },
    };
  };
  return [
    trained("fx_a", "Athlete A", 3),
    trained("fx_b", "Athlete B"),
    { userId: "fx_c", displayName: "Athlete C", sessions: [fixtureSession("fx_c-s1", "2026-12-08T09:00:00Z", false)], sets: [] },
    { userId: "fx_d", displayName: "Athlete D", sessions: [fixtureSession("fx_d-s1", "2026-11-30T09:00:00Z")], sets: [fixtureSet("fx_d-s1", "dl", 140, 3, "2026-11-30T09:20:00Z")] },
    { userId: "fx_e", displayName: "Athlete E", sessions: [], sets: [] },
  ];
}
