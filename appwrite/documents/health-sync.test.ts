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

  it("joins two different notes when they fit, and drops neither", async () => {
    const w = await withdrawn();
    w.get("sets", "s2")!.notes = "Typed after consent came back";
    w.consent("health", true);
    const result = await syncHealthVisibility(w.store, A);
    expect(result.kept).toBe(0);
    expect(w.get("sets", "s2")?.notes).toBe("Typed after consent came back\n\nFelt heavy");
    expect(w.get("health_holds", "s2")).toBeUndefined();
    expect(w.get("sets", "s1")?.notes).toBe("Left knee twinged");
  });

  it("never overwrites a different clip pointer, and keeps the hold instead of dropping it", async () => {
    const w = await withdrawn();
    w.addClip("clip2");
    w.get("sets", "s1")!.video_file_id = "clip2";
    w.consent("health", true);
    const result = await syncHealthVisibility(w.store, A);
    expect(result.kept).toBe(1);
    expect(w.get("sets", "s1")?.video_file_id).toBe("clip2");
    expect(w.get("health_holds", "s1")).toMatchObject({ video_file_id: "clip1", notes: "Left knee twinged" });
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
    expect(await planHealthSync(w.store, A)).toEqual({ athleteId: A, consentHeld: false, bodyweight: 2, comments: 0, rows: 3, orphanHolds: 0, files: 3 });
    expect(snapshot()).toBe(before);
    expect(w.log).toEqual([]);
  });

  it("agrees with the real run", async () => {
    const { planHealthSync } = await import("./health-sync");
    const w = world();
    const plan = await planHealthSync(w.store, A);
    const run = await syncHealthVisibility(w.store, A);
    expect([plan.bodyweight, plan.rows, plan.files]).toEqual([run.bodyweight, run.holds, run.files]);
    w.consent("health", true);
    const back = await planHealthSync(w.store, A);
    const restored = await syncHealthVisibility(w.store, A);
    expect([back.bodyweight, back.rows, back.files]).toEqual([restored.bodyweight, restored.holds, restored.files]);
  });
});


describe("fail closed: a value never stays visible and is never lost", () => {
  it("withdraw, re-grant that leaves a hold behind, edit, withdraw again: the coach sees nothing and both values are kept", async () => {
    const w = world();
    w.consent("health", true);
    w.consent("health", false);
    await syncHealthVisibility(w.store, A);
    expect(w.get("health_holds", "s1")).toMatchObject({ video_file_id: "clip1" });

    // Re-grant, but the restore does not finish: a different clip is attached first.
    w.addClip("clip2");
    w.get("sets", "s1")!.video_file_id = "clip2";
    w.get("sets", "s1")!.notes = "Typed after the re-grant";
    w.consent("health", true);
    const partial = await syncHealthVisibility(w.store, A);
    expect(partial.kept).toBe(1); // the held clip could not go back over clip2
    expect(w.coachSees("sets").find((r) => r.$id === "s1")?.notes).toBeTruthy(); // visible while consent is held: that is correct

    // Withdraw again. The row's values differ from the hold already waiting.
    w.consent("health", false);
    const second = await syncHealthVisibility(w.store, A);
    expect(second).toMatchObject({ direction: "withhold", complete: true, failures: 0 });

    const seen = w.coachSees("sets").find((r) => r.$id === "s1")!;
    expect(seen.notes ?? null).toBeNull();
    expect(seen.video_file_id ?? null).toBeNull();
    expect(w.fileReadableBy("set_videos", "clip2", C)).toBe(false);
    expect(w.fileReadableBy("set_videos", "clip1", C)).toBe(false);
    // Both generations are kept, readable by the athlete alone.
    const holds = w.seenBy(A, "health_holds").filter((h) => h.source_id === "s1");
    expect(holds).toHaveLength(2);
    expect(holds.map((h) => h.video_file_id).sort()).toEqual(["clip1", "clip2"]);
    expect(holds.some((h) => h.notes === "Typed after the re-grant")).toBe(true);
    expect(w.coachSees("health_holds")).toEqual([]);
    // Running it again changes nothing and makes no third hold.
    await syncHealthVisibility(w.store, A);
    expect(w.seenBy(A, "health_holds").filter((h) => h.source_id === "s1")).toHaveLength(2);
  });

  it("a row whose notes differ from an existing hold is held under a second id, not left visible", async () => {
    const w = world();
    await syncHealthVisibility(w.store, A);
    w.get("sets", "s2")!.notes = "Something else typed meanwhile";
    const again = await syncHealthVisibility(w.store, A);
    expect(again).toMatchObject({ complete: true, failures: 0 });
    expect(w.get("sets", "s2")?.notes ?? null).toBeNull();
    expect(w.seenBy(A, "health_holds").filter((h) => h.source_id === "s2").map((h) => h.notes).sort()).toEqual(["Felt heavy", "Something else typed meanwhile"]);
  });

  it("restore then a withdrawal that cleared the row in between: the hold is made again, nothing is lost", async () => {
    const w = world();
    w.consent("health", true);
    w.consent("health", false);
    await syncHealthVisibility(w.store, A);
    w.consent("health", true);
    // Just before the restore deletes the hold, a concurrent withdrawal has
    // reused it and cleared the row.
    w.before.set("deleteRow:health_holds", (id) => {
      if (id !== "s2") return false;
      w.get("sets", "s2")!.notes = null;
    });
    await syncHealthVisibility(w.store, A);
    const holds = w.seenBy(A, "health_holds").filter((h) => h.source_id === "s2");
    expect(holds.map((h) => h.notes)).toEqual(["Felt heavy"]);
  });

  it("withhold then a restore that deleted the hold in between: the hold is made again, nothing is lost", async () => {
    const w = world();
    // The restore deletes the hold between the withhold's hold and its clear.
    w.before.set("updateRow:sets", () => {
      delete w.tables.health_holds?.splice(0, w.tables.health_holds.length)[0];
    });
    await syncHealthVisibility(w.store, A);
    const held = w.seenBy(A, "health_holds").map((h) => h.source_id).sort();
    expect(held).toContain("s1");
    expect(held).toContain("s2");
    expect(w.coachSees("sets").every((r) => !r.notes)).toBe(true);
  });
});

