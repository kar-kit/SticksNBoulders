import { HealthWorld } from "./health-test-kit";
import { REQUEST_FILE_PAGES, FILE_PAGE, FileScan, MAX_UNCONFIRMED_RESTARTS, parseFileScanCursor, syncHealthVisibility, planHealthSync, type FileScanCursor } from "./health-sync";
import { pruneHeldHealth } from "./health-prune";
import { summaryOf, REQUEST_SYNC } from "./consent-admin";
import { videoPermissions, withheldVideoPermissions } from "./policy";

/**
 * Round-4 N1: a ceiling-limited file scan is not a complete one. Ported from
 * the round-3 review's adversarial tests (their expectations flipped to the
 * fixed state), plus the progress, fairness and cursor rules.
 */

const A = "athlete_a";
const C = "coach_a";
const NOW = new Date("2026-12-08T00:00:00Z");
const CEILING = REQUEST_FILE_PAGES * FILE_PAGE;

function bigBucket(w: HealthWorld, bucket: string, n: number, other = "other_user") {
  for (let i = 0; i < n; i += 1) {
    const id = `a${String(i).padStart(6, "0")}`;
    w.files.set(`${bucket}/${id}`, { bucketId: bucket, $id: id, $permissions: videoPermissions({ athleteId: other }) });
  }
}
const orphan = (w: HealthWorld, bucket: string, id: string, perms = videoPermissions({ athleteId: A })) =>
  w.files.set(`${bucket}/${id}`, { bucketId: bucket, $id: id, $permissions: perms });

/** Calls until complete, carrying the cursor, as the browser does. */
async function untilComplete(w: HealthWorld, max = 20) {
  let cursor: FileScanCursor | null = null;
  const results = [];
  for (let i = 0; i < max; i += 1) {
    const r = await syncHealthVisibility(w.store, A, { ...REQUEST_SYNC, fileCursor: cursor });
    results.push(r);
    if (r.complete) break;
    cursor = r.fileCursor;
  }
  return results;
}

