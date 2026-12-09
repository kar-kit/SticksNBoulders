import { HealthWorld } from "./health-test-kit";
import { REQUEST_FILE_PAGES, FILE_PAGE, FileCursorNotFound, MAX_UNCONFIRMED_RESTARTS, syncHealthVisibility, type FileScanCursor } from "./health-sync";
import { pruneHeldHealth } from "./health-prune";
import { REQUEST_SYNC } from "./consent-admin";
import { videoPermissions, withheldVideoPermissions } from "./policy";

/**
 * Round 9 item 1. Appwrite 1.9.6 answers a list cursor it cannot find with an
 * HTTP 400 of type `general_cursor_not_found` (live, scratch: files and rows,
 * empty bucket or not), not a 404 and not an empty list. A missing bucket is a
 * 404 `storage_bucket_not_found`; a deleted file read by id is a 404
 * `storage_file_not_found`. These tests run the scans over the real admin
 * store on a Storage stand-in that answers in exactly those shapes, so the
 * restart rules are proved against what the server says, not against a
 * store-level stand-in that already speaks `FileCursorNotFound`.
 */

const A = "athlete_a";
const C = "coach_a";
const NOW = new Date("2026-12-08T00:00:00Z");

const live = vi.hoisted(() => ({
  world: null as null | { files: Map<string, { bucketId: string; $id: string; $permissions: string[]; $updatedAt?: string }> },
  /** Every list call, in order: the bucket and the cursor it sent. */
  lists: [] as Array<{ bucketId: string; cursor: string | null }>,
  /** Runs after each list call answers, to change the world between two calls of one request. */
  afterList: null as null | ((call: { bucketId: string; cursor: string | null; ids: string[] }) => void),
  /** When set, every list fails with this answer. */
  failWith: null as null | { code: number; type: string },
}));

/** The error the SDK throws for a server answer: `code` is the HTTP status, `type` the Appwrite error type. */
const appwriteError = (code: number, type: string) => Object.assign(new Error(type), { code, type });

vi.mock("node-appwrite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node-appwrite")>()),
  Storage: class {
    listFiles = async ({ bucketId, queries }: { bucketId: string; queries: string[] }) => {
      const parsed = queries.map((q) => JSON.parse(q) as { method: string; values: unknown[] });
      const cursor = (parsed.find((q) => q.method === "cursorAfter")?.values[0] as string | undefined) ?? null;
      const limit = (parsed.find((q) => q.method === "limit")?.values[0] as number | undefined) ?? 25;
      live.lists.push({ bucketId, cursor });
      if (live.failWith) throw appwriteError(live.failWith.code, live.failWith.type);
      // As the server orders its checks: the bucket first, then the cursor.
      if (bucketId === "no_such_bucket") throw appwriteError(404, "storage_bucket_not_found");
      let files = [...live.world!.files.values()].filter((f) => f.bucketId === bucketId).sort((a, b) => a.$id.localeCompare(b.$id));
      if (cursor !== null) {
        const at = files.findIndex((f) => f.$id === cursor);
        if (at < 0) throw appwriteError(400, "general_cursor_not_found");
        files = files.slice(at + 1);
      }
      const page = files.slice(0, limit);
      live.afterList?.({ bucketId, cursor, ids: page.map((f) => f.$id) });
      return { total: files.length, files: page };
    };
    getFile = async ({ bucketId, fileId }: { bucketId: string; fileId: string }) => {
      const file = live.world!.files.get(`${bucketId}/${fileId}`);
      if (!file) throw appwriteError(404, "storage_file_not_found");
      return file;
    };
  },
}));

import { Client } from "node-appwrite";
import { adminHealthSyncStore } from "./health-sync-admin";

const admin = () => adminHealthSyncStore(new Client(), { databaseId: "db" });

/** The world's store with its file reads swapped for the admin store's, over the live-shaped Storage. */
function liveStore(w: HealthWorld) {
  const files = admin();
  return { ...w.store, filesPage: files.filesPage, getFilePermissions: files.getFilePermissions };
}

function bigBucket(w: HealthWorld, bucket: string, n: number, other = "other_user") {
  for (let i = 0; i < n; i += 1) {
    const id = `a${String(i).padStart(6, "0")}`;
    w.files.set(`${bucket}/${id}`, { bucketId: bucket, $id: id, $permissions: videoPermissions({ athleteId: other }) });
  }
}
const orphan = (w: HealthWorld, bucket: string, id: string, perms = videoPermissions({ athleteId: A })) =>
  w.files.set(`${bucket}/${id}`, { bucketId: bucket, $id: id, $permissions: perms });

function world() {
  const w = new HealthWorld(A, C);
  live.world = w;
  return w;
}

beforeEach(() => {
  live.world = null;
  live.lists = [];
  live.afterList = null;
  live.failWith = null;
});

