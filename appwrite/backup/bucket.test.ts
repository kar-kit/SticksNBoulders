import { createHash } from "node:crypto";
import {
  APPWRITE_ID,
  TransientDownloadError,
  backoffMs,
  dumpBuckets,
  isComplete,
  listBucket,
  type BlobStore,
  type BucketSource,
  type SourceFile,
} from "./bucket";
import type { PageStart } from "./dump";
import type { BackupFile } from "./types";

const clip = (id: string, overrides: Partial<SourceFile> = {}): SourceFile => ({
  $id: id,
  bucketId: "set_videos",
  $permissions: [`read("user:joey")`, `read("team:circle_joey")`],
  $createdAt: "2026-10-01T10:00:00.000Z",
  $updatedAt: "2026-10-01T10:01:00.000Z",
  name: `${id}.mov`,
  mimeType: "video/quicktime",
  sizeOriginal: 4,
  chunksTotal: 1,
  chunksUploaded: 1,
  ...overrides,
});

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function* bodyOf(bytes: Uint8Array) {
  yield bytes;
}

/**
 * What the server does on one download attempt of a file.
 *
 * - "ok": honours the range asked for (206 from `from`, or 200 from zero).
 * - "ignoreRange": answers 200 with the whole file, whatever was asked.
 * - "short": sends from `from` but drops the last byte, then ends cleanly.
 * - "524": Cloudflare gave up on the origin.
 * - { stallAfter: n }: sends n bytes from `from`, then goes quiet until the
 *   idle timer aborts it.
 */
type Attempt = "ok" | "ignoreRange" | "short" | "524" | { stallAfter: number };

/**
 * A bucket that caps pages like Appwrite does, and serves each file's bytes
 * from `content`. `script` says what each download attempt of a file does,
 * in order, falling back to "ok" once it runs out.
 */
function fakeBucket(
  files: SourceFile[],
  options: {
    cap?: number;
    content?: Record<string, Uint8Array>;
    script?: Record<string, Attempt[]>;
    gone?: string[];
  } = {},
): BucketSource & { downloads: string[]; ranges: number[]; starts: PageStart[] } {
  const cap = options.cap ?? 100;
  const downloads: string[] = [];
  const ranges: number[] = [];
  const starts: PageStart[] = [];
  const script = Object.fromEntries(Object.entries(options.script ?? {}).map(([k, v]) => [k, [...v]]));

  const downloadFrom: BucketSource["downloadFrom"] = async (_bucketId, fileId, from) => {
    downloads.push(fileId);
    ranges.push(from);
    if (options.gone?.includes(fileId)) return null;
    const bytes = options.content?.[fileId] ?? new Uint8Array([1, 2, 3, 4]);
    const attempt = script[fileId]?.shift() ?? "ok";
    if (attempt === "524") throw new TransientDownloadError(`Download of set_videos/${fileId} failed: HTTP 524.`);
    if (attempt === "ignoreRange") return { body: bodyOf(bytes), start: 0 };
    if (attempt === "short") return { body: bodyOf(bytes.slice(from, bytes.length - 1)), start: from };
    if (attempt === "ok") return { body: bodyOf(bytes.slice(from)), start: from };
    const sent = bytes.slice(from, from + attempt.stallAfter);
    async function* stalls() {
      yield sent;
      throw new TransientDownloadError(`Download of set_videos/${fileId} stalled mid-body: no bytes for 60000ms`);
    }
    return { body: stalls(), start: from };
  };

  return {
    downloads,
    ranges,
    starts,
    bucketIds: () => ["set_videos"],
    async filePage(_bucketId, start) {
      let from = 0;
      if (start && "cursorAfter" in start) {
        // Appwrite validates a cursor as a UID and refuses anything else.
        if (!APPWRITE_ID.test(start.cursorAfter)) throw new Error("Invalid cursor (general_query_invalid)");
        from = files.findIndex((f) => f.$id === start.cursorAfter) + 1;
      } else if (start && "offset" in start) {
        from = start.offset;
      }
      starts.push(start);
      return { total: files.length, files: files.slice(from, from + cap) };
    },
    downloadFrom,
    async download(bucketId, fileId) {
      return (await downloadFrom(bucketId, fileId, 0))?.body ?? null;
    },
  };
}

