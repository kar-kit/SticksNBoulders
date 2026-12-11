import type { WorkoutPr } from "@/lib/marketing/email/templates/workout-completed";
import { formatLoad } from "@/lib/marketing/email/templates/weekly-summary";
import { detectPrs, priorBests, repBests, sessionPrs, type PrKind } from "@/lib/strength/pr";
import { rollupFrom } from "@/lib/strength/rollup";
import type { WeeklySetRow } from "./weekly-input";

/**
 * The facts of one finished session for the coach's "workout completed" email
 * (design row 3). Pure: no Appwrite, no clock.
 *
 * It uses the helpers the app's own finish screen uses, so the email and the
 * app cannot disagree: `rollupFrom` decides what counts as a set and as
 * tonnage (warm-ups out, cardio out), and `priorBests`, `repBests`,
 * `detectPrs` and `sessionPrs` decide what is a personal record.
 *
 * What it never reads: notes, the session name, bodyweight, comment text. The
 * input has no field for them, so they cannot leak by mistake.
 */

export interface SessionStatsInput {
  sessionId: string;
  startedAt: Date;
  finishedAt: Date;
  /** The athlete's sets: this session's, and every earlier one that was read. Later sets are ignored. */
  sets: readonly WeeklySetRow[];
  /** False when the history was cut short: no record is claimed then (a record needs the whole past). */
  historyComplete: boolean;
  /** Exercise names by id. A set whose exercise is unknown is named "Exercise". */
  exerciseNames: ReadonlyMap<string, string>;
  /** True when no other finished session of this athlete started earlier. */
  firstSession: boolean;
}

export interface SessionStats {
  durationMin: number;
  setCount: number;
  tonnageKg: number;
  prs: WorkoutPr[];
  firstSession: boolean;
}

const MAX_PRS = 5;
const KIND_RANK: Record<PrKind, number> = { weight: 0, reps: 1, e1rm: 2 };

export function sessionStats(input: SessionStatsInput): SessionStats {
  const mine = input.sets.filter((s) => s.sessionId === input.sessionId);
  const before = input.sets.filter((s) => s.sessionId !== input.sessionId && s.loggedAt.getTime() < input.startedAt.getTime());
  const roll = rollupFrom(mine);
  const durationMin = Math.max(0, Math.round((input.finishedAt.getTime() - input.startedAt.getTime()) / 60_000));

  // A first session lists no records: every lift is one then, which says nothing (the template says so too).
  const prs: WorkoutPr[] = [];
  if (!input.firstSession && input.historyComplete) {
    const byExercise = new Map<string, WeeklySetRow[]>();
    for (const s of mine) byExercise.set(s.exerciseId, [...(byExercise.get(s.exerciseId) ?? []), s]);
    const found: Array<ReturnType<typeof sessionPrs>[number]> = [];
    for (const [exerciseId, sets] of byExercise) {
      const history = before.filter((s) => s.exerciseId === exerciseId);
      const base = priorBests([], history, input.startedAt);
      if (!base) continue;
      const bests = { ...base, repsAt: repBests(history, input.startedAt) };
      const ordered = [...sets].sort((a, b) => a.loggedAt.getTime() - b.loggedAt.getTime());
      found.push(...sessionPrs(ordered.map((r) => ({ ...r, exerciseId })), detectPrs(ordered, bests)));
    }
    // One badge per set: a set that is a weight record and an estimate record says the weight.
    const perSet = new Map<string, (typeof found)[number]>();
    for (const pr of found) {
      const have = perSet.get(pr.clientSetId);
      if (!have || KIND_RANK[pr.kind] < KIND_RANK[have.kind]) perSet.set(pr.clientSetId, pr);
    }
    const ranked = [...perSet.values()].sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || b.loadKg - a.loadKg || a.exerciseId.localeCompare(b.exerciseId));
    for (const pr of ranked.slice(0, MAX_PRS)) {
      prs.push({ lift: input.exerciseNames.get(pr.exerciseId) ?? "Exercise", result: `${formatLoad(pr.loadKg)} x ${pr.reps}`, kind: pr.kind });
    }
  }

  return { durationMin, setCount: roll.setCount, tonnageKg: roll.tonnageKg, prs, firstSession: input.firstSession };
}
