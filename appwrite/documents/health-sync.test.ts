import { HealthWorld } from "./health-test-kit";
import { syncHealthVisibility } from "./health-sync";
import { bodyweightPermissions, videoPermissions } from "./policy";

/**
 * The withdrawal and re-grant sync (docs/health-consent-gate.md), against an
 * in-memory Appwrite that answers "what can this coach read?" by the stamps,
 * which is what a coach who skips the app gets.
 */

const A = "athlete_a";
const C = "coach_c";

function world() {
  const w = new HealthWorld(A, C);
  w.addSet("s1", { notes: "Left knee twinged", video_file_id: "clip1", video_poster_id: "clip1_poster", video_proxy_id: "clip1_proxy" });
  w.addSet("s2", { notes: "Felt heavy" });
  w.addSet("s3");
  w.addSession("ses1", { notes: "Slept badly" });
  w.addWeighIn("20261201", 90.2);
  w.addWeighIn("20261202", 90.0);
  w.addClip("clip1");
  return w;
}

describe("withdrawing the health consent", () => {
  it("takes bodyweight, notes and clips out of the coach's reach, and deletes nothing", async () => {
    const w = world();
    w.consent("health", true);
    w.consent("health", false);
    const before = JSON.stringify(w.tables);

    const result = await syncHealthVisibility(w.store, A);

    expect(result).toMatchObject({ direction: "withhold", consentHeld: false, complete: true, bodyweight: 2, holds: 3, failures: 0 });
    // What the coach gets by asking Appwrite directly:
    expect(w.coachSees("bodyweight_entries")).toEqual([]);
    expect(w.coachSees("sets").map((r) => r.$id).sort()).toEqual(["s1", "s2", "s3"]);
    for (const set of w.coachSees("sets")) {
      expect(set.notes ?? null).toBeNull();
      expect(set.video_file_id ?? null).toBeNull();
      expect(set.video_poster_id ?? null).toBeNull();
      expect(set.video_proxy_id ?? null).toBeNull();
    }
    expect(w.coachSees("sessions")[0].notes ?? null).toBeNull();
    expect(w.coachSees("health_holds")).toEqual([]);
    // The clip, its poster and its proxy: a coach with the file id in hand still cannot read them.
    for (const [bucket, id] of [["set_videos", "clip1"], ["set_video_posters", "clip1_poster"], ["set_video_proxies", "clip1_proxy"]] as const) {
      expect(w.fileReadableBy(bucket, id, C), `${bucket}/${id}`).toBe(false);
      expect(w.fileReadableBy(bucket, id, A), `${bucket}/${id} for the athlete`).toBe(true);
    }
    // Load and reps are not health data: the coach keeps them.
    expect(w.coachSees("sets").find((r) => r.$id === "s1")).toMatchObject({ load_kg: 100, reps: 5 });
    // Nothing was deleted: the athlete reads every weigh-in and every held value.
    expect(w.seenBy(A, "bodyweight_entries")).toHaveLength(2);
    const holds = w.seenBy(A, "health_holds");
    expect(holds.map((h) => h.$id).sort()).toEqual(["s1", "s2", "ses1"]);
    expect(holds.find((h) => h.$id === "s1")).toMatchObject({ notes: "Left knee twinged", video_file_id: "clip1", source_table: "sets" });
    expect(w.log.some((l) => l.startsWith("delete"))).toBe(false);
    expect(JSON.stringify(w.tables)).not.toBe(before);
  });

  it("is idempotent: a second run changes nothing", async () => {
    const w = world();
    await syncHealthVisibility(w.store, A);
    const after = JSON.stringify([w.tables, [...w.files.values()]]);
    const again = await syncHealthVisibility(w.store, A);
    expect(again).toMatchObject({ complete: true, bodyweight: 0, holds: 0 });
    expect(JSON.stringify([w.tables, [...w.files.values()]])).toBe(after);
  });

  it("treats an account that never agreed the same as one that withdrew", async () => {
    const w = world();
    const result = await syncHealthVisibility(w.store, A);
    expect(result.direction).toBe("withhold");
    expect(w.coachSees("bodyweight_entries")).toEqual([]);
  });

  it("treats a grant to older wording as not held", async () => {
    const w = world();
    w.consent("health", true, "2020-01-01");
    expect((await syncHealthVisibility(w.store, A)).consentHeld).toBe(false);
    expect(w.coachSees("bodyweight_entries")).toEqual([]);
  });

  it("stops at the budget and says it is not finished; a second call finishes", async () => {
    const w = world();
    const first = await syncHealthVisibility(w.store, A, { budget: 2 });
    expect(first.complete).toBe(false);
    const second = await syncHealthVisibility(w.store, A, { budget: 50 });
    expect(second.complete).toBe(true);
    expect(w.coachSees("bodyweight_entries")).toEqual([]);
    expect(w.seenBy(A, "health_holds")).toHaveLength(3);
  });

  it("keeps the pointer when the clip could not be re-stamped, so the next run retries it", async () => {
    const w = world();
    w.failNext.add("setFilePermissions");
    const first = await syncHealthVisibility(w.store, A);
    expect(first.complete).toBe(false);
    expect(first.failures).toBeGreaterThan(0);
    expect(w.get("sets", "s1")?.video_file_id).toBe("clip1");
    const second = await syncHealthVisibility(w.store, A);
    expect(second.complete).toBe(true);
    expect(w.get("sets", "s1")?.video_file_id ?? null).toBeNull();
    expect(w.fileReadableBy("set_videos", "clip1", C)).toBe(false);
  });

  it("never clears a row it could not hold first", async () => {
    const w = world();
    w.failNext.add("createRow");
    const result = await syncHealthVisibility(w.store, A);
    expect(result.complete).toBe(false);
    // Whichever row lost its hold still has its note; none lost it without one.
    for (const set of ["s1", "s2"]) {
      const row = w.get("sets", set)!;
      const held = w.get("health_holds", set);
      expect(Boolean(row.notes) || Boolean(held), set).toBe(true);
    }
  });

  it("does not touch another athlete's rows", async () => {
    const w = world();
    w.addSet("b1", { athlete_id: "athlete_b", notes: "B's note" });
    await syncHealthVisibility(w.store, A);
    expect(w.get("sets", "b1")?.notes).toBe("B's note");
  });
});

