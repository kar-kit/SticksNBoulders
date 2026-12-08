/**
 * Round-3 review (an independent reviewer's adversarial tests, expectations as
 * the fixed state): victim files never touched through a forged pointer, hold
 * ids that collide across tables, the Function's creation-time rules, the
 * prune's never-agreed rule, laundering of forged rows by the sync, and the
 * sick-day note parked by the browser writer. The file-scan, clock and budget
 * findings of round 4 are in health-file-scan, health-gate-clock and
 * health-prune-budget.
 */
import { HealthWorld } from "./health-test-kit";
import { syncHealthVisibility } from "./health-sync";
import { pruneHeldHealth } from "./health-prune";
import { cascadeHeldDelete, enforceRow, enforceFile } from "./health-gate-fn";
import { videoPermissions } from "./policy";

const V = "victim_v";
const A = "attacker_a";

function two() {
  const w = new HealthWorld(A, "coach_a");
  // victim's clip, poster, proxy, stamped to victim + victim's circle
  const stamp = videoPermissions({ athleteId: V });
  w.files.set("set_videos/vclip", { bucketId: "set_videos", $id: "vclip", $permissions: stamp });
  w.files.set("set_video_posters/vclip_poster", { bucketId: "set_video_posters", $id: "vclip_poster", $permissions: stamp });
  w.files.set("set_video_proxies/vclip_proxy", { bucketId: "set_video_proxies", $id: "vclip_proxy", $permissions: stamp });
  return w;
}

describe("r3 review: finding 1 variants", () => {
  it("withhold/prune/cascade never touch a victim file named through explicit poster/proxy/clip ids", async () => {
    const w = two();
    w.addSet("evil", { notes: "x", video_file_id: "vclip", video_poster_id: "vclip_poster", video_proxy_id: "vclip_proxy" });
    const before = JSON.stringify([...w.files.values()]);
    await syncHealthVisibility(w.store, A);
    expect(JSON.stringify([...w.files.values()])).toBe(before);
    // withdraw long ago so prune is due
    w.consentAt("health", true, "2026-01-01T00:00:00.000Z");
    w.consentAt("health", false, "2026-02-01T00:00:00.000Z");
    const r = await pruneHeldHealth(w.store, A, { now: new Date("2026-12-08T00:00:00Z") });
    expect(r.due).toBe(true);
    expect(JSON.stringify([...w.files.values()])).toBe(before);
    // cascade
    w.tables.sets = [];
    await cascadeHeldDelete(w.port, "sets", "evil", A);
    expect(JSON.stringify([...w.files.values()])).toBe(before);
  });
  it("restore path: re-grant does not restamp the victim's file", async () => {
    const w = two();
    w.addSet("evil", { notes: "x", video_file_id: "vclip" });
    await syncHealthVisibility(w.store, A); // withhold, never agreed
    // make victim file withheld to see if restore touches it
    w.files.get("set_videos/vclip")!.$permissions = ['read("user:' + V + '")', 'delete("user:' + V + '")'];
    w.consent("health", true);
    await syncHealthVisibility(w.store, A);
    expect(w.files.get("set_videos/vclip")!.$permissions).toEqual(['read("user:' + V + '")', 'delete("user:' + V + '")']);
  });
});

describe("r3 review: hold id collisions across tables", () => {
  it("a session whose id equals a set id keeps both holds and restores each to its own row", async () => {
    const w = new HealthWorld(A, "coach_a");
    w.addSet("same", { notes: "set note" });
    w.addSession("same", { notes: "session note" });
    w.consent("health", true);
    w.consent("health", false);
    const r = await syncHealthVisibility(w.store, A);
    expect(r.failures).toBe(0);
    expect(w.tables.health_holds.length).toBe(2);
    w.consent("health", true);
    const r2 = await syncHealthVisibility(w.store, A);
    expect(r2).toMatchObject({ complete: true, failures: 0 });
    expect(w.get("sets", "same")!.notes).toBe("set note");
    expect(w.get("sessions", "same")!.notes).toBe("session note");
    expect(w.tables.health_holds ?? []).toEqual([]);
  });
});