describe("a ceiling-limited sync is incomplete (N1)", () => {
  it("withdrawn athlete, 3,100 other files sorting first, orphan clip: answers incomplete, never the clean answer", async () => {
    const w = new HealthWorld(A, C);
    bigBucket(w, "set_videos", CEILING + 50);
    orphan(w, "set_videos", "zz_orphan");
    const r = await syncHealthVisibility(w.store, A, REQUEST_SYNC);
    expect(r.filesLimited).toBe(true);
    expect(r.complete).toBe(false);
    expect(r.fileCursor).not.toBeNull();
    expect(summaryOf(r)).toMatchObject({ direction: "withhold", complete: false, filesLimited: true });
    expect(summaryOf(r).cursor).toEqual(r.fileCursor);
    expect(w.fileReadableBy("set_videos", "zz_orphan", C)).toBe(true); // not reached yet, and not claimed
  });

  it("the retry carries on from the cursor, withholds the orphan, and only then completes", async () => {
    const w = new HealthWorld(A, C);
    bigBucket(w, "set_videos", CEILING + 50);
    orphan(w, "set_videos", "zz_orphan");
    const results = await untilComplete(w);
    expect(results.length).toBe(2);
    expect(results[0].complete).toBe(false);
    expect(results[1]).toMatchObject({ complete: true, filesLimited: false, fileCursor: null });
    expect(w.fileReadableBy("set_videos", "zz_orphan", C)).toBe(false);
  });

  it("without a cursor the retry would never get past the first files; with it, every retry progresses", async () => {
    const w = new HealthWorld(A, C);
    bigBucket(w, "set_videos", CEILING * 3);
    orphan(w, "set_videos", "zz_orphan");
    const withoutCursor = await syncHealthVisibility(w.store, A, REQUEST_SYNC);
    const again = await syncHealthVisibility(w.store, A, REQUEST_SYNC);
    expect(again.complete).toBe(false);
    expect(again.fileCursor).toEqual(withoutCursor.fileCursor); // the same window: no progress without the cursor
    const results = await untilComplete(w);
    expect(results[results.length - 1].complete).toBe(true);
    expect(w.fileReadableBy("set_videos", "zz_orphan", C)).toBe(false);
  });

  it("a full first bucket no longer starves the poster and proxy buckets", async () => {
    const w = new HealthWorld(A, C);
    bigBucket(w, "set_videos", CEILING);
    orphan(w, "set_video_proxies", "orph_proxy");
    orphan(w, "set_video_posters", "orph_poster");
    const r = await syncHealthVisibility(w.store, A, REQUEST_SYNC);
    expect(r.complete).toBe(false);
    expect(w.fileReadableBy("set_video_proxies", "orph_proxy", C)).toBe(false);
    expect(w.fileReadableBy("set_video_posters", "orph_poster", C)).toBe(false);
  });

  it("exactly the ceiling of data is incomplete, and the retry finishes without a repeat", async () => {
    const w = new HealthWorld(A, C);
    bigBucket(w, "set_videos", CEILING);
    const results = await untilComplete(w);
    expect(results[0]).toMatchObject({ complete: false, filesLimited: true });
    expect(results[results.length - 1].complete).toBe(true);
  });

  it("restore direction: limited is incomplete, and the retry restores the withheld orphan", async () => {
    const w = new HealthWorld(A, C);
    w.consent("health", true);
    bigBucket(w, "set_videos", CEILING + 5);
    orphan(w, "set_videos", "zz_orphan", withheldVideoPermissions({ athleteId: A }));
    const first = await syncHealthVisibility(w.store, A, REQUEST_SYNC);
    expect(first).toMatchObject({ direction: "restore", complete: false, filesLimited: true });
    const results = await untilComplete(w);
    expect(results[results.length - 1].complete).toBe(true);
    expect(w.fileReadableBy("set_videos", "zz_orphan", C)).toBe(true);
  });

  it("an athlete choosing their own file ids to sort first cannot push another athlete's orphan out of reach for good", async () => {
    const w = new HealthWorld("victim", C);
    // the attacker's 3,100 files sort first; the victim's orphan sorts last
    bigBucket(w, "set_videos", CEILING + 100, "attacker");
    orphan(w, "set_videos", "zz_victim", videoPermissions({ athleteId: "victim" }));
    let cursor: FileScanCursor | null = null;
    let complete = false;
    for (let i = 0; i < 5 && !complete; i += 1) {
      const r = await syncHealthVisibility(w.store, "victim", { ...REQUEST_SYNC, fileCursor: cursor });
      complete = r.complete;
      cursor = r.fileCursor;
    }
    expect(complete).toBe(true);
    expect(w.fileReadableBy("set_videos", "zz_victim", C)).toBe(false);
  });

  it("an unbounded run (operator, no ceiling) is never limited and always complete", async () => {
    const w = new HealthWorld(A, C);
    bigBucket(w, "set_videos", CEILING + 5);
    orphan(w, "set_videos", "zz_orphan");
    const r = await syncHealthVisibility(w.store, A);
    expect(r).toMatchObject({ complete: true, filesLimited: false, fileCursor: null });
    expect((await planHealthSync(w.store, A)).files).toBe(0);
  });

  it("the ceiling is shared by the buckets: one call never spends more than REQUEST_FILE_PAGES list calls", async () => {
    const w = new HealthWorld(A, C);
    bigBucket(w, "set_videos", CEILING * 2);
    bigBucket(w, "set_video_posters", CEILING * 2);
    bigBucket(w, "set_video_proxies", CEILING * 2);
    let calls = 0;
    const inner = w.store.filesPage;
    const store = { ...w.store, filesPage: async (...a: Parameters<typeof inner>) => ((calls += 1), inner(...a)) };
    const r = await syncHealthVisibility(store, A, REQUEST_SYNC);
    expect(calls).toBe(REQUEST_FILE_PAGES);
    expect(r.complete).toBe(false);
    expect(Object.keys(r.fileCursor?.buckets ?? {}).sort()).toEqual(["set_video_posters", "set_video_proxies", "set_videos"]);
  });

  it("a cursor for the other direction is ignored (the consent moved between requests)", async () => {
    const w = new HealthWorld(A, C);
    bigBucket(w, "set_videos", 50);
    orphan(w, "set_videos", "a000000x");
    const wrong: FileScanCursor = { direction: "restore", buckets: { set_videos: "a000040" } };
    const r = await syncHealthVisibility(w.store, A, { ...REQUEST_SYNC, fileCursor: wrong });
    expect(r.complete).toBe(true);
    expect(w.fileReadableBy("set_videos", "a000000x", C)).toBe(false); // scanned from the start
  });

  it("a cursor that names a file deleted since restarts that bucket instead of failing the call", async () => {
    const w = new HealthWorld(A, C);
    bigBucket(w, "set_videos", 30);
    orphan(w, "set_videos", "zz_orphan");
    const stale: FileScanCursor = { direction: "withhold", buckets: { set_videos: "gone_file" } };
    const r = await syncHealthVisibility(w.store, A, { ...REQUEST_SYNC, fileCursor: stale });
    expect(r.complete).toBe(true);
    expect(r.failures).toBe(0);
    expect(w.fileReadableBy("set_videos", "zz_orphan", C)).toBe(false);
  });
});

