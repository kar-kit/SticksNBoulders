import { HealthWorld } from "./health-test-kit";
import { HOLD_DAYS, pruneHeldHealth, type HealthPruneStore } from "./health-prune";
import { syncHealthVisibility } from "./health-sync";
import { bodyweightPermissions, videoPermissions } from "./policy";

/**
 * The hold limit (docs/health-consent-gate.md): what is held is deleted 90
 * days after the withdrawal, or at once when the athlete asks, and never while
 * the consent is held. Against the in-memory Appwrite, so "gone" means gone
 * from what the athlete can read, and "the coach still sees nothing" is checked
 * by the stamps.
 */

const A = "athlete_a";
const C = "coach_c";
const NOW = new Date("2026-12-05T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

/** An athlete with held data: withdrew `days` ago, and the sync has run. */
async function heldWorld(days: number) {
  const w = new HealthWorld(A, C);
  w.addSet("s1", { notes: "Left knee twinged", video_file_id: "clip1", video_poster_id: "clip1_poster", video_proxy_id: "clip1_proxy" });
  w.addSet("s2", { notes: "Felt heavy" });
  w.addSet("s3");
  w.addSession("ses1", { notes: "Slept badly" });
  w.addWeighIn("20261201", 90.2);
  w.addWeighIn("20261202", 90.0);
  w.addClip("clip1");
  w.consentAt("health", true, daysAgo(days + 30));
  w.consentAt("health", false, daysAgo(days));
  await syncHealthVisibility(w.store, A);
  expect(w.seenBy(A, "health_holds")).toHaveLength(3);
  return w;
}

describe("the 90 days", () => {
  it("is 90", () => {
    expect(HOLD_DAYS).toBe(90);
  });

  it("deletes nothing before the withdrawal is 90 days old", async () => {
    const w = await heldWorld(89);
    const result = await pruneHeldHealth(w.store, A, { now: NOW });
    expect(result).toMatchObject({ due: false, holds: 0, bodyweight: 0, files: 0, complete: true, refused: null });
    expect(w.seenBy(A, "health_holds")).toHaveLength(3);
    expect(w.seenBy(A, "bodyweight_entries")).toHaveLength(2);
    expect(w.fileReadableBy("set_videos", "clip1", A)).toBe(true);
    expect(w.log.some((l) => l.startsWith("delete"))).toBe(false);
  });

  it("deletes the holds, the weigh-ins and the clip, poster and proxy once it is 90 days old", async () => {
    const w = await heldWorld(90);
    const result = await pruneHeldHealth(w.store, A, { now: NOW });
    expect(result).toMatchObject({ due: true, holds: 3, bodyweight: 2, files: 3, failures: 0, complete: true, kept: false });
    expect(w.seenBy(A, "health_holds")).toEqual([]);
    expect(w.seenBy(A, "bodyweight_entries")).toEqual([]);
    for (const key of ["set_videos/clip1", "set_video_posters/clip1_poster", "set_video_proxies/clip1_proxy"]) expect(w.files.has(key), key).toBe(false);
    // The sets and the session stay: only their health columns were ever held.
    expect(w.get("sets", "s1")).toMatchObject({ load_kg: 100, reps: 5 });
    expect(w.get("sessions", "ses1")).toBeDefined();
    // The coach saw nothing before and sees nothing after.
    expect(w.coachSees("health_holds")).toEqual([]);
    expect(w.coachSees("bodyweight_entries")).toEqual([]);
  });

  it("dates the clock from the withdrawal, not from when each item was held", async () => {
    const w = await heldWorld(100);
    // A note held late (a stale tab wrote it yesterday): the athlete withdrew 100 days ago, so it is due too.
    w.addSet("s9", { notes: "Late note" });
    await syncHealthVisibility(w.store, A);
    const hold = w.get("health_holds", "s9");
    expect(hold).toBeDefined();
    hold!.held_at = daysAgo(1);
    const result = await pruneHeldHealth(w.store, A, { now: NOW });
    expect(result.holds).toBe(4);
    expect(w.seenBy(A, "health_holds")).toEqual([]);
  });

  it("uses the latest withdrawal: a re-grant and a new withdrawal restart it", async () => {
    const w = await heldWorld(120);
    w.consentAt("health", true, daysAgo(60));
    await syncHealthVisibility(w.store, A);
    w.addSet("s7", { notes: "After the re-grant" });
    w.consentAt("health", false, daysAgo(10));
    await syncHealthVisibility(w.store, A);
    const result = await pruneHeldHealth(w.store, A, { now: NOW });
    expect(result).toMatchObject({ due: false, holds: 0 });
    expect(w.seenBy(A, "health_holds").length).toBeGreaterThan(0);
  });

  it("reports when the 90 days end", async () => {
    const w = await heldWorld(10);
    const result = await pruneHeldHealth(w.store, A, { now: NOW });
    expect(result.dueAt).toBe(new Date(Date.parse(daysAgo(10)) + 90 * 86_400_000).toISOString());
  });
});

describe("never while the consent is held", () => {
  it("refuses, even when asked, and touches nothing", async () => {
    const w = await heldWorld(200);
    w.consentAt("health", true, daysAgo(1));
    for (const force of [false, true]) {
      const result = await pruneHeldHealth(w.store, A, { now: NOW, force });
      expect(result).toMatchObject({ refused: "consent-held", holds: 0, bodyweight: 0, files: 0, complete: true });
    }
    expect(w.seenBy(A, "health_holds")).toHaveLength(3);
    expect(w.log.some((l) => l.startsWith("delete"))).toBe(false);
  });

  it("stops part way when the consent comes back, and says so", async () => {
    const w = await heldWorld(100);
    // The athlete turns it back on just as the first hold is deleted.
    w.before.set("deleteRow:health_holds", () => w.consentAt("health", true, daysAgo(0)));
    const result = await pruneHeldHealth(w.store, A, { now: NOW });
    expect(result).toMatchObject({ refused: "consent-returned", complete: false });
    // Weigh-ins were not reached.
    expect(w.seenBy(A, "bodyweight_entries")).toHaveLength(2);
  });
});

describe("the athlete asks", () => {
  it("deletes at once, whatever the age", async () => {
    const w = await heldWorld(3);
    const result = await pruneHeldHealth(w.store, A, { now: NOW, force: true });
    expect(result).toMatchObject({ due: true, holds: 3, bodyweight: 2, complete: true });
    expect(w.seenBy(A, "health_holds")).toEqual([]);
    expect(w.seenBy(A, "bodyweight_entries")).toEqual([]);
    expect(w.files.size).toBe(0);
  });

  it("deletes only what is withheld: a weigh-in or clip still shared with the coach is not held, so it stays", async () => {
    const w = new HealthWorld(A, C);
    w.consentAt("health", false, daysAgo(2));
    w.addWeighIn("20261201"); // the sync has not run: circle-readable
    w.addClip("clip1");
    const result = await pruneHeldHealth(w.store, A, { now: NOW, force: true });
    expect(result).toMatchObject({ bodyweight: 0, files: 0, complete: true });
    expect(w.coachSees("bodyweight_entries")).toHaveLength(1);
    expect(w.fileReadableBy("set_videos", "clip1", C)).toBe(true);
  });

  it("deletes a clip nothing points at, and a poster left by an upload that stopped", async () => {
    const w = await heldWorld(3);
    w.files.set("set_video_posters/stray_poster", { bucketId: "set_video_posters", $id: "stray_poster", $permissions: videoPermissions({ athleteId: A }).filter((p) => !p.includes("team:")) });
    await syncHealthVisibility(w.store, A);
    const result = await pruneHeldHealth(w.store, A, { now: NOW, force: true });
    expect(result.complete).toBe(true);
    expect(w.files.has("set_video_posters/stray_poster")).toBe(false);
  });

  it("leaves another athlete's data alone", async () => {
    const w = await heldWorld(100);
    w.files.set("set_videos/other", { bucketId: "set_videos", $id: "other", $permissions: ['read("user:athlete_b")', 'delete("user:athlete_b")'] });
    w.tables.bodyweight_entries.push({ $id: "athlete_b_20261201", athlete_id: "athlete_b", weight_kg: 70, $permissions: bodyweightPermissions({ athleteId: "athlete_b" }) });
    w.tables.health_holds.push({ $id: "b1", athlete_id: "athlete_b", source_table: "sets", source_id: "b1", notes: "B's note", $permissions: ['read("user:athlete_b")'] });
    await pruneHeldHealth(w.store, A, { now: NOW });
    expect(w.files.has("set_videos/other")).toBe(true);
    expect(w.get("bodyweight_entries", "athlete_b_20261201")).toBeDefined();
    expect(w.get("health_holds", "b1")).toBeDefined();
  });
});

describe("a dry run", () => {
  it("counts what would go and writes nothing", async () => {
    const w = await heldWorld(100);
    const before = JSON.stringify([w.tables, [...w.files.values()]]);
    const result = await pruneHeldHealth(w.store, A, { now: NOW, dryRun: true });
    expect(result).toMatchObject({ due: true, holds: 3, bodyweight: 2, complete: true });
    expect(JSON.stringify([w.tables, [...w.files.values()]])).toBe(before);
    expect(w.log.some((l) => l.startsWith("delete"))).toBe(false);
  });

  it("agrees with the real run", async () => {
    const w = await heldWorld(100);
    const plan = await pruneHeldHealth(w.store, A, { now: NOW, dryRun: true });
    const real = await pruneHeldHealth(w.store, A, { now: NOW });
    expect([plan.holds, plan.bodyweight, plan.files]).toEqual([real.holds, real.bodyweight, real.files]);
  });
});

describe("an account with no withdrawal row (never agreed, or outdated consent): kept, not deleted", () => {
  async function neverAgreed() {
    const w = new HealthWorld(A, C);
    w.addSet("s1", { notes: "Old note", video_file_id: "clip1" });
    w.addSickDay("sick1", { note: "Flu" });
    w.addComment("c1");
    w.addWeighIn("20260801", 91);
    w.addWeighIn("20261201", 90);
    w.addClip("clip1");
    await syncHealthVisibility(w.store, A);
    return w;
  }
  const snapshot = (w: HealthWorld) => JSON.stringify([w.tables, [...w.files.values()]]);

  it("deletes nothing however old the stamps are, and says it kept them", async () => {
    const w = await neverAgreed();
    for (const row of w.tables.bodyweight_entries) row.$updatedAt = daysAgo(400);
    for (const row of w.tables.health_holds) row.held_at = daysAgo(400);
    for (const f of w.files.values()) f.$updatedAt = daysAgo(400);
    const before = snapshot(w);
    const result = await pruneHeldHealth(w.store, A, { now: NOW });
    expect(result).toMatchObject({ kept: true, due: false, dueAt: null, holds: 0, bodyweight: 0, comments: 0, files: 0, complete: true });
    expect(snapshot(w)).toBe(before);
    expect(w.log.some((l) => l.startsWith("delete"))).toBe(false);
  });

  it("counts what it kept, for the dry run: holds, withheld weigh-ins and replies, withheld files", async () => {
    const w = await neverAgreed();
    // Two holds (set note and clip, sick note), two weigh-ins, one reply, one clip with its poster and proxy.
    const result = await pruneHeldHealth(w.store, A, { now: NOW, dryRun: true, countKept: true });
    expect(result).toMatchObject({ kept: true, keptItems: 2 + 2 + 1 + 3 });
    const quiet = await pruneHeldHealth(w.store, A, { now: NOW, dryRun: true });
    expect(quiet.keptItems).toBe(0);
  });

  it("treats a grant to older wording the same: no withdrawal row, so kept", async () => {
    const w = await neverAgreed();
    w.consent("health", true, "2020-01-01");
    const result = await pruneHeldHealth(w.store, A, { now: NOW, countKept: true });
    expect(result).toMatchObject({ kept: true, holds: 0, bodyweight: 0 });
    expect(w.seenBy(A, "bodyweight_entries")).toHaveLength(2);
  });

  it("a withdrawal after an earlier grant is a withdrawal, and is due 90 days on", async () => {
    const w = await neverAgreed();
    w.consentAt("health", true, daysAgo(200));
    w.consentAt("health", false, daysAgo(91));
    const result = await pruneHeldHealth(w.store, A, { now: NOW });
    expect(result).toMatchObject({ kept: false, due: true, bodyweight: 2, comments: 1, complete: true });
    expect(w.seenBy(A, "bodyweight_entries")).toEqual([]);
    expect(w.seenBy(A, "set_comments")).toEqual([]);
    expect(w.seenBy(A, "health_holds")).toEqual([]);
  });

  it("the athlete's own request still deletes what is withheld", async () => {
    const w = await neverAgreed();
    const result = await pruneHeldHealth(w.store, A, { now: NOW, force: true });
    expect(result).toMatchObject({ kept: false, due: true, bodyweight: 2, comments: 1, complete: true });
    expect(w.seenBy(A, "health_holds")).toEqual([]);
    expect(w.files.size).toBe(0);
  });

  it("never deletes a weigh-in that is still shared with the coach, even on request", async () => {
    const w = new HealthWorld(A, C);
    w.addWeighIn("20260801", 91).$updatedAt = daysAgo(400);
    const result = await pruneHeldHealth(w.store, A, { now: NOW, force: true });
    expect(result.bodyweight).toBe(0);
    expect(w.coachSees("bodyweight_entries")).toHaveLength(1);
  });
});

describe("a hold that names somebody else's file", () => {
  it("deletes the hold and none of the other athlete's files, on a real run and a dry run", async () => {
    const w = new HealthWorld(A, C);
    w.consentAt("health", false, daysAgo(100));
    w.addClip("bclip", true, "athlete_b");
    w.tables.health_holds = [
      { $id: "evil", athlete_id: A, source_table: "sets", source_id: "evil", video_file_id: "bclip", video_poster_id: "bclip_poster", video_proxy_id: "bclip_proxy", notes: "x", $permissions: [`read("user:${A}")`] },
    ];
    const stamps = JSON.stringify([...w.files.values()]);
    const dry = await pruneHeldHealth(w.store, A, { now: NOW, dryRun: true });
    expect(dry).toMatchObject({ holds: 1, files: 0 });
    const real = await pruneHeldHealth(w.store, A, { now: NOW });
    expect(real).toMatchObject({ holds: 1, files: 0, complete: true });
    expect(JSON.stringify([...w.files.values()])).toBe(stamps);
    expect(w.get("health_holds", "evil")).toBeUndefined();
  });
});

describe("failures and paging", () => {
  it("keeps a hold whose clip could not be deleted, and the next run finishes it", async () => {
    const w = await heldWorld(100);
    w.failNext.add("deleteFile");
    const first = await pruneHeldHealth(w.store, A, { now: NOW });
    expect(first.complete).toBe(false);
    expect(first.failures).toBe(1);
    // The hold that names the clip is still there to find it again.
    expect(w.get("health_holds", "s1")).toBeDefined();
    const second = await pruneHeldHealth(w.store, A, { now: NOW });
    expect(second).toMatchObject({ complete: true, failures: 0 });
    expect(w.seenBy(A, "health_holds")).toEqual([]);
    expect(w.files.size).toBe(0);
  });

  it("more than 50 holds that cannot be deleted do not stop the ones after them", async () => {
    const w = new HealthWorld(A, C);
    w.consentAt("health", false, daysAgo(100));
    for (let i = 0; i < 60; i += 1) {
      const id = `h${String(i).padStart(3, "0")}`;
      w.tables.health_holds ??= [];
      w.tables.health_holds.push({ $id: id, athlete_id: A, source_table: "sets", source_id: id, video_file_id: i < 55 ? `stuck${i}` : null, notes: "n", $permissions: [`read("user:${A}")`] });
      if (i < 55) w.files.set(`set_videos/stuck${i}`, { bucketId: "set_videos", $id: `stuck${i}`, $permissions: [`read("user:${A}")`, `delete("user:${A}")`] });
    }
    const stuck: HealthPruneStore = { ...w.store, deleteFile: async (b, f) => { if (f.startsWith("stuck")) throw new Error("refused"); return w.store.deleteFile(b, f); } };
    const result = await pruneHeldHealth(stuck, A, { now: NOW, budget: 1000 });
    expect(result.holds).toBe(5);
    expect(result.complete).toBe(false);
    expect(w.seenBy(A, "health_holds")).toHaveLength(55);
  });

  it("stops at the budget and says it is not finished; a second call finishes", async () => {
    const w = await heldWorld(100);
    const first = await pruneHeldHealth(w.store, A, { now: NOW, budget: 2 });
    expect(first.complete).toBe(false);
    const second = await pruneHeldHealth(w.store, A, { now: NOW, budget: 50 });
    expect(second.complete).toBe(true);
    expect(w.seenBy(A, "health_holds")).toEqual([]);
    expect(w.seenBy(A, "bodyweight_entries")).toEqual([]);
  });

  it("more than 50 weigh-ins and files are all deleted, with no cursor on a deleted row", async () => {
    const w = new HealthWorld(A, C);
    w.consentAt("health", false, daysAgo(100));
    for (let i = 0; i < 120; i += 1) {
      w.addWeighIn(`2026${String(i).padStart(4, "0")}`);
      w.files.set(`set_video_posters/p${String(i).padStart(3, "0")}`, { bucketId: "set_video_posters", $id: `p${String(i).padStart(3, "0")}`, $permissions: [`read("user:${A}")`, `delete("user:${A}")`] });
    }
    const result = await pruneHeldHealth(w.store, A, { now: NOW, budget: 1000 });
    expect(result).toMatchObject({ bodyweight: 120, files: 120, complete: true });
    expect(w.seenBy(A, "bodyweight_entries")).toEqual([]);
  });

  it("afterwards a re-grant has nothing to restore and does not fail", async () => {
    const w = await heldWorld(100);
    await pruneHeldHealth(w.store, A, { now: NOW });
    w.consentAt("health", true, daysAgo(0));
    const result = await syncHealthVisibility(w.store, A);
    expect(result).toMatchObject({ direction: "restore", complete: true, failures: 0 });
  });
});
