import { HealthConsentRequiredError } from "@/lib/legal/health-gate";
import { gateRowWriter } from "./health-writer";
import {
  attachVideo,
  callInSick,
  postComment,
  createSession,
  createSet,
  finishSession,
  recordBodyweight,
  reviseBodyweight,
  updateSession,
  updateSet,
  type WriteDeps,
} from "./write";
import type { RowWriter } from "./row-writer";

/**
 * The browser's half of the gate, as a decorator on the row writer
 * (health-writer.ts), driven through the real write helper: flag off hands out
 * the plain writer, so every write is exactly what it was before B1 (write.ts
 * is not changed by B1 at all); with the gate on and consent held the writes
 * are the same; with it not held, notes and clips are trimmed from the writes
 * that carry them and the writes that are only health data are refused.
 */

const A = { userId: "athlete_a" };

function recorder() {
  const calls: Array<{ op: string; tableId: string; data?: Record<string, unknown>; permissions?: string[] }> = [];
  const writer: RowWriter = {
    createRow: async (p) => (calls.push({ op: "create", tableId: p.tableId, data: p.data, permissions: p.permissions }), { $id: p.rowId }),
    updateRow: async (p) => (calls.push({ op: "update", tableId: p.tableId, data: p.data, permissions: p.permissions }), { $id: p.rowId }),
    deleteRow: async (p) => (calls.push({ op: "delete", tableId: p.tableId }), {}),
  };
  const base: WriteDeps = { writer, databaseId: "db", newId: () => "row1", now: () => new Date("2026-12-02T00:00:00.000Z") };
  return { calls, base };
}

const open = { allowed: async () => true };
const closed = { allowed: async () => false };

/** The helper's deps with the writer behind a gate. */
const behind = (base: WriteDeps, gate: { allowed: () => Promise<boolean> }): WriteDeps => ({ ...base, writer: gateRowWriter(base.writer, gate) });

/** Every write that carries health data, run once. */
async function everyHealthWrite(deps: WriteDeps) {
  const results: unknown[] = [];
  const attempt = async (fn: () => Promise<unknown>) => {
    try {
      results.push(await fn());
    } catch (error) {
      results.push(`threw ${(error as Error).message}`);
    }
  };
  await attempt(() => createSession(deps, A, { clientSessionId: "c1", notes: "Slept badly" }));
  await attempt(() => finishSession(deps, A, { sessionId: "ses1", setCount: 3, tonnageKg: 900, notes: "Good day" }));
  await attempt(() => updateSession(deps, A, { sessionId: "ses1", notes: "  Edited  " }));
  await attempt(() => updateSession(deps, A, { sessionId: "ses1", notes: null }));
  await attempt(() => createSet(deps, A, { sessionId: "ses1", exerciseId: "ex1", setIndex: 0, loadKg: 100, reps: 5, clientSetId: "cs1", notes: "Knee", videoFileId: "clip1" }));
  await attempt(() => updateSet(deps, A, { rowId: "s1", loadKg: 102.5, reps: 5, rpe: 8, isWarmup: false, failed: false, notes: "Knee again", videoFileId: "clip2" }));
  await attempt(() => updateSet(deps, A, { rowId: "s1", loadKg: 102.5, reps: 5, rpe: 8, isWarmup: false, failed: false, notes: "" }));
  await attempt(() => attachVideo(deps, A, { rowId: "s1", videoFileId: "clip1" }));
  await attempt(() => attachVideo(deps, A, { rowId: "s1", videoFileId: null }));
  await attempt(() => recordBodyweight(deps, A, { weightKg: 90, measuredOn: "2026-12-02" }));
  await attempt(() => reviseBodyweight(deps, A, { weightKg: 90.5, measuredOn: "2026-12-02" }));
  return results;
}

