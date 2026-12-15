import {
  forgetUpload,
  markHeld,
  markPrompted,
  parkUpload,
  parkedUploads,
  pendingUploads,
  recordPassEnd,
  rememberUpload,
  stampStartedAt,
  unparkUpload,
  type PendingUpload,
} from "./pending-store";
import { PARK_AFTER_MS, isParked, shouldPark } from "./park";

import { fakeIndexedDb } from "./idb-fake.testkit";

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

beforeEach(() => {
  vi.stubGlobal("indexedDB", fakeIndexedDb().indexedDB);
});
afterEach(() => vi.unstubAllGlobals());

const read = async (id = "file-1") => (await pendingUploads()).find((upload) => upload.fileId === id);

describe("the pending store, as before", () => {
  it("remembers, lists and forgets", async () => {
    await rememberUpload(entry());
    expect(await read()).toMatchObject({ attempts: 1, fileId: "file-1" });
    await forgetUpload("file-1");
    expect(await pendingUploads()).toEqual([]);
  });
});

describe("the end of a pass", () => {
  it("counts a counted failure and remembers how many chunks the server confirmed", async () => {
    await rememberUpload(entry({ attempts: 2 }));
    await recordPassEnd("file-1", { counted: true, uploadedCount: 3 });
    expect(await read()).toMatchObject({ attempts: 3, chunksConfirmed: 3 });
  });

  it("counts nothing for an uncounted pass, but still keeps the progress", async () => {
    await rememberUpload(entry({ attempts: 2 }));
    await recordPassEnd("file-1", { counted: false, uploadedCount: 5 });
    expect(await read()).toMatchObject({ attempts: 2, chunksConfirmed: 5 });
  });

  it("never lowers the confirmed count, because a failed lookup reads as zero", async () => {
    await rememberUpload(entry({ chunksConfirmed: 7 }));
    await recordPassEnd("file-1", { counted: true, uploadedCount: 0 });
    expect((await read())?.chunksConfirmed).toBe(7);
  });

  it("copes with an entry that has no attempts or confirmed count yet, and a clip that is gone", async () => {
    const legacy = entry() as Partial<PendingUpload>;
    delete legacy.attempts;
    await rememberUpload(legacy as PendingUpload);
    await recordPassEnd("file-1", { counted: true, uploadedCount: 1 });
    expect(await read()).toMatchObject({ attempts: 1, chunksConfirmed: 1 });
    await expect(recordPassEnd("missing", { counted: true, uploadedCount: 1 })).resolves.toBeUndefined();
    expect(await pendingUploads()).toHaveLength(1);
  });

  it("does not touch a parked clip's parked time or blob", async () => {
    const blob = new Blob(["kept"]);
    await rememberUpload(entry({ blob }));
    await parkUpload("file-1", 5_000);
    await recordPassEnd("file-1", { counted: true, uploadedCount: 1 });
    const stored = (await read())!;
    expect(stored.parkedAt).toBe(5_000);
    expect(stored.blob).toBe(blob);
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

  /**
   * A retried clip gets a fresh run at the cap, so retry-now is never a loop
   * without an end: 100 more counted failures and the cap deletes it (with a
   * notice). Without the reset a clip parked at 100 would be deleted on its
   * first pass back, untried. The confirmed-chunk mark stays: it is about the
   * file's progress on the server, not about attempts.
   */
  it("un-parking restarts the attempt count and keeps the confirmed chunks", async () => {
    await rememberUpload(entry({ attempts: 100, chunksConfirmed: 4 }));
    await parkUpload("file-1", 5_000);
    await unparkUpload("file-1", 6_000);
    expect(await read()).toMatchObject({ attempts: 0, chunksConfirmed: 4, unparkedAt: 6_000 });
  });

  it("un-park does nothing to a clip that is not parked, so a stray call cannot reset its clock", async () => {
    await rememberUpload(entry());
    await unparkUpload("file-1", 99_000);
    expect(await read()).not.toHaveProperty("unparkedAt");
  });
});

describe("a clip the popup has been shown for", () => {
  it("records when, keeping the latest time, and changes nothing else", async () => {
    const blob = new Blob(["kept"]);
    await rememberUpload(entry({ blob, attempts: 7 }));
    await parkUpload("file-1", 5_000);
    await markPrompted("file-1", 6_000);
    await markPrompted("file-1", 7_000);

    const stored = (await read())!;
    expect(stored).toMatchObject({ promptedAt: 7_000, parkedAt: 5_000, attempts: 7 });
    expect(stored.blob).toBe(blob);
  });

  it("survives retry-now: the athlete has seen the clip, and un-parking does not unsee it", async () => {
    await rememberUpload(entry());
    await parkUpload("file-1", 5_000);
    await markPrompted("file-1", 6_000);
    await unparkUpload("file-1", 7_000);
    expect(await read()).toMatchObject({ promptedAt: 6_000, unparkedAt: 7_000 });
  });

  it("does nothing for a clip that is gone", async () => {
    await expect(markPrompted("missing", 1)).resolves.toBeUndefined();
    expect(await pendingUploads()).toEqual([]);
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
