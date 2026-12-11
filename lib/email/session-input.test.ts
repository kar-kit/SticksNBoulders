import { describe, expect, it } from "vitest";
import type { WeeklySetRow } from "./weekly-input";
import { sessionStats } from "./session-input";

const set = (over: Omit<Partial<WeeklySetRow>, "loggedAt"> & { clientSetId: string; sessionId: string; loadKg: number; reps: number; loggedAt: string }): WeeklySetRow => ({
  exerciseId: "squat",
  rpe: null,
  isWarmup: false,
  failed: false,
  e1rmKg: null,
  ...over,
  loggedAt: new Date(over.loggedAt),
});

const names = new Map([["squat", "Squat"]]);
const base = { sessionId: "s1", startedAt: new Date("2026-12-08T17:00:00Z"), finishedAt: new Date("2026-12-08T18:10:00Z"), exerciseNames: names };
const history = [set({ clientSetId: "h1", sessionId: "s0", loadKg: 180, reps: 3, loggedAt: "2026-12-01T17:30:00Z" })];

describe("sessionStats", () => {
  it("counts working sets and tonnage, leaves warm-ups out, and times the session", () => {
    const sets = [
      ...history,
      set({ clientSetId: "a", sessionId: "s1", loadKg: 100, reps: 5, isWarmup: true, loggedAt: "2026-12-08T17:10:00Z" }),
      set({ clientSetId: "b", sessionId: "s1", loadKg: 150, reps: 5, loggedAt: "2026-12-08T17:30:00Z" }),
    ];
    const stats = sessionStats({ ...base, sets, historyComplete: true, firstSession: false });
    expect(stats).toMatchObject({ durationMin: 70, setCount: 1, tonnageKg: 750, firstSession: false });
  });

  it("lists a heaviest-yet record with its load and reps", () => {
    const sets = [...history, set({ clientSetId: "b", sessionId: "s1", loadKg: 200, reps: 1, loggedAt: "2026-12-08T17:30:00Z" })];
    const stats = sessionStats({ ...base, sets, historyComplete: true, firstSession: false });
    expect(stats.prs.map((p) => ({ lift: p.lift, result: p.result, kind: p.kind }))).toContainEqual({ lift: "Squat", result: "200 kg x 1", kind: "weight" });
  });

  it("claims no record on a first session, or when the history was cut short", () => {
    const sets = [...history, set({ clientSetId: "b", sessionId: "s1", loadKg: 200, reps: 1, loggedAt: "2026-12-08T17:30:00Z" })];
    expect(sessionStats({ ...base, sets, historyComplete: true, firstSession: true }).prs).toEqual([]);
    expect(sessionStats({ ...base, sets, historyComplete: false, firstSession: false }).prs).toEqual([]);
  });

  it("claims no record for a lift the athlete never logged before", () => {
    const sets = [set({ clientSetId: "b", sessionId: "s1", loadKg: 200, reps: 1, loggedAt: "2026-12-08T17:30:00Z" })];
    expect(sessionStats({ ...base, sets, historyComplete: true, firstSession: false }).prs).toEqual([]);
  });
});
