import {
  forgetUpload,
  markHeld,
  parkUpload,
  parkedUploads,
  pendingUploads,
  recordAttempt,
  refundAttempt,
  rememberUpload,
  stampStartedAt,
  unparkUpload,
  type PendingUpload,
} from "./pending-store";
import { PARK_AFTER_MS, isParked, shouldPark } from "./park";

/**
 * jsdom has no IndexedDB, and the repo keeps its dependencies few on purpose,
 * so this is a minimal in-memory stand-in for the four calls pending-store
 * makes (open, transaction, get/getAll/put/delete). It fires callbacks
 * asynchronously, like the real thing, and completes a transaction once its
 * requests have drained.
 */
function fakeIndexedDb() {
  const rows = new Map<string, unknown>();
  const request = <T>(tx: { track: () => () => void }, work: () => T) => {
    const done = tx.track();
    const req: { result?: T; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
    setTimeout(() => {
      req.result = work();
      req.onsuccess?.();
      done();
    }, 0);
    return req;
  };
  const open = () => {
    const req: { result?: unknown; onupgradeneeded?: () => void; onsuccess?: () => void } = {};
    const db = {
      objectStoreNames: { contains: () => true },
      createObjectStore: () => ({}),
      close: () => {},
      transaction: () => {
        let pending = 0;
        const tx: {
          oncomplete?: () => void;
          track: () => () => void;
          objectStore: () => unknown;
        } = {
          track: () => {
            pending += 1;
            return () => {
              pending -= 1;
              setTimeout(() => pending === 0 && tx.oncomplete?.(), 0);
            };
          },
          objectStore: () => ({
            put: (value: PendingUpload) => request(tx, () => void rows.set(value.fileId, structuredCloneKeepingBlob(value))),
            get: (key: string) => request(tx, () => rows.get(key)),
            getAll: () => request(tx, () => [...rows.values()]),
            delete: (key: string) => request(tx, () => void rows.delete(key)),
          }),
        };
        setTimeout(() => pending === 0 && tx.oncomplete?.(), 0);
        return tx;
      },
    };
    req.result = db;
    setTimeout(() => req.onsuccess?.(), 0);
    return req;
  };
  return { rows, indexedDB: { open } };
}

// A shallow copy is enough: the entries are flat and the Blob is kept by reference.
const structuredCloneKeepingBlob = <T extends object>(value: T): T => ({ ...value });

const DAY = 24 * 60 * 60 * 1000;
const entry = (over: Partial<PendingUpload> = {}): PendingUpload => ({
  fileId: "file-1",
  setId: "set-1",
  athleteId: "joey",
  name: "clip.mp4",
  type: "video/mp4",
  size: 10,
  blob: new Blob(["x"]),
  startedAt: 1_000,
  attempts: 1,
  ...over,
});

let fake: ReturnType<typeof fakeIndexedDb>;
beforeEach(() => {
  fake = fakeIndexedDb();
  vi.stubGlobal("indexedDB", fake.indexedDB);
});
afterEach(() => vi.unstubAllGlobals());

const read = async (id = "file-1") => (await pendingUploads()).find((upload) => upload.fileId === id);

describe("the pending store, as before", () => {
  it("remembers, lists, counts attempts and forgets", async () => {
    await rememberUpload(entry());
    expect(await read()).toMatchObject({ attempts: 1 });
    await recordAttempt("file-1");
    expect(await read()).toMatchObject({ attempts: 2 });
    await refundAttempt("file-1");
    expect(await read()).toMatchObject({ attempts: 1 });
    await forgetUpload("file-1");
    expect(await pendingUploads()).toEqual([]);
  });
});

describe("parking", () => {
  it("marks a clip parked and keeps everything else, the blob included", async () => {
    const blob = new Blob(["kept"]);
    await rememberUpload(entry({ blob, attempts: 7 }));
    await parkUpload("file-1", 5_000);

    const stored = await read();
    expect(stored).toMatchObject({ parkedAt: 5_000, attempts: 7, startedAt: 1_000 });
    expect(stored?.blob).toBe(blob);
    expect(isParked(stored!)).toBe(true);
  });

  it("keeps the first parked time when parked again, and ignores a clip that is gone", async () => {
    await rememberUpload(entry());
    await parkUpload("file-1", 5_000);
    await parkUpload("file-1", 9_000);
    expect((await read())?.parkedAt).toBe(5_000);
    await expect(parkUpload("missing", 1)).resolves.toBeUndefined();
    expect(await pendingUploads()).toHaveLength(1);
  });

  it("lists only parked clips", async () => {
    await rememberUpload(entry({ fileId: "live" }));
    await rememberUpload(entry({ fileId: "stuck" }));
    await parkUpload("stuck", 5_000);

    expect((await parkedUploads()).map((upload) => upload.fileId)).toEqual(["stuck"]);
  });

  it("un-parks: clears the parked time, restarts the age clock, keeps the recording time and the blob", async () => {
    const start = 1_000;
    await rememberUpload(entry({ startedAt: start }));
    await parkUpload("file-1", start + PARK_AFTER_MS);
    const retryAt = start + 20 * DAY;
    await unparkUpload("file-1", retryAt);

    const stored = (await read())!;
    expect(isParked(stored)).toBe(false);
    expect("parkedAt" in stored).toBe(false);
    expect(stored).toMatchObject({ startedAt: start, unparkedAt: retryAt });
    // Not parked again at once, though it was started 20 days ago...
    expect(shouldPark(stored, retryAt + DAY)).toBe(false);
    // ...and parked once a full limit has passed since the retry.
    expect(shouldPark(stored, retryAt + PARK_AFTER_MS)).toBe(true);
  });

  it("un-park does nothing to a clip that is not parked, so a stray call cannot reset its clock", async () => {
    await rememberUpload(entry());
    await unparkUpload("file-1", 99_000);
    expect(await read()).not.toHaveProperty("unparkedAt");
  });
});

describe("a clip held for health consent", () => {
  it("gets its age clock moved on, and nothing else changes", async () => {
    await rememberUpload(entry({ attempts: 3 }));
    await markHeld("file-1", 50_000);

    const stored = (await read())!;
    expect(stored).toMatchObject({ heldAt: 50_000, attempts: 3, startedAt: 1_000 });
    expect(isParked(stored)).toBe(false);
    expect(shouldPark(stored, 50_000 + DAY)).toBe(false);
  });

  it("is left alone when parked or gone", async () => {
    await rememberUpload(entry());
    await parkUpload("file-1", 5_000);
    await markHeld("file-1", 50_000);
    expect(await read()).not.toHaveProperty("heldAt");
    await expect(markHeld("missing", 1)).resolves.toBeUndefined();
  });
});

describe("an entry with no usable start time", () => {
  it("gets one, and a real start time is never overwritten", async () => {
    const legacy = entry() as Partial<PendingUpload>;
    delete legacy.startedAt;
    await rememberUpload(legacy as PendingUpload);
    await rememberUpload(entry({ fileId: "real", startedAt: 1_234 }));

    await stampStartedAt("file-1", 8_000);
    await stampStartedAt("real", 8_000);

    expect((await read("file-1"))?.startedAt).toBe(8_000);
    expect((await read("real"))?.startedAt).toBe(1_234);
  });
});

describe("a browser with no IndexedDB", () => {
  it("costs resume, never throws", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(parkUpload("file-1", 1)).resolves.toBeUndefined();
    await expect(unparkUpload("file-1", 1)).resolves.toBeUndefined();
    await expect(stampStartedAt("file-1", 1)).resolves.toBeUndefined();
    expect(await parkedUploads()).toEqual([]);
  });
});
