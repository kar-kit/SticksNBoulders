import { HealthWorld } from "./health-test-kit";
import { enforceFile, enforceRow } from "./health-gate-fn";
import { pruneHeldHealth } from "./health-prune";
import { planHealthSync, syncHealthVisibility } from "./health-sync";
import { bodyweightPermissions, commentPermissions, videoPermissions } from "./policy";
import { isAuthentic } from "./provenance";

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

describe("finding 2: the sync does not launder forged rows", () => {
  const forgedWeighIn = (w: HealthWorld) => {
    const forged = w.addWeighIn("20261207", 55);
    // Stamped for someone else, naming A, readable by A's circle.
    forged.$permissions = [...bodyweightPermissions({ athleteId: "attacker_b" }), `read("team:circle_${A}")`];
    forged.athlete_id = A;
    return forged;
  };
  it("a forged weigh-in naming A and stamped for B is not re-stamped to A's update role by A's withhold sync", async () => {
    const w = new HealthWorld(A, C);
    const forged = forgedWeighIn(w);
    expect(isAuthentic("bodyweight_entries", forged)).toBe(false);
    await syncHealthVisibility(w.store, A); // never agreed: withhold
    const after = w.get("bodyweight_entries", forged.$id as string)!;
    expect(after.$permissions).not.toContain(`update("user:${A}")`);
    expect(isAuthentic("bodyweight_entries", after)).toBe(false);
  });
  it("a forged weigh-in is not revealed by A's re-grant sync, and a lawful one beside it is", async () => {
    const w = new HealthWorld(A, C);
    const forged = forgedWeighIn(w);
    forged.$permissions = bodyweightPermissions({ athleteId: "attacker_b" }); // as it sits after a withhold: no circle read
    const lawful = w.addWeighIn("20261208", 80);
    w.consent("health", true);
    w.consent("health", false);
    await syncHealthVisibility(w.store, A);
    w.consent("health", true);
    const result = await syncHealthVisibility(w.store, A);
    expect(result.failures).toBe(0);
    expect(w.get("bodyweight_entries", forged.$id as string)!.$permissions).not.toContain(`update("user:${A}")`);
    expect(w.coachSees("bodyweight_entries").map((r) => r.$id)).toEqual([lawful.$id]);
  });
  it("a forged reply (author A, stamped for B) is neither withheld into A's name nor revealed on re-grant", async () => {
    const w = new HealthWorld(A, C);
    const forged = w.addComment("fc1", { body: "I hate my coach", author_id: A });
    forged.$permissions = commentPermissions({ athleteId: A, authorId: "attacker_b" });
    expect(isAuthentic("set_comments", forged)).toBe(false);
    w.consent("health", true);
    w.consent("health", false);
    await syncHealthVisibility(w.store, A);
    w.consent("health", true);
    await syncHealthVisibility(w.store, A);
    // Not the athlete's data, so the sync leaves its stamp exactly as it was
    // (validate-row deletes a forgery; the sync must not vouch for it).
    const after = w.get("set_comments", "fc1")!;
    expect(after.$permissions).toEqual(commentPermissions({ athleteId: A, authorId: "attacker_b" }));
    expect(isAuthentic("set_comments", after)).toBe(false);
  });
  it("the dry run agrees with the run: forged rows are not counted", async () => {
    const w = new HealthWorld(A, C);
    forgedWeighIn(w);
    w.addWeighIn("20261208", 80);
    w.addComment("fc2", { author_id: A, $permissions: commentPermissions({ athleteId: A, authorId: "attacker_b" }) });
    w.addComment("ok2");
    const plan = await planHealthSync(w.store, A);
    const run = await syncHealthVisibility(w.store, A);
    expect(plan).toMatchObject({ bodyweight: 1, comments: 1 });
    expect(run).toMatchObject({ bodyweight: plan.bodyweight, comments: plan.comments });
  });
});

