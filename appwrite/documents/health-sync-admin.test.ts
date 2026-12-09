import { FileCursorNotFound } from "./health-sync";

/**
 * The admin store's file list, over a stand-in for the Storage SDK: a 404 on a
 * list is a bucket that is not there, or a cursor that is not there, and only
 * the first is "no files" (round-5 item 3).
 */

const storage = vi.hoisted(() => ({
  buckets: {} as Record<string, Array<{ $id: string; $permissions: string[] }>>,
  /** When set, every list fails with this code. */
  failWith: null as number | null,
}));

vi.mock("node-appwrite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node-appwrite")>()),
  Storage: class {
    listFiles = async ({ bucketId, queries }: { bucketId: string; queries: string[] }) => {
      if (storage.failWith !== null) throw Object.assign(new Error("storage down"), { code: storage.failWith });
      const all = storage.buckets[bucketId];
      if (!all) throw Object.assign(new Error("bucket not found"), { code: 404 });
      const cursor = queries.map((q) => JSON.parse(q) as { method: string; values: string[] }).find((q) => q.method === "cursorAfter")?.values[0];
      if (cursor !== undefined && !all.some((f) => f.$id === cursor)) throw Object.assign(new Error("document not found"), { code: 404 });
      const from = cursor === undefined ? 0 : all.findIndex((f) => f.$id === cursor) + 1;
      return { files: all.slice(from) };
    };
  },
}));

import { Client } from "node-appwrite";
import { adminHealthSyncStore } from "./health-sync-admin";

const store = () => adminHealthSyncStore(new Client(), { databaseId: "db" });

beforeEach(() => {
  storage.buckets = { set_videos: [{ $id: "f1", $permissions: [] }, { $id: "f2", $permissions: [] }] };
  storage.failWith = null;
});

describe("adminHealthSyncStore.filesPage", () => {
  it("lists a bucket, from a cursor that is there", async () => {
    expect((await store().filesPage("set_videos", null, 100)).map((f) => f.$id)).toEqual(["f1", "f2"]);
    expect((await store().filesPage("set_videos", "f1", 100)).map((f) => f.$id)).toEqual(["f2"]);
  });

  it("a bucket the instance does not have is no files, with or without a cursor", async () => {
    expect(await store().filesPage("set_video_proxies", null, 100)).toEqual([]);
    expect(await store().filesPage("set_video_proxies", "f1", 100)).toEqual([]);
  });

  it("a cursor that is not there in a bucket that is, is not an empty bucket", async () => {
    await expect(store().filesPage("set_videos", "gone", 100)).rejects.toBeInstanceOf(FileCursorNotFound);
  });

  it("any other failure is thrown, with or without a cursor", async () => {
    storage.failWith = 500;
    await expect(store().filesPage("set_videos", null, 100)).rejects.toMatchObject({ code: 500 });
    await expect(store().filesPage("set_videos", "f1", 100)).rejects.toMatchObject({ code: 500 });
  });
});