describe("the row writer's health gate", () => {
  it("flag off (the plain writer): every write is exactly what it was before B1", async () => {
    const withNothing = recorder();
    const withOpenGate = recorder();
    const noGate = await everyHealthWrite(withNothing.base);
    const openGate = await everyHealthWrite(behind(withOpenGate.base, open));

    // Pinned by hand against the payloads dev sent before B1, so "unchanged"
    // is a claim about the bytes and not about the new code agreeing with itself.
    const stamp = [
      'read("user:athlete_a")',
      'read("team:circle_athlete_a")',
      'update("user:athlete_a")',
      'delete("user:athlete_a")',
    ];
    expect(withNothing.calls[0]).toEqual({
      op: "create",
      tableId: "sessions",
      data: {
        athlete_id: "athlete_a",
        started_at: "2026-12-02T00:00:00.000Z",
        notes: "Slept badly",
        set_count: 0,
        tonnage_kg: 0,
        client_session_id: "c1",
        program_day_id: undefined,
      },
      permissions: stamp,
    });
    expect(withNothing.calls[1]).toEqual({
      op: "update",
      tableId: "sessions",
      data: { finished_at: "2026-12-02T00:00:00.000Z", set_count: 3, tonnage_kg: 900, notes: "Good day" },
      permissions: stamp,
    });
    expect(withNothing.calls[2].data).toEqual({ notes: "Edited" });
    expect(withNothing.calls[3].data).toEqual({ notes: null });
    expect(withNothing.calls[4].data).toMatchObject({ notes: "Knee", video_file_id: "clip1", load_kg: 100, reps: 5 });
    expect(withNothing.calls[7]).toEqual({
      op: "update",
      tableId: "sets",
      data: { video_file_id: "clip1", video_poster_id: null },
      permissions: stamp,
    });
    // And an open gate agrees with no gate on every call and every outcome.
    expect(withOpenGate.calls).toEqual(withNothing.calls);
    expect(openGate).toEqual(noGate);
    expect(withNothing.calls.length).toBe(11);
  });

  it("flag off sends notes, clips and weigh-ins through untouched", async () => {
    const { calls, base } = recorder();
    await everyHealthWrite(base);
    const byTable = (t: string) => calls.filter((c) => c.tableId === t);
    expect(byTable("sessions")[0].data?.notes).toBe("Slept badly");
    expect(byTable("sets")[0].data).toMatchObject({ notes: "Knee", video_file_id: "clip1" });
    expect(byTable("sets")[1].data).toMatchObject({ notes: "Knee again", video_file_id: "clip2" });
    expect(byTable("sets")[3].data).toMatchObject({ video_file_id: "clip1" });
    expect(byTable("bodyweight_entries")).toHaveLength(2);
  });

  describe("with the gate on and the consent not held", () => {
    it("writes the set, the session and the totals but not the note or the clip", async () => {
      const { calls, base } = recorder();
      const results = await everyHealthWrite(behind(base, closed));

      const sessions = calls.filter((c) => c.tableId === "sessions");
      expect(sessions[0].data).toMatchObject({ athlete_id: "athlete_a", client_session_id: "c1" });
      expect(sessions[0].data?.notes).toBeUndefined();
      expect(sessions[1].data).toMatchObject({ set_count: 3, tonnage_kg: 900 });
      expect("notes" in (sessions[1].data ?? {})).toBe(false);
      // Clearing a note is the athlete removing data: it goes through.
      expect(sessions[3].data).toEqual({ notes: null });

      const sets = calls.filter((c) => c.tableId === "sets");
      expect(sets[0].data).toMatchObject({ load_kg: 100, reps: 5 });
      expect(sets[0].data?.notes).toBeUndefined();
      expect(sets[0].data?.video_file_id).toBeUndefined();
      expect(sets[1].data).toMatchObject({ load_kg: 102.5 });
      expect("notes" in (sets[1].data ?? {})).toBe(false);
      expect("video_file_id" in (sets[1].data ?? {})).toBe(false);
      expect(sets[2].data?.notes).toBeNull();
      // Detaching a clip is removal, and goes.
      expect(sets[3].data).toEqual({ video_file_id: null, video_poster_id: null });

      expect(calls.some((c) => c.tableId === "bodyweight_entries")).toBe(false);
      expect(results.filter((r) => typeof r === "string")).toEqual([
        "threw health-consent-required",
        "threw health-consent-required",
        "threw health-consent-required",
      ]);
    });

    it("refuses with a 400, which the offline queue keeps as evidence rather than retrying forever", async () => {
      const { base } = recorder();
      const error = await recordBodyweight(behind(base, closed), A, { weightKg: 90, measuredOn: "2026-12-02" }).catch((e) => e);
      expect(error).toBeInstanceOf(HealthConsentRequiredError);
      expect(error.code).toBe(400);
      expect(error.feature).toBe("bodyweight");
    });

    it("refuses a clip that is only being attached, so the queue can discard its file, and trims one that rides with a correction", async () => {
      const { base, calls } = recorder();
      const deps = behind(base, closed);
      await expect(attachVideo(deps, A, { rowId: "s1", videoFileId: "clip1" })).rejects.toMatchObject({ message: "health-consent-required", code: 400 });
      await updateSet(deps, A, { rowId: "s1", loadKg: 100, reps: 5, rpe: null, isWarmup: false, failed: false, videoFileId: "clip1" });
      expect(calls).toHaveLength(1);
      expect("video_file_id" in (calls[0].data ?? {})).toBe(false);
      expect(calls[0].data).toMatchObject({ load_kg: 100 });
    });

    it("lets a gate that cannot tell (offline) throw, so the queue retries", async () => {
      const { base, calls } = recorder();
      const offline = { allowed: async () => { throw new Error("Failed to fetch"); } };
      await expect(updateSet(behind(base, offline), A, { rowId: "s1", loadKg: 100, reps: 5, rpe: null, isWarmup: false, failed: false, notes: "x" })).rejects.toThrow("Failed to fetch");
      expect(calls).toEqual([]);
    });

    it("does not ask the gate for a write that carries no health data", async () => {
      const { base } = recorder();
      const asked = vi.fn(async () => false);
      await updateSet(behind(base, { allowed: asked }), A, { rowId: "s1", loadKg: 100, reps: 5, rpe: null, isWarmup: false, failed: false });
      await finishSession(behind(base, { allowed: asked }), A, { sessionId: "ses1", setCount: 1, tonnageKg: 100 });
      expect(asked).not.toHaveBeenCalled();
    });
  });
});


