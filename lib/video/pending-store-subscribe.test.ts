import {
  forgetUpload,
  pendingUploads,
  markHeld,
  markPrompted,
  parkUpload,
  recordPassEnd,
  rememberUpload,
  stampStartedAt,
  subscribePendingUploads,
  unparkUpload,
  type PendingUpload,
} from "./pending-store";

/**
 * The change feed on the pending store: IndexedDB raises no events, so the
 * store itself says when it wrote. jsdom has no IndexedDB, so this is a
 * minimal in-memory stand-in for the calls pending-store makes, firing its
 * callbacks asynchronously and completing a transaction once its requests drain.
 */
function fakeIndexedDb() {
  const rows = new Map<string, PendingUpload>();
  const request = <T>(tx: { track: () => () => void }, work: () => T) => {
    const done = tx.track();
    const req: { result?: T; onsuccess?: () => void } = {};
    setTimeout(() => {
      req.result = work();
      req.onsuccess?.();
      done();
    }, 0);
    return req;
  };
  const open = () => {
    const req: { result?: unknown; onsuccess?: () => void } = {};
    req.result = {
      objectStoreNames: { contains: () => true },
      close: () => {},
      transaction: () => {
        let pending = 0;
        const tx: { oncomplete?: () => void; track: () => () => void; objectStore: () => unknown } = {
          track: () => {
            pending += 1;
            return () => {
              pending -= 1;
              setTimeout(() => pending === 0 && tx.oncomplete?.(), 0);
            };
          },
          objectStore: () => ({
            put: (value: PendingUpload) => request(tx, () => void rows.set(value.fileId, { ...value })),
            get: (key: string) => request(tx, () => rows.get(key)),
            getAll: () => request(tx, () => [...rows.values()]),
            delete: (key: string) => request(tx, () => void rows.delete(key)),
          }),
        };
        setTimeout(() => pending === 0 && tx.oncomplete?.(), 0);
        return tx;
      },
    };
    setTimeout(() => req.onsuccess?.(), 0);
    return req;
  };
  return { rows, indexedDB: { open } };
}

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

beforeEach(() => {
  vi.stubGlobal("indexedDB", fakeIndexedDb().indexedDB);
});
afterEach(() => vi.unstubAllGlobals());

describe("subscribePendingUploads", () => {
  it("fires once per write, after it has landed, so a re-read sees it", async () => {
    const seen: number[] = [];
    const unsubscribe = subscribePendingUploads(() => {
      void pendingUploads().then((all) => seen.push(all.length));
    });

    await rememberUpload(entry());
    await vi.waitFor(() => expect(seen).toEqual([1]));

    await forgetUpload("file-1");
    await vi.waitFor(() => expect(seen).toEqual([1, 0]));
    unsubscribe();
  });

  // Every writer that goes through the store's readwrite path notifies, so a
  // screen showing the pending count follows whichever one ran. Each case
  // seeds the entry it needs, then checks the feed fired once and the write landed.
  const writers: Array<{
    name: string;
    seed: Partial<PendingUpload>;
    write: () => Promise<void>;
    landed: (stored: PendingUpload) => boolean;
  }> = [
    {
      name: "recordPassEnd",
      seed: { attempts: 1 },
      write: () => recordPassEnd("file-1", { counted: true, uploadedCount: 3 }),
      landed: (stored) => stored.attempts === 2 && stored.chunksConfirmed === 3,
    },
    {
      name: "parkUpload",
      seed: {},
      write: () => parkUpload("file-1", 5_000),
      landed: (stored) => stored.parkedAt === 5_000,
    },
    {
      name: "unparkUpload",
      seed: { parkedAt: 4_000, attempts: 4 },
      write: () => unparkUpload("file-1", 6_000),
      landed: (stored) => stored.parkedAt === undefined && stored.unparkedAt === 6_000 && stored.attempts === 0,
    },
    {
      name: "stampStartedAt",
      seed: { startedAt: Number.NaN },
      write: () => stampStartedAt("file-1", 7_000),
      landed: (stored) => stored.startedAt === 7_000,
    },
    {
      name: "markHeld",
      seed: {},
      write: () => markHeld("file-1", 8_000),
      landed: (stored) => stored.heldAt === 8_000,
    },
    {
      name: "markPrompted",
      seed: {},
      write: () => markPrompted("file-1", 9_000),
      landed: (stored) => stored.promptedAt === 9_000,
    },
  ];

  it.each(writers)("$name is a write too: fires once, after it landed", async ({ seed, write, landed }) => {
    await rememberUpload(entry(seed));
    const seen: boolean[] = [];
    const unsubscribe = subscribePendingUploads(() => {
      void pendingUploads().then(([stored]) => seen.push(landed(stored)));
    });
    await write();
    await vi.waitFor(() => expect(seen).toEqual([true]));
    unsubscribe();
  });

  it("a writer that finds nothing to change still fires: the transaction was a write", async () => {
    // markHeld on a clip that is gone puts nothing, but it did open a readwrite
    // transaction; a spurious re-read is harmless, a missed one is not.
    const listener = vi.fn();
    const unsubscribe = subscribePendingUploads(listener);
    await markHeld("no-such-file", 1_000);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("does not fire for a read", async () => {
    await rememberUpload(entry());
    const listener = vi.fn();
    const unsubscribe = subscribePendingUploads(listener);
    await pendingUploads();
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("stops firing after unsubscribe", async () => {
    const listener = vi.fn();
    subscribePendingUploads(listener)();
    await rememberUpload(entry());
    expect(listener).not.toHaveBeenCalled();
  });

  it("a listener that throws costs neither the others nor the write", async () => {
    const bad = subscribePendingUploads(() => {
      throw new Error("boom");
    });
    const good = vi.fn();
    const unsubscribe = subscribePendingUploads(good);
    await expect(rememberUpload(entry())).resolves.toBeUndefined();
    expect(good).toHaveBeenCalledTimes(1);
    expect(await pendingUploads()).toHaveLength(1);
    bad();
    unsubscribe();
  });

  it("does not fire when the browser has no storage and nothing was written", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const listener = vi.fn();
    const unsubscribe = subscribePendingUploads(listener);
    await rememberUpload(entry());
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });
});