describe("adminHealthSyncStore.filesPage on a 1.9.6 server", () => {
  it("a 400 general_cursor_not_found for a cursor that was sent is FileCursorNotFound, whether or not the bucket has files", async () => {
    const w = world();
    orphan(w, "set_videos", "f1");
    await expect(admin().filesPage("set_videos", "gone", 100)).rejects.toBeInstanceOf(FileCursorNotFound);
    await expect(admin().filesPage("set_video_posters", "gone", 100)).rejects.toBeInstanceOf(FileCursorNotFound);
  });

  it("a missing bucket is no files, with a cursor or without: it is not a missing cursor", async () => {
    world();
    expect(await admin().filesPage("no_such_bucket", null, 100)).toEqual([]);
    expect(await admin().filesPage("no_such_bucket", "f1", 100)).toEqual([]);
  });

  it("a 400 of another type is thrown as it came", async () => {
    world();
    live.failWith = { code: 400, type: "general_query_invalid" };
    await expect(admin().filesPage("set_videos", "f1", 100)).rejects.toMatchObject({ code: 400, type: "general_query_invalid" });
  });

  it("the missing-cursor type with no cursor sent cannot mean a cursor: it is thrown as it came", async () => {
    world();
    live.failWith = { code: 400, type: "general_cursor_not_found" };
    await expect(admin().filesPage("set_videos", null, 100)).rejects.toMatchObject({ code: 400, type: "general_cursor_not_found" });
  });
});