describe("r3 review: the gate Function and creation time", () => {
  it("a weigh-in created while NO consent row exists (flag-off client, Function on) is deleted", async () => {
    const w = new HealthWorld(A, "coach_a");
    const row = w.addWeighIn("20261208", 80);
    row.$createdAt = "2026-12-08T10:00:00.000Z";
    const out = await enforceRow(w.port, "bodyweight_entries", row, "create");
    expect(out.action).toBe("withhold-row");
    expect(w.get("bodyweight_entries", row.$id as string)).toBeDefined();
    expect(w.coachSees("bodyweight_entries")).toEqual([]);
  });
  it("a clip uploaded with no consent row is deleted", async () => {
    const w = new HealthWorld(A, "coach_a");
    w.addClip("c1", false);
    const out = await enforceFile(w.port, "set_videos", { $id: "c1", $permissions: videoPermissions({ athleteId: A }), $createdAt: "2026-12-08T10:00:00.000Z" });
    expect(out.action).toBe("withhold-file");
  });
  it("outdated wording: Function does nothing", async () => {
    const w = new HealthWorld(A, "coach_a");
    w.consent("health", true, "2026-11-28");
    const row = w.addWeighIn("20261208", 80);
    row.$createdAt = "2026-12-08T10:00:00.000Z";
    const out = await enforceRow(w.port, "bodyweight_entries", row, "create");
    expect(out.action).toBe("allow");
  });
});

describe("r3 review: prune", () => {
  it("prune never deletes for outdated / never-agreed, even with old consent rows of other kinds", async () => {
    const w = new HealthWorld(A, "coach_a");
    w.addWeighIn("20260101", 80);
    w.consentAt("terms", true, "2026-01-01T00:00:00.000Z");
    const r = await pruneHeldHealth(w.store, A, { now: new Date("2026-12-08T00:00:00Z") });
    expect(r.kept).toBe(true);
    expect(w.tables.bodyweight_entries.length).toBe(1);
  });
  it("withdrawn 100 days ago: deletes weigh-ins even though never withheld (sync never ran)", async () => {
    const w = new HealthWorld(A, "coach_a");
    w.addWeighIn("20260101", 80);
    w.consentAt("health", true, "2026-01-01T00:00:00.000Z");
    w.consentAt("health", false, "2026-08-01T00:00:00.000Z");
    const r = await pruneHeldHealth(w.store, A, { now: new Date("2026-12-08T00:00:00Z") });
    expect(r.bodyweight).toBe(1);
  });
});

describe("r3 review: function path with proxy/poster pointer only", () => {
  it("a set update carrying only video_proxy_id: pointer held, proxy file still coach-readable?", async () => {
    const w = new HealthWorld(A, "coach_a");
    w.addClip("c9");
    const row = w.addSet("s9", { video_proxy_id: "c9_proxy", $createdAt: "2026-12-08T10:00:00.000Z" });
    const out = await enforceRow(w.port, "sets", row, "update");
    expect(out.action).toBe("hold-fields");
    expect(w.coachSees("sets")[0].video_proxy_id ?? null).toBeNull();
    // the finding: is the file itself withheld?
    expect(w.fileReadableBy("set_video_proxies", "c9_proxy", "coach_a")).toBe(false); // fixed
  });
  it("mid-withdrawal proxy: worker-stamped proxy on a cleared set is readable until next sync", async () => {
    const w = new HealthWorld(A, "coach_a");
    w.consent("health", true); w.consent("health", false);
    // worker uploads a proxy with the full stamp, then points the set at it
    w.files.set("set_video_proxies/cx_proxy", { bucketId: "set_video_proxies", $id: "cx_proxy", $permissions: videoPermissions({ athleteId: A }) });
    expect(w.fileReadableBy("set_video_proxies", "cx_proxy", "coach_a")).toBe(true);
    await syncHealthVisibility(w.store, A);
    expect(w.fileReadableBy("set_video_proxies", "cx_proxy", "coach_a")).toBe(false);
  });
});