describe("a hold id that belongs to another table's row", () => {
  it("is not taken for this row's hold: the value goes under a derived id and the row is cleared", async () => {
    const w = new HealthWorld(A, C);
    w.addSet("dup", { notes: "A set note" });
    // A session with the same id was held earlier: same hold id, different source.
    w.tables.health_holds = [{ $id: "dup", athlete_id: A, source_table: "sessions", source_id: "dup", notes: "A session note", held_at: "2026-12-01T00:00:00.000Z", $permissions: [`read("user:${A}")`] }];
    const result = await syncHealthVisibility(w.store, A);
    expect(result).toMatchObject({ complete: true, failures: 0 });
    expect(w.coachSees("sets").find((r) => r.$id === "dup")?.notes ?? null).toBeNull();
    const notes = w.seenBy(A, "health_holds").map((h) => h.notes).sort();
    expect(notes).toEqual(["A session note", "A set note"]);
  });
});

describe("paging", () => {
  it("a page of rows that cannot be moved does not stop the rest (more than 50 stuck)", async () => {
    const w = new HealthWorld(A, C);
    // 60 sets that will fail to hold, then 10 that can be.
    for (let i = 0; i < 60; i += 1) w.addSet(`a${String(i).padStart(3, "0")}`, { notes: `stuck ${i}` });
    for (let i = 0; i < 10; i += 1) w.addSet(`z${String(i).padStart(3, "0")}`, { notes: `fine ${i}` });
    const original = w.writer.createRow;
    w.writer.createRow = async (p) => {
      if (p.tableId === "health_holds" && String(p.rowId).startsWith("a")) throw Object.assign(new Error("boom"), { code: 500 });
      return original(p);
    };
    const result = await syncHealthVisibility(w.store, A, { budget: 500 });
    expect(result.complete).toBe(false);
    expect(result.failures).toBe(60);
    // Every later row was still moved and hidden.
    for (let i = 0; i < 10; i += 1) expect(w.get("sets", `z${String(i).padStart(3, "0")}`)?.notes ?? null).toBeNull();
    expect(w.seenBy(A, "health_holds")).toHaveLength(10);
  });

  it("more than 50 holds restore in one pass, with a stuck one among them", async () => {
    const w = new HealthWorld(A, C);
    for (let i = 0; i < 120; i += 1) w.addSet(`s${String(i).padStart(3, "0")}`, { notes: `n${i}` });
    await syncHealthVisibility(w.store, A, { budget: 1000 });
    expect(w.seenBy(A, "health_holds")).toHaveLength(120);
    w.addClip("clipx");
    w.get("sets", "s010")!.video_file_id = "clipx"; // will conflict with nothing; make one stuck instead
    w.get("sets", "s010")!.notes = null;
    w.get("health_holds", "s010")!.video_file_id = "clipY";
    w.get("sets", "s010")!.video_file_id = "clipZ";
    w.consent("health", true);
    const result = await syncHealthVisibility(w.store, A, { budget: 1000 });
    expect(result.kept).toBe(1);
    expect(w.seenBy(A, "health_holds").map((h) => h.$id)).toEqual(["s010"]);
    expect(w.get("sets", "s119")?.notes).toBe("n119");
  });

  it("walks the athlete's rows once, not once per page", async () => {
    const w = new HealthWorld(A, C);
    for (let i = 0; i < 160; i += 1) w.addSet(`s${String(i).padStart(3, "0")}`, { notes: `n${i}` });
    const cursors: Array<string | null> = [];
    const original = w.store.setsPage;
    w.store.setsPage = async (a, after, n) => (cursors.push(after), original(a, after, n));
    await syncHealthVisibility(w.store, A, { budget: 1000 });
    // 160 rows in pages of 50: four reads, each starting after the one before.
    expect(cursors).toEqual([null, "s049", "s099", "s149"]);
  });
});