describe("finding 3: a proxy or poster named on its own is withheld with its pointer", () => {
  it("the Function: a set update carrying only video_proxy_id withholds the proxy file", async () => {
    const w = new HealthWorld(A, C);
    w.addClip("c9");
    const row = w.addSet("s9", { video_proxy_id: "c9_proxy" });
    expect(w.fileReadableBy("set_video_proxies", "c9_proxy", C)).toBe(true);
    const out = await enforceRow(w.port, "sets", row, "update");
    expect(out).toMatchObject({ action: "hold-fields", done: true });
    expect(w.coachSees("sets")[0].video_proxy_id ?? null).toBeNull();
    expect(w.fileReadableBy("set_video_proxies", "c9_proxy", C)).toBe(false);
    expect(w.fileReadableBy("set_video_proxies", "c9_proxy", A)).toBe(true);
    // The clip and the poster were not named, so they are not this row's to touch.
    expect(w.fileReadableBy("set_videos", "c9", C)).toBe(true);
  });
  it("the sync: a set with only video_poster_id has the poster withheld, and a re-grant brings it back", async () => {
    const w = new HealthWorld(A, C);
    w.addClip("c8");
    w.addSet("s8", { video_poster_id: "c8_poster" });
    await syncHealthVisibility(w.store, A);
    expect(w.fileReadableBy("set_video_posters", "c8_poster", C)).toBe(false);
    w.consent("health", true);
    expect(await syncHealthVisibility(w.store, A)).toMatchObject({ complete: true, failures: 0 });
    expect(w.fileReadableBy("set_video_posters", "c8_poster", C)).toBe(true);
    expect(w.get("sets", "s8")!.video_poster_id).toBe("c8_poster");
  });
  it("a pointer at somebody else's proxy file leaves that file alone", async () => {
    const w = new HealthWorld(A, C);
    w.addClip("victim", true, "victim_v");
    w.addSet("evil", { video_proxy_id: "victim_proxy" });
    const before = JSON.stringify(w.files.get("set_video_proxies/victim_proxy"));
    await syncHealthVisibility(w.store, A);
    expect(JSON.stringify(w.files.get("set_video_proxies/victim_proxy"))).toBe(before);
  });
});

describe("finding 4: the bucket scans are bounded and cheaper", () => {
  function bigBuckets(w: HealthWorld, n: number) {
    // n clips for other athletes, then one of A's own at the end of the id order.
    for (let i = 0; i < n; i += 1) {
      const id = `a${String(i).padStart(5, "0")}`;
      w.files.set(`set_videos/${id}`, { bucketId: "set_videos", $id: id, $permissions: videoPermissions({ athleteId: `other_${i}` }) });
    }
    w.files.set("set_videos/zz_mine", { bucketId: "set_videos", $id: "zz_mine", $permissions: videoPermissions({ athleteId: A }) });
  }
  const countingStore = (w: HealthWorld) => {
    let calls = 0;
    const inner = w.store.filesPage;
    return { store: { ...w.store, filesPage: async (...a: Parameters<typeof inner>) => ((calls += 1), inner(...a)) }, calls: () => calls };
  };

  it("reads 100 files per list call, not 50", async () => {
    const w = new HealthWorld(A, C);
    bigBuckets(w, 500);
    const { store, calls } = countingStore(w);
    await syncHealthVisibility(store, A); // never agreed: withhold
    // 501 files in one bucket = 6 calls (the last, partial page ends it); two empty buckets = 1 call each.
    expect(calls()).toBe(6 + 2);
    expect(w.fileReadableBy("set_videos", "zz_mine", C)).toBe(false);
  });
  it("a request stops at its ceiling, says so, and the operator's unbounded run finishes the job", async () => {
    const w = new HealthWorld(A, C);
    bigBuckets(w, 500);
    const { store, calls } = countingStore(w);
    const limited = await syncHealthVisibility(store, A, { maxFilePages: 3 });
    expect(calls()).toBe(3);
    expect(limited.filesLimited).toBe(true);
    expect(w.fileReadableBy("set_videos", "zz_mine", C)).toBe(true); // beyond the ceiling: not reached
    const full = await syncHealthVisibility(w.store, A);
    expect(full.filesLimited).toBe(false);
    expect(w.fileReadableBy("set_videos", "zz_mine", C)).toBe(false);
  });
  it("the prune's file scan has the same ceiling, and never claims the files it did not reach", async () => {
    const w = new HealthWorld(A, C);
    bigBuckets(w, 500);
    w.consentAt("health", true, "2026-01-01T00:00:00.000Z");
    w.consentAt("health", false, "2026-02-01T00:00:00.000Z");
    w.files.get("set_videos/zz_mine")!.$permissions = ['read("user:' + A + '")', 'delete("user:' + A + '")'];
    const limited = await pruneHeldHealth(w.store, A, { now: new Date("2026-12-08T00:00:00Z"), maxFilePages: 2 });
    expect(limited).toMatchObject({ filesLimited: true, files: 0 });
    expect(w.files.has("set_videos/zz_mine")).toBe(true);
    const full = await pruneHeldHealth(w.store, A, { now: new Date("2026-12-08T00:00:00Z") });
    expect(full).toMatchObject({ filesLimited: false, files: 1 });
    expect(w.files.has("set_videos/zz_mine")).toBe(false);
  });
});