describe("r3 review: findings 2 and 6", () => {
  it("2: lawful weigh-in processed after withdrawal is withheld, not deleted; one created after is deleted", async () => {
    const w = new HealthWorld(A, "coach_a");
    w.consentAt("health", true, "2026-12-01T00:00:00.000Z");
    w.consentAt("health", false, "2026-12-05T00:00:00.000Z");
    const early = w.addWeighIn("20261202", 80); early.$createdAt = "2026-12-02T00:00:00.000Z";
    const late = w.addWeighIn("20261206", 81); late.$createdAt = "2026-12-06T00:00:00.000Z";
    expect((await enforceRow(w.port, "bodyweight_entries", early, "create")).action).toBe("withhold-row");
    expect((await enforceRow(w.port, "bodyweight_entries", late, "create")).action).toBe("remove-row");
    expect(w.coachSees("bodyweight_entries").map((r) => r.$id)).toEqual([]);
  });
  it("6: unattached clip withheld on withdrawal comes back on re-grant", async () => {
    const w = new HealthWorld(A, "coach_a");
    w.consent("health", true);
    w.addClip("loose");
    w.consent("health", false);
    await syncHealthVisibility(w.store, A);
    expect(w.fileReadableBy("set_videos", "loose", "coach_a")).toBe(false);
    w.consent("health", true);
    await syncHealthVisibility(w.store, A);
    expect(w.fileReadableBy("set_videos", "loose", "coach_a")).toBe(true);
  });
  it("legacy case: weigh-in created pre-gate for never-consented account, Function update event -> withheld not deleted", async () => {
    const w = new HealthWorld(A, "coach_a");
    const r = w.addWeighIn("20261101", 80); r.$createdAt = "2026-11-01T00:00:00.000Z";
    expect((await enforceRow(w.port, "bodyweight_entries", r, "update")).action).toBe("withhold-row");
  });
  it("legacy case: appwrite:restore (new $createdAt) of a never-consented account's old weigh-in, gate on -> removed (create event)", async () => {
    const w = new HealthWorld(A, "coach_a");
    const r = w.addWeighIn("20260901", 80); r.$createdAt = "2026-12-08T09:00:00.000Z";
    expect((await enforceRow(w.port, "bodyweight_entries", r, "create")).action).toBe("withhold-row");
  });
});

import { isAuthentic } from "./provenance";
import { bodyweightPermissions, commentPermissions } from "./policy";

describe("r3 review: laundering of forged rows by the sync", () => {
  it("forged weigh-in naming A (stamped for B) becomes authentic-looking after A's withhold sync", async () => {
    const w = new HealthWorld(A, "coach_a");
    const forged = w.addWeighIn("20261207", 55);
    forged.$permissions = bodyweightPermissions({ athleteId: "attacker_b" }); // update(user:b) etc; circle read? 
    forged.athlete_id = A;
    forged.$permissions = [...(forged.$permissions as string[]), 'read("team:circle_' + A + '")'];
    expect(isAuthentic("bodyweight_entries", forged)).toBe(false);
    await syncHealthVisibility(w.store, A); // never agreed -> withhold
    const after = w.get("bodyweight_entries", forged.$id as string)!;
    expect(isAuthentic("bodyweight_entries", after)).toBe(false); // not laundered
  });
  it("forged reply (author A, stamped for B) laundered, then shown to coach on re-grant", async () => {
    const w = new HealthWorld(A, "coach_a");
    const forged = w.addComment("fc1", { body: "I hate my coach", author_id: A });
    forged.$permissions = commentPermissions({ athleteId: A, authorId: "attacker_b" });
    expect(isAuthentic("set_comments", forged)).toBe(false);
    w.consent("health", true); w.consent("health", false);
    await syncHealthVisibility(w.store, A);
    const mid = w.get("set_comments", "fc1")!;
    w.consent("health", true);
    await syncHealthVisibility(w.store, A);
    const after = w.get("set_comments", "fc1")!;
    expect(isAuthentic("set_comments", after)).toBe(false);
    expect(mid.$permissions).toEqual(forged.$permissions);
  });
});

import { gateRowWriter } from "./health-writer";

describe("r3 review: sick-day note parked", () => {
  it("a sick day create with a note is parked as `notes`, row written without it", async () => {
    const parked: unknown[] = [];
    const written: unknown[] = [];
    const inner = { createRow: async (p: unknown) => (written.push(p), {}), updateRow: async (p: unknown) => (written.push(p), {}), deleteRow: async () => ({}) } as never;
    const gw = gateRowWriter(inner, { allowed: async () => false }, (n) => parked.push(n));
    await gw.createRow({ databaseId: "d", tableId: "sick_days", rowId: "k1", data: { starts_on: "2026-12-01", ends_on: "2026-12-02", note: "flu" } } as never);
    expect(parked).toEqual([{ tableId: "sick_days", rowId: "k1", notes: "flu" }]);
    expect((written[0] as { data: Record<string, unknown> }).data.note).toBeUndefined();
  });
});
