// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHUNK_SIZE, restoreIdleTimeoutMs, uploadSequentially, type UploadOptions } from "./chunked-upload";

/**
 * The restore's sequential clip upload, against a fake fetch that plays
 * Appwrite: it records every chunk, counts requests in flight, and answers
 * with the file model's chunksUploaded / chunksTotal the way the SDK reads it.
 */

const CHUNK = 4;
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "snb-upload-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function clip(content: string) {
  const path = join(dir, "clip.mp4");
  await writeFile(path, content);
  return { bucketId: "set_videos", fileId: "clip1", name: "clip.mp4", permissions: ['read("user:joey")', 'read("team:t1")'], path };
}

interface Seen {
  headers: Record<string, string>;
  fileId: string;
  bytes: string;
  permissions: string[];
}

/** "stall" never answers but honours the abort, as undici does; "deaf" ignores it too. */
type Answer = (seen: Seen, call: number) => Response | Promise<Response> | "stall" | "deaf" | undefined;

/** A fake Appwrite. `answer` decides each response; by default every chunk is accepted. */
function server(answer?: Answer) {
  const seen: Seen[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fetchMock = vi.fn(async (url: string, init: RequestInit): Promise<Response> => {
    expect(url).toBe("http://127.0.0.1:85/v1/storage/buckets/set_videos/files");
    expect(init.method).toBe("POST");
    const form = init.body as FormData;
    const file = form.get("file") as File;
    const record: Seen = {
      headers: init.headers as Record<string, string>,
      fileId: form.get("fileId") as string,
      bytes: Buffer.from(await file.arrayBuffer()).toString(),
      permissions: form.getAll("permissions[]") as string[],
    };
    seen.push(record);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      // Long enough that a second request would overlap if one were sent.
      await new Promise((resolve) => setTimeout(resolve, 5));
      const custom = answer?.(record, seen.length);
      if (custom === "stall") {
        return await new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        });
      }
      if (custom === "deaf") {
        // Ignores the signal: only the uploader's own race can end this.
        return await new Promise<Response>(() => {});
      }
      if (custom) return await custom;
      return accepted(record);
    } finally {
      inFlight -= 1;
    }
  });
  return { seen, fetchMock, maxInFlight: () => maxInFlight };
}

/** The file model Appwrite returns: chunk index from the range, as the server does. */
function accepted(seen: Seen, uploaded?: number) {
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(seen.headers["content-range"] ?? "");
  const total = range ? Math.ceil(Number(range[3]) / CHUNK) : 1;
  const index = range ? Math.floor(Number(range[1]) / CHUNK) + 1 : 1;
  return Response.json({ $id: seen.fileId, chunksTotal: total, chunksUploaded: uploaded ?? index });
}

function options(fetchMock: unknown, over: Partial<UploadOptions> = {}): UploadOptions {
  return {
    endpoint: "http://127.0.0.1:85/v1",
    projectId: "snb",
    apiKey: "secret-key",
    chunkSize: CHUNK,
    idleTimeoutMs: 1000,
    delay: async () => {},
    fetch: fetchMock as typeof fetch,
    ...over,
  };
}

