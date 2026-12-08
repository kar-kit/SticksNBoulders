import { HealthWorld } from "./health-test-kit";
import { enforceFile, enforceRow } from "./health-gate-fn";
import { pruneHeldHealth } from "./health-prune";
import { syncHealthVisibility } from "./health-sync";
import { videoPermissions } from "./policy";

/**
 * Regression tests from the round-2 review of PR #153 (head 179ce4dd), with the
 * defective states the reviewer documented turned into the fixed ones. Each
 * block says which finding it is.
 */

const A = "athlete_a";
const C = "coach_a";

describe("finding 1: the runbook window, Function gate on and app flag still off", () => {
  it("deletes nothing for an account with no consent row, whatever it writes, and a later grant brings it all back", async () => {
    const w = new HealthWorld(A, C);
    const stamp = videoPermissions({ athleteId: A });

    // The flag-off app writes with no consent row and no gate. Each write
    // fires its event, and the Function (gate on) answers it.
    const weigh = w.addWeighIn("20261208", 80);
    weigh.$createdAt = "2026-12-08T10:00:00.000Z";
    w.addClip("clip1", false);
    const clip = { $id: "clip1", $createdAt: "2026-12-08T10:00:00.000Z", $permissions: stamp };
    w.addSet("s1", { notes: "left knee sore", video_file_id: "clip1", $createdAt: "2026-12-08T10:00:00.000Z" });
    w.addSession("ses1", { notes: "heavy day" });
    w.addSickDay("sd1", { note: "flu" });
    const reply = w.addComment("r1", { $createdAt: "2026-12-08T10:00:00.000Z" });

    const outcomes = [
      await enforceRow(w.port, "bodyweight_entries", weigh, "create"),
      await enforceFile(w.port, "set_videos", clip),
      await enforceRow(w.port, "sets", w.get("sets", "s1")!, "create"),
      await enforceRow(w.port, "sessions", w.get("sessions", "ses1")!, "create"),
      await enforceRow(w.port, "sick_days", w.get("sick_days", "sd1")!, "create"),
      await enforceRow(w.port, "set_comments", reply, "create"),
    ];
    for (const o of outcomes) expect(o.action).not.toMatch(/^remove-/);
    expect(w.log.filter((l) => l.startsWith("delete"))).toEqual([]);

    // Nothing is gone, and the coach cannot read it.
    expect(w.get("bodyweight_entries", weigh.$id as string)).toBeDefined();
    expect(w.files.has("set_videos/clip1")).toBe(true);
    expect(w.get("set_comments", "r1")).toBeDefined();
    expect(w.coachSees("bodyweight_entries")).toEqual([]);
    expect(w.coachSees("set_comments")).toEqual([]);
    expect(w.fileReadableBy("set_videos", "clip1", C)).toBe(false);
    expect(w.fileReadableBy("set_videos", "clip1", A)).toBe(true);
    // The athlete still has everything (the notes sit in holds).
    expect(w.seenBy(A, "bodyweight_entries")).toHaveLength(1);
    expect(w.seenBy(A, "health_holds").length).toBe(3);

    // The prune never deletes for an account with no consent row.
    const pruned = await pruneHeldHealth(w.store, A, { now: new Date("2027-06-01T00:00:00Z") });
    expect(pruned).toMatchObject({ kept: true, due: false });
    expect(w.log.filter((l) => l.startsWith("delete"))).toEqual([]);

    // Step 6: the flag goes on, the athlete agrees, the sync restores.
    w.consent("health", true);
    const synced = await syncHealthVisibility(w.store, A);
    expect(synced).toMatchObject({ complete: true, failures: 0 });
    expect(w.coachSees("bodyweight_entries")).toHaveLength(1);
    expect(w.fileReadableBy("set_videos", "clip1", C)).toBe(true);
    expect(w.get("sets", "s1")!.notes).toBe("left knee sore");
    expect(w.get("sick_days", "sd1")!.note).toBe("flu");
    expect(w.coachSees("set_comments")).toHaveLength(1);
  });

  it("an account with only a terms row (no health row) is treated the same", async () => {
    const w = new HealthWorld(A, C);
    w.consentAt("terms", true, "2026-12-01T00:00:00.000Z");
    const weigh = w.addWeighIn("20261208", 80);
    expect((await enforceRow(w.port, "bodyweight_entries", weigh, "create")).action).toBe("withhold-row");
    expect(w.get("bodyweight_entries", weigh.$id as string)).toBeDefined();
  });

  it("still removes a weigh-in, a reply and a clip created after the athlete's own withdrawal", async () => {
    const w = new HealthWorld(A, C);
    w.consentAt("health", true, "2026-12-01T00:00:00.000Z");
    w.consentAt("health", false, "2026-12-05T00:00:00.000Z");
    const late = w.addWeighIn("20261206", 81);
    late.$createdAt = "2026-12-06T00:00:00.000Z";
    const reply = w.addComment("r2", { $createdAt: "2026-12-06T00:00:00.000Z" });
    w.addClip("late", false);
    expect((await enforceRow(w.port, "bodyweight_entries", late, "create")).action).toBe("remove-row");
    expect((await enforceRow(w.port, "set_comments", reply, "create")).action).toBe("remove-row");
    expect((await enforceFile(w.port, "set_videos", { $id: "late", $createdAt: "2026-12-06T00:00:00.000Z", $permissions: videoPermissions({ athleteId: A }) })).action).toBe("remove-file");
  });
});