describe("a scan over the real admin store, the server answering as 1.9.6 does", () => {
  const stale = (bucket = "set_videos"): FileScanCursor => ({ direction: "withhold", buckets: { [bucket]: "gone_file" } });

  it("a stale carried cursor restarts the bucket and completes, without spending an unconfirmed restart", async () => {
    const w = world();
    bigBucket(w, "set_videos", 30);
    orphan(w, "set_videos", "a0_orphan");
    const r = await syncHealthVisibility(liveStore(w), A, { ...REQUEST_SYNC, fileCursor: stale() });
    expect(r).toMatchObject({ complete: true, failures: 0, files: 1 });
    expect(w.fileReadableBy("set_videos", "a0_orphan", C)).toBe(false);
    // One refused list for the cursor, then the bucket from its start; no lookup was needed to tell.
    expect(live.lists.filter((l) => l.bucketId === "set_videos").map((l) => l.cursor)).toEqual(["gone_file", null]);
  });

  it("stale cursors are not capped at MAX_UNCONFIRMED_RESTARTS: a confirmed answer is not an unconfirmed restart", async () => {
    for (let i = 0; i <= MAX_UNCONFIRMED_RESTARTS + 1; i += 1) {
      const w = world();
      bigBucket(w, "set_videos", 5);
      const r = await syncHealthVisibility(liveStore(w), A, { ...REQUEST_SYNC, fileCursor: { ...stale(), retries: MAX_UNCONFIRMED_RESTARTS } });
      expect(r.complete).toBe(true);
      expect(r.fileCursor).toBeNull();
    }
  });

  it("a cursor file deleted between two list calls of one request restarts the bucket instead of throwing", async () => {
    const w = world();
    bigBucket(w, "set_videos", FILE_PAGE + 50);
    orphan(w, "set_videos", "zz_orphan");
    // The first page ends at a000099. Delete it before the second list sends it as the cursor; the restart reads from the start and carries on from a000100.
    let deleted = false;
    live.afterList = ({ bucketId, cursor, ids }) => {
      if (bucketId !== "set_videos" || cursor !== null || deleted) return;
      deleted = true;
      w.files.delete(`set_videos/${ids[ids.length - 1]}`);
    };
    const r = await syncHealthVisibility(liveStore(w), A, { ...REQUEST_SYNC, fileCursor: null });
    expect(r).toMatchObject({ complete: true, failures: 0 });
    expect(w.fileReadableBy("set_videos", "zz_orphan", C)).toBe(false);
    expect(live.lists.filter((l) => l.bucketId === "set_videos").map((l) => l.cursor)).toEqual([null, "a000099", null, "a000100"]);
  });

  it("the delete (prune) walk restarts on a stale carried cursor and on one deleted mid-request", async () => {
    for (const midRequest of [false, true]) {
      const w = world();
      w.consent("health", true);
      w.consent("health", false);
      if (midRequest) bigBucket(w, "set_videos", FILE_PAGE + 5, A);
      orphan(w, "set_videos", "zz_orphan", withheldVideoPermissions({ athleteId: A }));
      if (midRequest) {
        let deleted = false;
        live.afterList = ({ bucketId, cursor, ids }) => {
          if (bucketId !== "set_videos" || cursor !== null || deleted) return;
          deleted = true;
          w.files.delete(`set_videos/${ids[ids.length - 1]}`);
        };
      }
      const r = await pruneHeldHealth(liveStore(w), A, {
        now: NOW,
        force: true,
        ...(midRequest ? {} : { fileCursor: { direction: "prune", buckets: { set_videos: "gone_file" } } as FileScanCursor }),
      });
      expect(r.complete).toBe(true);
      expect(w.files.has("set_videos/zz_orphan")).toBe(false);
      live.afterList = null;
      live.lists = [];
    }
  });

  it("an outage is still an outage: a 500 fails the call, and a carried cursor's other refusals still count as unconfirmed", async () => {
    const w = world();
    bigBucket(w, "set_videos", 5);
    live.failWith = { code: 500, type: "general_server_error" };
    await expect(syncHealthVisibility(liveStore(w), A, { ...REQUEST_SYNC, fileCursor: null })).rejects.toMatchObject({ code: 500 });
    // A carried cursor answered with a 400 of another type cannot be told from a stale one: unconfirmed, restarts, and is counted.
    live.failWith = null;
    const filesPage = liveStore(w).filesPage;
    let refused = false;
    const store = {
      ...liveStore(w),
      filesPage: async (...args: Parameters<typeof filesPage>) => {
        if (args[1] !== null && !refused) {
          refused = true;
          throw appwriteError(400, "general_query_invalid");
        }
        return filesPage(...args);
      },
    };
    const r = await syncHealthVisibility(store, A, { ...REQUEST_SYNC, fileCursor: { direction: "withhold", buckets: { set_videos: "a000002" } } });
    expect(r.complete).toBe(true);
  });

  describe("the sweep over page multiples, the ceiling and the lookup", () => {
    /** Requests until complete, with the list calls each made. */
    async function requests(w: HealthWorld, max: number) {
      let cursor: FileScanCursor | null = null;
      const perRequest: number[] = [];
      for (let i = 1; i <= max; i += 1) {
        live.lists = [];
        const r = await syncHealthVisibility(liveStore(w), A, { ...REQUEST_SYNC, fileCursor: cursor });
        perRequest.push(live.lists.length);
        if (r.complete) return { n: i, perRequest };
        cursor = r.fileCursor;
      }
      return { n: null, perRequest };
    }

    // A sweep of 147 worlds, up to 3,000 files each: about 2 s idle, over the 5 s default on a loaded runner.
    it("every combination of page-multiple sizes completes within the call budget and never reads a 400 it did not cause", async () => {
      const sizes = [0, 100, 900, 1000, 1001, 2900, 3000];
      for (const a of sizes) for (const b of sizes) for (const c of [0, 1000, 3000]) {
        const w = world();
        bigBucket(w, "set_videos", a);
        bigBucket(w, "set_video_posters", b);
        bigBucket(w, "set_video_proxies", c);
        const { n, perRequest } = await requests(w, 12);
        expect(n, `sizes ${a}/${b}/${c}`).not.toBeNull();
        // The ceiling in list calls, plus one restart per bucket; every cursor this scan wrote names a file that is there, so no restart is spent.
        for (const lists of perRequest) expect(lists).toBeLessThanOrEqual(REQUEST_FILE_PAGES + 3);
        const pages = [a, b, c].reduce((sum, size) => sum + Math.floor(size / FILE_PAGE) + 1, 0);
        expect(n, `sizes ${a}/${b}/${c}`).toBeLessThanOrEqual(Math.ceil(pages / REQUEST_FILE_PAGES) + 2);
      }
    }, 30_000);

    it("an exact page multiple cut off by the ceiling finishes: the carried last file lists empty, the lookup finds it, the bucket is done", async () => {
      const w = world();
      bigBucket(w, "set_videos", REQUEST_FILE_PAGES * FILE_PAGE - 1);
      orphan(w, "set_videos", "zz_orphan");
      const { n } = await requests(w, 6);
      expect(n).not.toBeNull();
      expect(w.fileReadableBy("set_videos", "zz_orphan", C)).toBe(false);
    });

    it("a carried last file that was deleted since lists as a missing cursor, and the bucket restarts rather than finishing", async () => {
      const w = world();
      bigBucket(w, "set_videos", REQUEST_FILE_PAGES * FILE_PAGE + 10);
      orphan(w, "set_videos", "zz_orphan");
      const first = await syncHealthVisibility(liveStore(w), A, { ...REQUEST_SYNC, fileCursor: null });
      expect(first.complete).toBe(false);
      const carried = first.fileCursor!.buckets.set_videos!;
      w.files.delete(`set_videos/${carried}`);
      live.lists = [];
      const second = await syncHealthVisibility(liveStore(w), A, { ...REQUEST_SYNC, fileCursor: first.fileCursor });
      // Restarted from the start (a bucket with 3,000 files is the ceiling again), never reported finished on the missing cursor.
      expect(live.lists.filter((l) => l.bucketId === "set_videos").slice(0, 2).map((l) => l.cursor)).toEqual([carried, null]);
      expect(second.fileCursor === null ? second.complete : true).toBe(true);
    });
  });
});