describe("L6: two clocks, so a creation near a withdrawal is withheld, not deleted", () => {
  const withdrew = "2026-12-05T12:00:00.000Z";
  const at = (offsetMs: number) => new Date(Date.parse(withdrew) + offsetMs).toISOString();
  async function verdict(createdAt: string) {
    const w = new HealthWorld(A, C);
    w.consentAt("health", true, "2026-12-01T00:00:00.000Z");
    w.consentAt("health", false, withdrew);
    const row = w.addWeighIn("20261205", 80);
    row.$createdAt = createdAt;
    return (await enforceRow(w.port, "bodyweight_entries", row, "create")).action;
  }
  it("a weigh-in created 4 minutes after the withdrawal row is withheld (the host clock may run behind)", async () => {
    expect(await verdict(at(4 * 60_000))).toBe("withhold-row");
  });
  it("one created 6 minutes after is removed, and so is one a day after", async () => {
    expect(await verdict(at(6 * 60_000))).toBe("remove-row");
    expect(await verdict(at(24 * 3_600_000))).toBe("remove-row");
  });
  it("one created 4 minutes before the withdrawal row is withheld, as before", async () => {
    expect(await verdict(at(-4 * 60_000))).toBe("withhold-row");
  });
});

describe("item 10: the prune's dry run reports how long never-agreed data has been hidden", () => {
  it("reports the oldest hold's held_at, or a withheld row's last update, as the floor of its age", async () => {
    const w = new HealthWorld(A, C);
    w.addSet("s1", { notes: "knee" });
    await syncHealthVisibility(w.store, A); // never agreed: held, at the world's clock (2026-12-02)
    const wb = w.addWeighIn("20261101", 80);
    wb.$permissions = bodyweightPermissions({ athleteId: A }).filter((p) => !p.includes("team:"));
    wb.$updatedAt = "2026-11-05T00:00:00.000Z";
    const result = await pruneHeldHealth(w.store, A, { now: new Date("2026-12-08T00:00:00Z"), dryRun: true, countKept: true });
    expect(result).toMatchObject({ kept: true, oldestKeptAt: "2026-11-05T00:00:00.000Z" });
    expect(result.keptItems).toBeGreaterThanOrEqual(2);
    // Nothing deleted, and nothing reported when nothing is kept or the caller did not ask.
    expect(w.log.filter((l) => l.startsWith("delete"))).toEqual([]);
    expect((await pruneHeldHealth(w.store, A, { now: new Date("2026-12-08T00:00:00Z"), dryRun: true })).oldestKeptAt).toBeNull();
  });
});