describe("a cursor that names a file that is gone (round-5 item 3)", () => {
  const stale: FileScanCursor = { direction: "withhold", buckets: { set_videos: "gone_file" } };
  // Appwrite's answer to a list cursor it cannot find is live-only: an error, a
  // 404, or an empty list. None of them may finish the bucket.
  it.each(["refuse", "not-found", "empty"] as const)("restarts the bucket when the store answers %s", async (mode) => {
    const w = new HealthWorld(A, C);
    w.missingCursor = mode;
    bigBucket(w, "set_videos", 30);
    orphan(w, "set_videos", "a0_orphan");
    const r = await syncHealthVisibility(w.store, A, { ...REQUEST_SYNC, fileCursor: stale });
    expect(r).toMatchObject({ complete: true, failures: 0, files: 1 });
    expect(w.fileReadableBy("set_videos", "a0_orphan", C)).toBe(false);
  });

  it("the same holds for the delete (prune) walk", async () => {
    for (const mode of ["refuse", "not-found", "empty"] as const) {
      const w = new HealthWorld(A, C);
      w.consent("health", true);
      w.consent("health", false);
      w.missingCursor = mode;
      orphan(w, "set_videos", "zz_orphan", withheldVideoPermissions({ athleteId: A }));
      const r = await pruneHeldHealth(w.store, A, { now: NOW, force: true, fileCursor: { direction: "prune", buckets: { set_videos: "gone_file" } } });
      expect(r.complete).toBe(true);
      expect(w.files.has("set_videos/zz_orphan")).toBe(false);
    }
  });

  it("an empty answer to a cursor this scan wrote is the end of the bucket, not a restart (no loop on an exact multiple of a page)", async () => {
    const w = new HealthWorld(A, C);
    bigBucket(w, "set_videos", FILE_PAGE * 2);
    const scan = new FileScan(undefined, "withhold");
    let lists = 0;
    const counting = { filesPage: (...args: Parameters<typeof w.store.filesPage>) => (lists += 1, w.store.filesPage(...args)), getFilePermissions: w.store.getFilePermissions };
    let after: string | null = null;
    for (let i = 0; i < 5 && scan.pending().includes("set_videos"); i += 1) {
      const page = await scan.page(counting, "set_videos", after);
      if (page.length < FILE_PAGE) scan.done("set_videos");
      else {
        after = page[page.length - 1].$id;
        scan.advance("set_videos", after);
      }
    }
    expect(scan.pending()).not.toContain("set_videos");
    expect(lists).toBe(3);
  });

  it("a store that fails for any other reason fails the call: an outage is not a stale cursor", async () => {
    const w = new HealthWorld(A, C);
    bigBucket(w, "set_videos", 5);
    const scan = new FileScan(30, "withhold");
    const down = { filesPage: async () => { throw Object.assign(new Error("down"), { code: 500 }); }, getFilePermissions: w.store.getFilePermissions };
    await expect(scan.page(down, "set_videos", "a000002")).rejects.toThrow("down");
  });
});

