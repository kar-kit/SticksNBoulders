import { HealthWorld } from "./health-test-kit";
import { syncHealthVisibility } from "./health-sync";
import { pruneHeldHealth, type HealthPruneResult } from "./health-prune";

/**
 * Round-4 N6: the prune's cap counts deletions, not budget units. One hold
 * with its clip, poster and proxy is four deletions, and the cap
 * (SNB_HEALTH_PRUNE_MAX_DELETIONS, the route's budget) must mean that.
 */

const A = "athlete_a";
const C = "coach_a";
const NOW = new Date("2026-12-08T00:00:00Z");
const deletions = (r: HealthPruneResult) => r.holds + r.bodyweight + r.comments + r.files;

async function world() {
  const w = new HealthWorld(A, C);
  w.consentAt("health", true, "2026-01-01T00:00:00.000Z");
  w.consentAt("health", false, "2026-02-01T00:00:00.000Z");
  w.addClip("c1");
  w.addSet("s1", { video_file_id: "c1", video_poster_id: "c1_poster", video_proxy_id: "c1_proxy" });
  w.addWeighIn("20260101", 80);
  w.addWeighIn("20260102", 81);
  await syncHealthVisibility(w.store, A);
  return w; // 1 hold + 3 files + 2 weigh-ins = 6 deletions
}

describe("the prune's cap counts real deletions (N6)", () => {
  it("a budget of 1 deletes one thing, not a hold and its three files", async () => {
    const w = await world();
    const r = await pruneHeldHealth(w.store, A, { now: NOW, budget: 1 });
    expect(deletions(r)).toBe(1);
    expect(r.complete).toBe(false);
  });

  it("every call deletes at most its budget, and the calls together delete everything exactly once", async () => {
    const w = await world();
    let total = 0;
    let calls = 0;
    for (let i = 0; i < 12; i += 1) {
      const r = await pruneHeldHealth(w.store, A, { now: NOW, budget: 2 });
      calls += 1;
      expect(deletions(r)).toBeLessThanOrEqual(2);
      total += deletions(r);
      if (r.complete) break;
    }
    expect(total).toBe(6);
    expect(calls).toBe(3); // 2 + 2 + 2: the third finds nothing more to spend on, so it is complete
    expect(w.tables.health_holds ?? []).toEqual([]);
    expect(w.tables.bodyweight_entries.length).toBe(0);
    for (const f of ["set_videos/c1", "set_video_posters/c1_poster", "set_video_proxies/c1_proxy"]) expect(w.files.has(f)).toBe(false);
  });

  it("a budget that ends between a hold's files and the hold leaves the hold, and the next call finishes it", async () => {
    const w = await world();
    const first = await pruneHeldHealth(w.store, A, { now: NOW, budget: 3 });
    expect(first).toMatchObject({ files: 3, holds: 0, complete: false });
    expect(w.tables.health_holds.length).toBe(1);
    const second = await pruneHeldHealth(w.store, A, { now: NOW, budget: 3 });
    expect(second).toMatchObject({ holds: 1, bodyweight: 2, failures: 0 });
    expect(second.complete).toBe(true);
  });

  it("an item that is not there, or not the athlete's, costs nothing", async () => {
    const w = await world();
    w.files.delete("set_videos/c1"); // already gone
    const r = await pruneHeldHealth(w.store, A, { now: NOW, budget: 5 });
    expect(deletions(r)).toBe(5); // 2 files + 1 hold + 2 weigh-ins: five real deletions in a budget of five
    expect(r.complete).toBe(true);
  });

  it("the dry run plans with the same cap, so the plan agrees with the run", async () => {
    const w = await world();
    const dry = await pruneHeldHealth(w.store, A, { now: NOW, budget: 4, dryRun: true });
    const real = await pruneHeldHealth(w.store, A, { now: NOW, budget: 4 });
    expect(deletions(dry)).toBe(4);
    expect({ holds: dry.holds, files: dry.files, bodyweight: dry.bodyweight }).toEqual({ holds: real.holds, files: real.files, bodyweight: real.bodyweight });
  });

  it("with no budget given the default is generous and everything goes in one call", async () => {
    const w = await world();
    const r = await pruneHeldHealth(w.store, A, { now: NOW });
    expect(deletions(r)).toBe(6);
    expect(r.complete).toBe(true);
  });
});