describe("sick-day notes and the athlete's replies (Joey, 8 Dec 2026)", () => {
  const call = (deps: WriteDeps, note: string | null) =>
    callInSick(deps, A, { sickId: "sk-aaaaaaaaaaaaaaaaaaaa", startsOn: "2026-12-02", endsOn: "2026-12-03", note });
  const reply = (deps: WriteDeps, actor = A) =>
    postComment(deps, actor, { athleteId: "athlete_a", setId: "s1", body: "Felt fine", clientCommentId: "cc1" });

  it("flag off or consent held: the call-in carries its note and the reply is written", async () => {
    for (const gate of [null, open]) {
      const { base, calls } = recorder();
      const deps = gate ? behind(base, gate) : base;
      await call(deps, "Flu, back Thursday");
      await reply(deps);
      expect(calls[0].data).toMatchObject({ athlete_id: "athlete_a", starts_on: "2026-12-02", note: "Flu, back Thursday" });
      expect(calls[1]).toMatchObject({ op: "create", tableId: "set_comments" });
    }
  });

  it("consent not held: the call-in is written without its note, so the coach still learns the athlete is out", async () => {
    const { base, calls } = recorder();
    await call(behind(base, closed), "Flu, back Thursday");
    expect(calls).toHaveLength(1);
    expect(calls[0].data).toMatchObject({ athlete_id: "athlete_a", starts_on: "2026-12-02", ends_on: "2026-12-03" });
    expect("note" in (calls[0].data ?? {})).toBe(false);
  });

  it("consent not held: a call-in with no note does not ask the gate", async () => {
    const { base } = recorder();
    const asked = vi.fn(async () => false);
    await call(behind(base, { allowed: asked }), null);
    expect(asked).not.toHaveBeenCalled();
  });

  it("consent not held: the athlete's own reply is refused with a 400, kept by the queue as evidence", async () => {
    const { base, calls } = recorder();
    const error = await reply(behind(base, closed)).catch((e) => e);
    expect(error).toBeInstanceOf(HealthConsentRequiredError);
    expect(error).toMatchObject({ code: 400, feature: "replies" });
    expect(calls).toEqual([]);
  });

  it("a coach's comment is never gated, and the gate is not even asked", async () => {
    const { base, calls } = recorder();
    const asked = vi.fn(async () => false);
    await reply(behind(base, { allowed: asked }), { userId: "coach_c" });
    expect(asked).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });
});