/** A store in Maps, with the same rules as the disk one: whole blobs under their name, resumable partials beside. */
function memoryStore(initial: Record<string, Uint8Array> = {}): BlobStore & {
  blobs: Map<string, Uint8Array>;
  partials: Map<string, Uint8Array>;
  hashed: string[];
} {
  const blobs = new Map(Object.entries(initial));
  const partials = new Map<string, Uint8Array>();
  const hashed: string[] = [];
  const k = (bucketId: string, fileId: string) => `${bucketId}/${fileId}`;
  return {
    blobs,
    partials,
    hashed,
    async size(bucketId, fileId) {
      return blobs.get(k(bucketId, fileId))?.length ?? null;
    },
    async hash(bucketId, fileId) {
      hashed.push(k(bucketId, fileId));
      return sha(blobs.get(k(bucketId, fileId))!);
    },
    async remove(bucketId, fileId) {
      blobs.delete(k(bucketId, fileId));
    },
    async partialSize(bucketId, fileId) {
      return partials.get(k(bucketId, fileId))?.length ?? 0;
    },
    async discardPartial(bucketId, fileId) {
      partials.delete(k(bucketId, fileId));
    },
    async put(bucketId, fileId, body, expectedBytes, options = {}) {
      const key = k(bucketId, fileId);
      let bytes = options.append ? (partials.get(key) ?? new Uint8Array()) : new Uint8Array();
      partials.set(key, bytes);
      for await (const chunk of body) {
        const next = new Uint8Array(bytes.length + chunk.length);
        next.set(bytes);
        next.set(chunk, bytes.length);
        bytes = next;
        partials.set(key, bytes);
      }
      if (bytes.length !== expectedBytes) {
        if (bytes.length > expectedBytes) partials.delete(key);
        return { ok: false, bytes: bytes.length };
      }
      partials.delete(key);
      blobs.set(key, bytes);
      return { ok: true, sha256: sha(bytes) };
    },
  };
}

/** Records each backoff wait instead of sleeping through it. */
function noWait() {
  const waits: number[] = [];
  return { waits, delay: async (retry: number) => void waits.push(retry) };
}

const none = new Map<string, BackupFile>();

describe("listing a bucket", () => {
  it("pages past the server's cap", async () => {
    const files = Array.from({ length: 23 }, (_, i) => clip(`c${String(i).padStart(2, "0")}`));
    expect(await listBucket(fakeBucket(files, { cap: 5 }), "set_videos")).toHaveLength(23);
  });

  it("lists past a file id Appwrite will not take as a cursor, by offset", async () => {
    const long = (i: number) => `${"f".repeat(20)}_${String(i).padStart(23, "0")}`;
    const files = Array.from({ length: 150 }, (_, i) => clip(long(i)));
    const source = fakeBucket(files);

    expect(await listBucket(source, "set_videos")).toHaveLength(150);
    expect(source.starts).toEqual([null, { offset: 100 }]);
  });

  it("keeps the cursor for ordinary file ids, and asks nothing more after a short last page", async () => {
    const files = Array.from({ length: 150 }, (_, i) => clip(`c${String(i).padStart(3, "0")}`));
    const source = fakeBucket(files);

    expect(await listBucket(source, "set_videos")).toHaveLength(150);
    expect(source.starts).toEqual([null, { cursorAfter: "c099" }]);
  });

  it("still refuses to make a path of a file id that is not an Appwrite id", async () => {
    const long = `${"f".repeat(20)}_${"0".repeat(23)}`;
    await expect(dumpBuckets(fakeBucket([clip(long)]), memoryStore(), none)).rejects.toThrow(/not an Appwrite id/);
  });

  it("refuses a short listing, because the sweep would read it as orphans", async () => {
    const source = fakeBucket([clip("a")]);
    source.filePage = async () => ({ total: 3, files: [] });
    await expect(listBucket(source, "set_videos")).rejects.toThrow(/collected 0 of 3/);
  });
});