/**
 * Round-5 R5-1. A carried cursor that is the real last file of a bucket, saved
 * because the ceiling stopped exactly there, lists empty. Restarting on every
 * empty page made that scan stop at the same file every request and never
 * finish. The cursor file is looked up instead.
 */
describe("a scan the ceiling stopped exactly at the end of a bucket finishes (R5-1)", () => {
  const modes = ["refuse", "not-found", "empty"] as const;

  /** Requests until complete, with the calls each one made. */
  async function requests(w: HealthWorld, max: number) {
    const calls = { lists: 0, lookups: 0 };
    const store = {
      ...w.store,
      filesPage: (...args: Parameters<typeof w.store.filesPage>) => (calls.lists += 1, w.store.filesPage(...args)),
      getFilePermissions: (...args: Parameters<typeof w.store.getFilePermissions>) => (calls.lookups += 1, w.store.getFilePermissions(...args)),
    };
    let cursor: FileScanCursor | null = null;
    const perRequest: Array<{ lists: number; lookups: number }> = [];
    for (let i = 1; i <= max; i += 1) {
      calls.lists = 0;
      calls.lookups = 0;
      const r = await syncHealthVisibility(store, A, { ...REQUEST_SYNC, fileCursor: cursor });
      perRequest.push({ ...calls });
      if (r.complete) return { n: i, perRequest };
      cursor = r.fileCursor;
    }
    return { n: null, perRequest };
  }

  it.each(modes)("three buckets of exactly the ceiling (1,000 each) complete, store answering %s", async (mode) => {
    const w = new HealthWorld(A, C);
    w.missingCursor = mode;
    bigBucket(w, "set_videos", 999); // and the orphan below makes it exactly 1,000
    for (const bucket of ["set_video_posters", "set_video_proxies"]) bigBucket(w, bucket, 1000);
    orphan(w, "set_videos", "zz_orphan");
    const { n } = await requests(w, 8);
    expect(n).not.toBeNull();
    expect(w.fileReadableBy("set_videos", "zz_orphan", C)).toBe(false);
  });

  // A sweep of 147 worlds, up to 3,000 files each: about 2 s idle, over the 5 s default on a loaded runner.
  it("every combination of page-multiple sizes at the ceiling completes, in the requests the file count needs, within the call budget", async () => {
    const sizes = [0, 100, 900, 1000, 1001, 2900, 3000];
    for (const a of sizes) for (const b of sizes) for (const c of [0, 1000, 3000]) {
      const w = new HealthWorld(A, C);
      bigBucket(w, "set_videos", a);
      bigBucket(w, "set_video_posters", b);
      bigBucket(w, "set_video_proxies", c);
      const { n, perRequest } = await requests(w, 12);
      expect(n, `sizes ${a}/${b}/${c}`).not.toBeNull();
      // Every request: at most the ceiling in list calls, plus one restart per bucket; at most one lookup per bucket.
      for (const call of perRequest) {
        expect(call.lists).toBeLessThanOrEqual(REQUEST_FILE_PAGES + 3);
        expect(call.lookups).toBeLessThanOrEqual(3);
      }
      // Pages to read: each bucket's full pages plus the short or empty one that ends it.
      const pages = [a, b, c].reduce((sum, n) => sum + Math.floor(n / FILE_PAGE) + 1, 0);
      expect(n, `sizes ${a}/${b}/${c}`).toBeLessThanOrEqual(Math.ceil(pages / REQUEST_FILE_PAGES) + 2);
    }
  }, 30_000);

  it("a cursor file that is gone still restarts the bucket (the lookup says null)", async () => {
    const w = new HealthWorld(A, C);
    w.missingCursor = "empty";
    bigBucket(w, "set_videos", 30);
    orphan(w, "set_videos", "a0_orphan");
    const r = await syncHealthVisibility(w.store, A, { ...REQUEST_SYNC, fileCursor: { direction: "withhold", buckets: { set_videos: "gone_file" } } });
    expect(r.complete).toBe(true);
    expect(w.fileReadableBy("set_videos", "a0_orphan", C)).toBe(false);
  });

  it("the delete (prune) walk finishes at the same boundary", async () => {
    const w = new HealthWorld(A, C);
    w.consent("health", true);
    w.consent("health", false);
    bigBucket(w, "set_videos", REQUEST_FILE_PAGES * FILE_PAGE - 1); // the orphan makes it exactly the ceiling
    orphan(w, "set_videos", "zz_orphan", withheldVideoPermissions({ athleteId: A }));
    let cursor: FileScanCursor | null = null;
    let complete = false;
    for (let i = 0; i < 6 && !complete; i += 1) {
      const r = await pruneHeldHealth(w.store, A, { now: NOW, force: true, budget: REQUEST_SYNC.budget, maxFilePages: REQUEST_FILE_PAGES, fileCursor: cursor });
      complete = r.complete;
      cursor = r.fileCursor;
    }
    expect(complete).toBe(true);
    expect(w.files.has("set_videos/zz_orphan")).toBe(false);
  });

  describe("a lookup that fails", () => {
    const lookupDown = (w: HealthWorld) => ({
      filesPage: w.store.filesPage,
      getFilePermissions: async () => {
        throw Object.assign(new Error("down"), { code: 500 });
      },
    });

    it("restarts the bucket and counts it in the cursor", async () => {
      const w = new HealthWorld(A, C);
      bigBucket(w, "set_videos", 250);
      const scan = new FileScan(30, "withhold", { direction: "withhold", buckets: { set_videos: "a000249" } });
      const page = await scan.page(lookupDown(w), "set_videos", "a000249");
      expect(page).toHaveLength(FILE_PAGE); // from the start
      expect(scan.cursor()).toMatchObject({ retries: 1 });
    });

    it("is bounded: past the limit the call fails instead of looping", async () => {
      const w = new HealthWorld(A, C);
      bigBucket(w, "set_videos", 250);
      const resume: FileScanCursor = { direction: "withhold", buckets: { set_videos: "a000249" }, retries: MAX_UNCONFIRMED_RESTARTS };
      const scan = new FileScan(30, "withhold", resume);
      await expect(scan.page(lookupDown(w), "set_videos", "a000249")).rejects.toThrow(/could not be confirmed/);
    });

    it("a refused list on a carried cursor is bounded the same way", async () => {
      const w = new HealthWorld(A, C);
      bigBucket(w, "set_videos", 250);
      const refusing = { filesPage: async (_b: string, after: string | null) => (after ? Promise.reject(new Error("no")) : w.store.filesPage("set_videos", null, FILE_PAGE)), getFilePermissions: w.store.getFilePermissions };
      const resume: FileScanCursor = { direction: "withhold", buckets: { set_videos: "a000249" }, retries: MAX_UNCONFIRMED_RESTARTS };
      await expect(new FileScan(30, "withhold", resume).page(refusing, "set_videos", "a000249")).rejects.toThrow(/could not be confirmed/);
    });

    it("the count rides the cursor: parsed back, refused when forged out of range", () => {
      const ok: FileScanCursor = { direction: "withhold", buckets: { set_videos: "abc" }, retries: 1 };
      expect(parseFileScanCursor(JSON.parse(JSON.stringify(ok)))).toEqual(ok);
      for (const retries of [-1, 1.5, "1", MAX_UNCONFIRMED_RESTARTS + 1]) {
        expect(parseFileScanCursor({ ...ok, retries })).toBeNull();
      }
    });
  });
});