describe("uploadSequentially", () => {
  it("sends one chunk at a time, in order, with the SDK's headers and fields", async () => {
    const s = server();
    const outcome = await uploadSequentially(await clip("abcdefghij"), options(s.fetchMock));

    expect(outcome).toBe("created");
    expect(s.maxInFlight()).toBe(1);
    expect(s.seen.map((c) => c.bytes)).toEqual(["abcd", "efgh", "ij"]);
    expect(s.seen.map((c) => c.headers["content-range"])).toEqual([
      "bytes 0-3/10",
      "bytes 4-7/10",
      "bytes 8-9/10",
    ]);
    // x-appwrite-id on every chunk after the first, never on the first.
    expect(s.seen.map((c) => c.headers["x-appwrite-id"])).toEqual([undefined, "clip1", "clip1"]);
    for (const c of s.seen) {
      expect(c.fileId).toBe("clip1");
      expect(c.permissions).toEqual(['read("user:joey")', 'read("team:t1")']);
      expect(c.headers["x-appwrite-project"]).toBe("snb");
      expect(c.headers["x-appwrite-key"]).toBe("secret-key");
    }
  });

  it("keeps the key out of the URL and the body", async () => {
    const s = server();
    await uploadSequentially(await clip("abcdefghij"), options(s.fetchMock));
    for (const [url, init] of s.fetchMock.mock.calls) {
      expect(url).not.toContain("secret-key");
      for (const [, value] of (init.body as FormData).entries()) {
        if (typeof value === "string") expect(value).not.toContain("secret-key");
      }
    }
  });

  it("sends a file of one chunk or less whole, with no range, as the SDK does", async () => {
    const s = server();
    expect(await uploadSequentially(await clip("abc"), options(s.fetchMock))).toBe("created");
    expect(s.seen).toHaveLength(1);
    expect(s.seen[0].headers["content-range"]).toBeUndefined();
    expect(s.seen[0].headers["x-appwrite-id"]).toBeUndefined();
  });

  it("uses Appwrite's 5MB chunk by default", () => {
    expect(CHUNK_SIZE).toBe(5 * 1024 * 1024);
  });

  it("aborts a chunk that gets no answer, then re-sends that chunk and carries on", async () => {
    const s = server((_seen, call) => (call === 2 ? "stall" : undefined));
    const delay = vi.fn(async () => {});
    const started = Date.now();

    const outcome = await uploadSequentially(await clip("abcdefghij"), options(s.fetchMock, { idleTimeoutMs: 30, delay }));

    expect(outcome).toBe("created");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(s.seen.map((c) => c.headers["content-range"])).toEqual([
      "bytes 0-3/10",
      "bytes 4-7/10",
      "bytes 4-7/10",
      "bytes 8-9/10",
    ]);
    expect(delay).toHaveBeenCalledWith(1);
    expect(s.maxInFlight()).toBe(1);
  });

  it.each([500, 502, 503, 408, 429])("retries a chunk that meets HTTP %i", async (status) => {
    const s = server((_seen, call) => (call === 3 ? new Response("", { status }) : undefined));
    expect(await uploadSequentially(await clip("abcdefghij"), options(s.fetchMock))).toBe("created");
    expect(s.seen.map((c) => c.bytes)).toEqual(["abcd", "efgh", "ij", "ij"]);
  });

  it("retries a dropped connection", async () => {
    let dropped = false;
    const s = server();
    const flaky = vi.fn(async (url: string, init: RequestInit) => {
      if (!dropped) {
        dropped = true;
        throw new TypeError("fetch failed");
      }
      return s.fetchMock(url, init);
    });
    expect(await uploadSequentially(await clip("abcdefghij"), options(flaky))).toBe("created");
    expect(s.seen.map((c) => c.bytes)).toEqual(["abcd", "efgh", "ij"]);
  });

  it("counts a 409 on the first chunk as existed, and sends nothing more", async () => {
    const s = server(() => Response.json({ message: "exists", code: 409, type: "storage_file_already_exists" }, { status: 409 }));
    expect(await uploadSequentially(await clip("abcdefghij"), options(s.fetchMock))).toBe("existed");
    expect(s.seen).toHaveLength(1);
  });

  it("counts a 409 after an acknowledged chunk as created: the file finished while an answer was lost", async () => {
    const s = server((_seen, call) => {
      if (call === 3) return "deaf";
      if (call === 4) return new Response("{}", { status: 409 });
      return undefined;
    });
    const outcome = await uploadSequentially(await clip("abcdefghij"), options(s.fetchMock, { idleTimeoutMs: 30 }));
    expect(outcome).toBe("created");
  });

  it("resumes at the first unacknowledged chunk, not from the start", async () => {
    // Chunk 2 fails twice, then lands. Chunk 1 is never re-sent.
    const s = server((seen) =>
      seen.headers["content-range"] === "bytes 4-7/10" && s.seen.filter((c) => c.bytes === "efgh").length <= 2
        ? new Response("", { status: 503 })
        : undefined,
    );
    expect(await uploadSequentially(await clip("abcdefghij"), options(s.fetchMock))).toBe("created");
    expect(s.seen.map((c) => c.bytes)).toEqual(["abcd", "efgh", "efgh", "efgh", "ij"]);
  });

  it("fills in an earlier run's partial upload and stops once Appwrite says it is whole", async () => {
    // An earlier run left chunks 2 and 3; re-sending chunk 1 completes it.
    const s = server((seen) => accepted(seen, 3));
    expect(await uploadSequentially(await clip("abcdefghij"), options(s.fetchMock))).toBe("created");
    expect(s.seen).toHaveLength(1);
  });

  it("fails loudly once a chunk's retries run out, naming the file and chunk but not the key", async () => {
    const s = server((_seen, call) => (call >= 2 ? new Response("", { status: 500 }) : undefined));
    const error = await uploadSequentially(await clip("abcdefghij"), options(s.fetchMock, { retries: 5 })).catch(
      (e: unknown) => e as Error,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/set_videos\/clip1 failed at chunk 2 of 3 after 6 attempts.*HTTP 500/);
    expect((error as Error).message).not.toContain("secret-key");
    // One accepted chunk, then the first try and five retries of chunk 2. Chunk 3 never goes.
    expect(s.seen).toHaveLength(7);
    expect(s.seen.some((c) => c.bytes === "ij")).toBe(false);
  });

  it("does not retry a 4xx that is not a conflict", async () => {
    const s = server(() => Response.json({ message: "Invalid permissions", type: "user_unauthorized" }, { status: 401 }));
    await expect(uploadSequentially(await clip("abcdefghij"), options(s.fetchMock))).rejects.toThrow(
      /set_videos\/clip1.*HTTP 401\. Invalid permissions \(user_unauthorized\)/,
    );
    expect(s.seen).toHaveLength(1);
  });

  it("reads the idle timeout from SNB_RESTORE_IDLE_TIMEOUT_MS, 60s by default", () => {
    expect(restoreIdleTimeoutMs({})).toBe(60_000);
    expect(restoreIdleTimeoutMs({ SNB_RESTORE_IDLE_TIMEOUT_MS: "15000" })).toBe(15_000);
    expect(() => restoreIdleTimeoutMs({ SNB_RESTORE_IDLE_TIMEOUT_MS: "soon" })).toThrow(/whole number/);
    expect(() => restoreIdleTimeoutMs({ SNB_RESTORE_IDLE_TIMEOUT_MS: "0" })).toThrow(/whole number/);
  });
});