describe("dumping a bucket", () => {
  it("copies every complete clip with its permissions and the hash of what was written", async () => {
    const bytes = new Uint8Array([9, 8, 7, 6]);
    const store = memoryStore();

    const dump = await dumpBuckets(fakeBucket([clip("a")], { content: { a: bytes } }), store, none);

    expect(dump.files).toEqual([
      expect.objectContaining({
        $id: "a",
        bucketId: "set_videos",
        $permissions: [`read("user:joey")`, `read("team:circle_joey")`],
        sizeOriginal: 4,
        sha256: sha(bytes),
      }),
    ]);
    expect(store.blobs.get("set_videos/a")).toEqual(bytes);
    expect(dump.buckets).toEqual([{ id: "set_videos", files: 1, bytes: 4, incomplete: [] }]);
  });

  it("names an upload still in flight and does not copy it", async () => {
    // The athlete lost signal two chunks in. The phone still has the clip and
    // will finish it; a backup of half a video is not a backup of anything.
    const source = fakeBucket([clip("partial", { chunksTotal: 4, chunksUploaded: 2, sizeOriginal: 20_000_000 })]);

    const dump = await dumpBuckets(source, memoryStore(), none);

    expect(dump.files).toEqual([]);
    expect(dump.buckets[0].incomplete).toEqual(["partial"]);
    expect(source.downloads).toEqual([]);
  });

  it("does not fetch a clip an earlier dump already holds", async () => {
    const store = memoryStore({ "set_videos/a": new Uint8Array([1, 2, 3, 4]) });
    const earlier = new Map([["set_videos/a", { ...clip("a"), sha256: "earlier-hash" } as BackupFile]]);
    const source = fakeBucket([clip("a")]);

    const dump = await dumpBuckets(source, store, earlier);

    expect(source.downloads).toEqual([]);
    expect(dump.files[0].sha256).toBe("earlier-hash");
    expect(dump.reused).toBe(1);
  });

  it("fetches again when the stored copy is the wrong size", async () => {
    const store = memoryStore({ "set_videos/a": new Uint8Array([1, 2]) });
    const earlier = new Map([["set_videos/a", { ...clip("a"), sha256: "earlier-hash" } as BackupFile]]);
    const source = fakeBucket([clip("a")]);

    const dump = await dumpBuckets(source, store, earlier);

    expect(source.downloads).toEqual(["a"]);
    expect(dump.files[0].sha256).toBe(sha(new Uint8Array([1, 2, 3, 4])));
  });

  it("adopts a whole copy an unfinished run left behind, hashing it from the store", async () => {
    // A run died after renaming this clip into place but before its manifest.
    // The store renames only a whole copy, so the right size is the proof.
    const bytes = new Uint8Array([5, 6, 7, 8]);
    const store = memoryStore({ "set_videos/a": bytes });
    const source = fakeBucket([clip("a")]);

    const dump = await dumpBuckets(source, store, none);

    expect(source.downloads).toEqual([]);
    expect(store.hashed).toEqual(["set_videos/a"]);
    expect(dump.files[0].sha256).toBe(sha(bytes));
    expect(dump.adopted).toBe(1);
    expect(dump.downloaded).toBe(0);
  });

  it("deletes and fetches again a leftover copy of the wrong size", async () => {
    const store = memoryStore({ "set_videos/a": new Uint8Array([1, 2]) });
    const source = fakeBucket([clip("a")]);

    const dump = await dumpBuckets(source, store, none);

    expect(source.downloads).toEqual(["a"]);
    expect(store.blobs.get("set_videos/a")).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(dump.adopted).toBe(0);
    expect(dump.downloaded).toBe(1);
  });

  it("resumes a stalled clip with a range request into the same partial copy", async () => {
    const bytes = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const source = fakeBucket([clip("a", { sizeOriginal: 10 })], {
      content: { a: bytes },
      script: { a: [{ stallAfter: 4 }, "ok"] },
    });
    const store = memoryStore();
    const wait = noWait();

    const dump = await dumpBuckets(source, store, none, () => {}, { delay: wait.delay });

    expect(source.ranges).toEqual([0, 4]);
    expect(store.blobs.get("set_videos/a")).toEqual(bytes);
    expect(store.partials.size).toBe(0);
    expect(dump.files[0].sha256).toBe(sha(bytes));
    expect(wait.waits).toEqual([1]);
  });

  it("restarts from zero when the server answers a range with the whole file", async () => {
    const bytes = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const source = fakeBucket([clip("a", { sizeOriginal: 10 })], {
      content: { a: bytes },
      script: { a: [{ stallAfter: 4 }, "ignoreRange"] },
    });
    const store = memoryStore();
    const messages: string[] = [];

    const dump = await dumpBuckets(source, store, none, (m) => messages.push(m), noWait());

    expect(source.ranges).toEqual([0, 4]);
    // Not 14 bytes: the whole body replaced the partial rather than joining it.
    expect(store.blobs.get("set_videos/a")).toEqual(bytes);
    expect(dump.files[0].sha256).toBe(sha(bytes));
    expect(messages.some((m) => m.startsWith("restart"))).toBe(true);
  });

  it("retries a 524 and then copies the clip", async () => {
    const source = fakeBucket([clip("a")], { script: { a: ["524", "ok"] } });
    const store = memoryStore();

    const dump = await dumpBuckets(source, store, none, () => {}, noWait());

    expect(source.ranges).toEqual([0, 0]);
    expect(store.blobs.get("set_videos/a")).toHaveLength(4);
    expect(dump.downloaded).toBe(1);
  });

  it("resumes a clip that came back short", async () => {
    const source = fakeBucket([clip("a")], { script: { a: ["short"] } });
    const store = memoryStore();

    const dump = await dumpBuckets(source, store, none, () => {}, noWait());

    expect(source.ranges).toEqual([0, 3]);
    expect(store.blobs.get("set_videos/a")).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(dump.files).toHaveLength(1);
  });

  it("fails the dump after the last retry, with backoff between, and leaves nothing behind", async () => {
    const source = fakeBucket([clip("a")], { script: { a: Array<Attempt>(6).fill("524") } });
    const store = memoryStore();
    const wait = noWait();

    await expect(dumpBuckets(source, store, none, () => {}, { delay: wait.delay })).rejects.toThrow(
      /set_videos\/a failed 6 times; the last: .*HTTP 524.*Refusing to write a dump missing a clip/,
    );
    expect(source.downloads).toHaveLength(6);
    expect(wait.waits).toEqual([1, 2, 3, 4, 5]);
    expect(store.blobs.size).toBe(0);
    expect(store.partials.size).toBe(0);
  });

  it("fails loudly when a clip is short on every attempt", async () => {
    const source = fakeBucket([clip("a")], { script: { a: Array<Attempt>(6).fill("short") } });
    const store = memoryStore();

    await expect(dumpBuckets(source, store, none, () => {}, noWait())).rejects.toThrow(/failed 6 times/);
    expect(store.blobs.size).toBe(0);
  });

  it("does not retry what is not transient", async () => {
    const source = fakeBucket([clip("a")]);
    source.downloadFrom = async () => {
      throw new Error("Download of set_videos/a failed: HTTP 401.");
    };
    await expect(dumpBuckets(source, memoryStore(), none, () => {}, noWait())).rejects.toThrow(/HTTP 401/);
  });

  it("backs off 1s, 2s, 4s, 8s, 16s", () => {
    expect([1, 2, 3, 4, 5].map(backoffMs)).toEqual([1000, 2000, 4000, 8000, 16000]);
  });

  it("records a clip deleted between listing and fetching, rather than failing", async () => {
    const source = fakeBucket([clip("a"), clip("b")], { gone: ["a"] });

    const dump = await dumpBuckets(source, memoryStore(), none);

    expect(dump.vanished).toEqual(["set_videos/a"]);
    expect(dump.files.map((f) => f.$id)).toEqual(["b"]);
    expect(dump.buckets[0].files).toBe(1);
  });

  it("still records a 404 as vanished, and keeps no partial", async () => {
    const source = fakeBucket([clip("a")], { gone: ["a"] });
    const store = memoryStore();

    const dump = await dumpBuckets(source, store, none, () => {}, noWait());

    expect(dump.vanished).toEqual(["set_videos/a"]);
    expect(source.downloads).toEqual(["a"]);
    expect(store.partials.size).toBe(0);
  });

  it("refuses an id that would escape the store", async () => {
    await expect(dumpBuckets(fakeBucket([clip("../../etc")]), memoryStore(), none)).rejects.toThrow(
      /not an Appwrite id/,
    );
  });
});

describe("an upload is complete", () => {
  it("only when every chunk has landed", () => {
    expect(isComplete({ chunksTotal: 3, chunksUploaded: 3 })).toBe(true);
    expect(isComplete({ chunksTotal: 3, chunksUploaded: 2 })).toBe(false);
    expect(isComplete({ chunksTotal: 1, chunksUploaded: 0 })).toBe(false);
  });
});