describe("a ceiling-limited delete-held is incomplete, not 'deleted' (N1)", () => {
  function withdrawnWorld() {
    const w = new HealthWorld(A, C);
    w.consent("health", true);
    w.consent("health", false);
    bigBucket(w, "set_videos", CEILING + 5);
    orphan(w, "set_videos", "zz_orphan", withheldVideoPermissions({ athleteId: A }));
    return w;
  }
  const opts = { now: NOW, force: true, budget: REQUEST_SYNC.budget, maxFilePages: REQUEST_FILE_PAGES } as const;

  it("answers incomplete with a cursor and leaves the owned orphan", async () => {
    const w = withdrawnWorld();
    const r = await pruneHeldHealth(w.store, A, opts);
    expect(r.filesLimited).toBe(true);
    expect(r.complete).toBe(false);
    expect(r.fileCursor?.direction).toBe("prune");
    expect(w.files.has("set_videos/zz_orphan")).toBe(true);
  });

  it("the retry carries on from the cursor and deletes it, then completes", async () => {
    const w = withdrawnWorld();
    const first = await pruneHeldHealth(w.store, A, opts);
    const second = await pruneHeldHealth(w.store, A, { ...opts, fileCursor: first.fileCursor });
    expect(second).toMatchObject({ complete: true, filesLimited: false, fileCursor: null, files: 1 });
    expect(w.files.has("set_videos/zz_orphan")).toBe(false);
  });

  it("an unbounded run (the timer's) still walks every bucket and completes", async () => {
    const w = withdrawnWorld();
    const r = await pruneHeldHealth(w.store, A, { now: NOW, force: true });
    expect(r).toMatchObject({ complete: true, filesLimited: false });
    expect(w.files.has("set_videos/zz_orphan")).toBe(false);
  });

  it("a poster or proxy orphan is reached in the first call even when the clip bucket is full", async () => {
    const w = new HealthWorld(A, C);
    w.consent("health", true);
    w.consent("health", false);
    bigBucket(w, "set_videos", CEILING);
    orphan(w, "set_video_proxies", "orph_proxy", withheldVideoPermissions({ athleteId: A }));
    const r = await pruneHeldHealth(w.store, A, opts);
    expect(r.complete).toBe(false);
    expect(w.files.has("set_video_proxies/orph_proxy")).toBe(false);
  });
});