describe("files nothing points at", () => {
  it("a clip and a poster that no set references are withheld too", async () => {
    const w = world();
    w.addClip("orphanclip"); // uploaded, never attached
    w.files.set("set_video_posters/lateposter", { bucketId: "set_video_posters", $id: "lateposter", $permissions: videoPermissions({ athleteId: A }) });
    await syncHealthVisibility(w.store, A);
    for (const [b, id] of [["set_videos", "orphanclip"], ["set_video_posters", "lateposter"], ["set_video_posters", "orphanclip_poster"]] as const) {
      expect(w.fileReadableBy(b, id, C), `${b}/${id}`).toBe(false);
      expect(w.fileReadableBy(b, id, A), `${b}/${id} athlete`).toBe(true);
    }
  });

  it("leaves another athlete's files alone", async () => {
    const w = world();
    w.files.set("set_videos/bclip", { bucketId: "set_videos", $id: "bclip", $permissions: videoPermissions({ athleteId: "athlete_b" }) });
    await syncHealthVisibility(w.store, A);
    expect(w.files.get("set_videos/bclip")?.$permissions).toEqual(videoPermissions({ athleteId: "athlete_b" }));
  });
});


describe("sick-day notes and the athlete's own replies", () => {
  function sickWorld() {
    const w = new HealthWorld(A, C);
    w.addSickDay("sick1", { note: "Flu, back Thursday" });
    w.addSickDay("sick2"); // a call-in with no note: nothing to hold
    w.addComment("reply1", { body: "Knee felt fine" });
    w.addComment("coach1", { author_id: C, body: "Drive the knee out" });
    return w;
  }

  it("withdrawing holds the note and leaves the call-in visible; hides the athlete's reply and leaves the coach's comment", async () => {
    const w = sickWorld();
    const result = await syncHealthVisibility(w.store, A);
    expect(result).toMatchObject({ complete: true, failures: 0, comments: 1, holds: 1 });
    const seen = w.coachSees("sick_days").map((r) => r.$id).sort();
    expect(seen).toEqual(["sick1", "sick2"]); // the call-in stays
    expect(w.coachSees("sick_days").find((r) => r.$id === "sick1")?.note ?? null).toBeNull();
    expect(w.get("health_holds", "sick1")).toMatchObject({ source_table: "sick_days", notes: "Flu, back Thursday" });
    expect(w.coachSees("set_comments").map((r) => r.$id)).toEqual(["coach1"]);
    expect(w.seenBy(A, "set_comments").map((r) => r.$id).sort()).toEqual(["coach1", "reply1"]);
    expect(w.log.some((l) => l.startsWith("delete"))).toBe(false);
  });

  it("re-granting puts the note and the reply back exactly as they were", async () => {
    const w = sickWorld();
    const stamp = JSON.stringify(w.get("set_comments", "reply1")!.$permissions);
    await syncHealthVisibility(w.store, A);
    w.consent("health", true);
    const result = await syncHealthVisibility(w.store, A);
    expect(result).toMatchObject({ direction: "restore", complete: true, failures: 0, comments: 1 });
    expect(w.get("sick_days", "sick1")?.note).toBe("Flu, back Thursday");
    expect(w.tables.health_holds ?? []).toEqual([]);
    expect(JSON.stringify(w.get("set_comments", "reply1")!.$permissions)).toBe(stamp);
    expect(w.coachSees("set_comments")).toHaveLength(2);
  });

  it("joins a different sick note typed meanwhile when both fit, and keeps the hold when they do not", async () => {
    const w = sickWorld();
    await syncHealthVisibility(w.store, A);
    w.get("sick_days", "sick1")!.note = "Better now";
    w.consent("health", true);
    await syncHealthVisibility(w.store, A);
    expect(w.get("sick_days", "sick1")?.note).toBe("Better now\n\nFlu, back Thursday");

    const w2 = sickWorld();
    await syncHealthVisibility(w2.store, A);
    w2.get("sick_days", "sick1")!.note = "x".repeat(190);
    w2.consent("health", true);
    const result = await syncHealthVisibility(w2.store, A);
    expect(result.kept).toBe(1);
    expect(w2.get("health_holds", "sick1")).toBeDefined();
  });
});