describe("giving the consent back", () => {
  async function withdrawn() {
    const w = world();
    w.consent("health", true);
    w.consent("health", false);
    await syncHealthVisibility(w.store, A);
    return w;
  }

  it("puts everything back where it was, and the coach reads it again", async () => {
    const w = await withdrawn();
    w.consent("health", true);
    const result = await syncHealthVisibility(w.store, A);

    expect(result).toMatchObject({ direction: "restore", consentHeld: true, complete: true, failures: 0 });
    expect(w.get("sets", "s1")).toMatchObject({ notes: "Left knee twinged", video_file_id: "clip1", video_poster_id: "clip1_poster", video_proxy_id: "clip1_proxy" });
    expect(w.get("sets", "s2")?.notes).toBe("Felt heavy");
    expect(w.get("sessions", "ses1")?.notes).toBe("Slept badly");
    expect(w.coachSees("bodyweight_entries")).toHaveLength(2);
    expect(w.fileReadableBy("set_videos", "clip1", C)).toBe(true);
    expect(w.fileReadableBy("set_video_posters", "clip1_poster", C)).toBe(true);
    expect(w.fileReadableBy("set_video_proxies", "clip1_proxy", C)).toBe(true);
    expect(w.tables.health_holds ?? []).toEqual([]);
    // Back to exactly the stamps the policy gives.
    expect(w.get("bodyweight_entries", `${A}_20261201`)?.$permissions).toEqual(bodyweightPermissions({ athleteId: A }));
    expect(w.files.get("set_videos/clip1")?.$permissions).toEqual(videoPermissions({ athleteId: A }));
  });

  it("never overwrites a value the row has now, and keeps the hold instead of dropping it", async () => {
    const w = await withdrawn();
    w.get("sets", "s2")!.notes = "Typed after consent came back";
    w.consent("health", true);
    const result = await syncHealthVisibility(w.store, A);
    expect(result.kept).toBe(1);
    expect(w.get("sets", "s2")?.notes).toBe("Typed after consent came back");
    expect(w.get("health_holds", "s2")?.notes).toBe("Felt heavy");
    // The other rows were restored regardless.
    expect(w.get("sets", "s1")?.notes).toBe("Left knee twinged");
  });

  it("drops the hold of a row the athlete deleted while it was held, and leaves its clip to the orphan sweep", async () => {
    const w = await withdrawn();
    w.tables.sets = w.tables.sets.filter((r) => r.$id !== "s1");
    w.consent("health", true);
    const result = await syncHealthVisibility(w.store, A);
    expect(result.orphans).toBe(1);
    expect(w.get("health_holds", "s1")).toBeUndefined();
    expect(w.files.has("set_videos/clip1")).toBe(true);
    expect(w.log.some((l) => l.startsWith("delete file"))).toBe(false);
  });

  it("follows the latest consent row when it changed mid-run", async () => {
    const w = world();
    w.consent("health", true);
    w.consent("health", false);
    const original = w.store.consentState;
    let calls = 0;
    w.store.consentState = async (id) => {
      calls += 1;
      // The second read, taken after the withdrawal pass, sees a re-grant.
      if (calls === 2) w.consent("health", true);
      return original(id);
    };
    const result = await syncHealthVisibility(w.store, A);
    expect(result.direction).toBe("restore");
    expect(w.coachSees("bodyweight_entries")).toHaveLength(2);
    expect(w.get("sets", "s1")?.notes).toBe("Left knee twinged");
  });
});

describe("planHealthSync, the dry run", () => {
  it("counts what a withdrawal would change and writes nothing", async () => {
    const { planHealthSync } = await import("./health-sync");
    const w = world();
    // Tables a read happens to create empty are not a change.
    const snapshot = () => JSON.stringify([Object.entries(w.tables).filter(([, rows]) => rows.length > 0), [...w.files.values()]]);
    const before = snapshot();
    expect(await planHealthSync(w.store, A)).toEqual({ athleteId: A, consentHeld: false, bodyweight: 2, rows: 3, orphanHolds: 0 });
    expect(snapshot()).toBe(before);
    expect(w.log).toEqual([]);
  });

  it("agrees with the real run", async () => {
    const { planHealthSync } = await import("./health-sync");
    const w = world();
    const plan = await planHealthSync(w.store, A);
    const run = await syncHealthVisibility(w.store, A);
    expect([plan.bodyweight, plan.rows]).toEqual([run.bodyweight, run.holds]);
    w.consent("health", true);
    const back = await planHealthSync(w.store, A);
    const restored = await syncHealthVisibility(w.store, A);
    expect([back.bodyweight, back.rows]).toEqual([restored.bodyweight, restored.holds]);
  });
});