describe("the cursor", () => {
  it("parses what the scan writes and refuses anything else", () => {
    const ok: FileScanCursor = { direction: "withhold", buckets: { set_videos: "abc_1", set_video_posters: "" } };
    expect(parseFileScanCursor(JSON.parse(JSON.stringify(ok)))).toEqual(ok);
    for (const bad of [
      null,
      undefined,
      "x",
      [],
      { direction: "other", buckets: {} },
      { direction: "withhold" },
      { direction: "withhold", buckets: [] },
      { direction: "withhold", buckets: { set_videos: 5 } },
      { direction: "withhold", buckets: { set_videos: "../etc" } },
      { direction: "withhold", buckets: { set_videos: "x".repeat(40) } },
      { direction: "withhold", buckets: {} },
      { direction: "prune", buckets: { elsewhere: "x" } },
    ]) {
      expect(parseFileScanCursor(bad)).toBeNull();
    }
  });
  it("drops buckets it does not know", () => {
    expect(parseFileScanCursor({ direction: "prune", buckets: { elsewhere: "x", set_videos: "y" } })).toEqual({ direction: "prune", buckets: { set_videos: "y" } });
  });
  it("a forged empty-bucket cursor is no cursor, so the scan reads every bucket instead of answering complete", async () => {
    const w = new HealthWorld(A, C);
    orphan(w, "set_videos", "zz_orphan");
    const forged = parseFileScanCursor({ direction: "withhold", buckets: {} });
    expect(forged).toBeNull();
    const r = await syncHealthVisibility(w.store, A, { ...REQUEST_SYNC, fileCursor: forged });
    expect(r.complete).toBe(true);
    expect(r.files).toBe(1);
    expect(w.fileReadableBy("set_videos", "zz_orphan", C)).toBe(false);
  });
  it("a scan with nothing left has no cursor, and an empty cursor scans nothing", () => {
    const scan = new FileScan(30, "withhold", { direction: "withhold", buckets: {} });
    expect(scan.finished).toBe(true);
    expect(scan.cursor()).toBeNull();
  });
});