describe("re-granting restores files nothing points at (the mirror of the withdrawal's files pass)", () => {
  it("a clip uploaded and never attached, and a stray poster, are readable by the coach again", async () => {
    const w = new HealthWorld(A, C);
    w.addClip("orphanclip");
    w.files.set("set_video_posters/lateposter", { bucketId: "set_video_posters", $id: "lateposter", $permissions: videoPermissions({ athleteId: A }) });
    await syncHealthVisibility(w.store, A);
    expect(w.fileReadableBy("set_videos", "orphanclip", C)).toBe(false);
    w.consent("health", true);
    const result = await syncHealthVisibility(w.store, A);
    expect(result).toMatchObject({ complete: true, failures: 0 });
    for (const [b, id] of [["set_videos", "orphanclip"], ["set_video_posters", "lateposter"], ["set_video_posters", "orphanclip_poster"], ["set_video_proxies", "orphanclip_proxy"]] as const) {
      expect(w.fileReadableBy(b, id, C), `${b}/${id}`).toBe(true);
      expect(w.files.get(`${b}/${id}`)?.$permissions).toEqual(videoPermissions({ athleteId: A }));
    }
  });

  it("leaves another athlete's withheld file alone", async () => {
    const w = new HealthWorld(A, C);
    w.consent("health", true);
    w.files.set("set_videos/bclip", { bucketId: "set_videos", $id: "bclip", $permissions: ['read("user:athlete_b")', 'delete("user:athlete_b")'] });
    await syncHealthVisibility(w.store, A);
    expect(w.files.get("set_videos/bclip")?.$permissions).toEqual(['read("user:athlete_b")', 'delete("user:athlete_b")']);
  });
});

describe("a held note is never dropped for being part of a longer one", () => {
  it("joins instead of treating a substring as a duplicate", async () => {
    const w = new HealthWorld(A, C);
    w.addSet("s1", { notes: "knee" });
    await syncHealthVisibility(w.store, A);
    w.get("sets", "s1")!.notes = "knee hurt badly on the last set";
    w.consent("health", true);
    await syncHealthVisibility(w.store, A);
    expect(w.get("sets", "s1")?.notes).toBe("knee hurt badly on the last set\n\nknee");
  });

  it("still treats the very same note, or an already joined one, as done, so a retry does not join twice", async () => {
    const { hasNote } = await import("./health-sync");
    expect(hasNote("knee", "knee")).toBe(true);
    expect(hasNote("later\n\nknee", "knee")).toBe(true);
    expect(hasNote("knee hurt", "knee")).toBe(false);
  });
});

describe("a row that only carries a stale pointer", () => {
  it("a poster or proxy id left after the clip was detached is held and cleared too", async () => {
    const w = new HealthWorld(A, C);
    w.addSet("s1", { video_file_id: null, video_poster_id: "gone_poster", video_proxy_id: "gone_proxy" });
    const result = await syncHealthVisibility(w.store, A);
    expect(result).toMatchObject({ complete: true, holds: 1 });
    expect(w.coachSees("sets")[0].video_poster_id ?? null).toBeNull();
    expect(w.coachSees("sets")[0].video_proxy_id ?? null).toBeNull();
    expect(w.get("health_holds", "s1")).toMatchObject({ video_poster_id: "gone_poster", video_proxy_id: "gone_proxy" });
  });
});

describe("rows that do not prove their athlete wrote them", () => {
  it("a hold is not written for a forged row, and a restore does not write onto one", async () => {
    const w = new HealthWorld(A, C);
    w.addSet("forged", { notes: "B's words", $permissions: [`read("team:circle_${A}")`, `update("user:athlete_b")`, `delete("user:athlete_b")`] });
    await syncHealthVisibility(w.store, A);
    expect(w.get("health_holds", "forged")).toBeUndefined();
    expect(w.get("sets", "forged")?.notes).toBe("B's words");

    // A hold that names a row now owned by somebody else is kept, not restored.
    const w2 = new HealthWorld(A, C);
    w2.consent("health", true);
    w2.addSet("x1", { athlete_id: "athlete_b", $permissions: [`update("user:athlete_b")`] });
    w2.tables.health_holds = [{ $id: "x1", athlete_id: A, source_table: "sets", source_id: "x1", notes: "A's", held_at: "2026-12-01T00:00:00.000Z", $permissions: [`read("user:${A}")`] }];
    const result = await syncHealthVisibility(w2.store, A);
    expect(result.kept).toBe(1);
    expect(w2.get("sets", "x1")?.notes ?? null).toBeNull();
    expect(w2.get("health_holds", "x1")).toBeDefined();
  });
});
