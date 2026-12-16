import {
  NOTICE_PRUNE_AFTER_DAYS,
  NOTICES_DB,
  acknowledgeDeletionNotice,
  noticeFor,
  pendingDeletionNotices,
  pruneDeletionNotices,
  writeDeletionNotice,
  type DeletionNotice,
} from "./deletion-notices";
import { fakeIndexedDb, type FakeIndexedDb } from "./idb-fake.testkit";
import type { PendingUpload } from "./pending-store";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);

const notice = (over: Partial<DeletionNotice> = {}): DeletionNotice => ({
  id: "file-1",
  athleteId: "joey",
  setId: "set-1",
  clipStartedAt: NOW - 20 * DAY,
  deletedAt: NOW,
  reason: "max-attempts",
  acknowledged: false,
  ...over,
});

let fake: FakeIndexedDb;
beforeEach(() => {
  fake = fakeIndexedDb();
  vi.stubGlobal("indexedDB", fake.indexedDB);
});
afterEach(() => vi.unstubAllGlobals());

describe("building a notice from a pending clip", () => {
  const entry = (over: Partial<PendingUpload> = {}): PendingUpload => ({
    fileId: "file-1",
    setId: "set-1",
    athleteId: "joey",
    name: "Joey Bloggs squat.mp4",
    type: "video/mp4",
    size: 10,
    blob: new Blob(["video bytes"]),
    startedAt: 1_000,
    attempts: 100,
    ...over,
  });

  it("carries what the card needs to name the clip and open the attach flow for its set", () => {
    const built = noticeFor(entry({ setLabel: { exerciseName: "Squat", setNumber: 3 } }), NOW, "max-attempts");
    expect(built).toEqual({
      id: "file-1",
      athleteId: "joey",
      setId: "set-1",
      setLabel: { exerciseName: "Squat", setNumber: 3 },
      clipStartedAt: 1_000,
      deletedAt: NOW,
      reason: "max-attempts",
      acknowledged: false,
    });
  });

  it("never carries the video, the file name, the type, the size or anything token-like", () => {
    const built = noticeFor(entry(), NOW, "max-attempts") as unknown as Record<string, unknown>;
    expect(Object.keys(built).sort()).toEqual(
      ["acknowledged", "athleteId", "clipStartedAt", "deletedAt", "id", "reason", "setId"].sort(),
    );
    expect(JSON.stringify(built)).not.toContain("Bloggs");
  });

  it("allows an unknown start time, for an entry from an older build", () => {
    const legacy = entry() as Partial<PendingUpload>;
    delete legacy.startedAt;
    expect(noticeFor(legacy as PendingUpload, NOW, "max-attempts").clipStartedAt).toBeNull();
    expect(noticeFor(entry({ startedAt: Number.NaN }), NOW, "max-attempts").clipStartedAt).toBeNull();
  });
});

describe("writing a notice", () => {
  it("stores it in a database of its own, and says so with true", async () => {
    expect(await writeDeletionNotice(notice())).toBe(true);
    expect(fake.rows(NOTICES_DB, "notices").get("file-1")).toMatchObject({ athleteId: "joey", setId: "set-1" });
    // The database that holds the video blobs is never opened for this.
    expect(fake.rows("snb-video", "pending").size).toBe(0);
  });

  it("is idempotent and keeps the first deletion time and any acknowledgement", async () => {
    await writeDeletionNotice(notice({ deletedAt: NOW }));
    await acknowledgeDeletionNotice("joey", "file-1", () => NOW + DAY);
    expect(await writeDeletionNotice(notice({ deletedAt: NOW + 5 * DAY }))).toBe(true);

    expect(fake.rows(NOTICES_DB, "notices").get("file-1")).toMatchObject({
      deletedAt: NOW,
      acknowledged: true,
    });
    expect(fake.rows(NOTICES_DB, "notices").size).toBe(1);
  });

  it("says false, never true, when the notice could not be stored", async () => {
    fake.failWrites(NOTICES_DB, true);
    expect(await writeDeletionNotice(notice())).toBe(false);
    expect(fake.rows(NOTICES_DB, "notices").size).toBe(0);
  });

  it("says false when the browser has no IndexedDB", async () => {
    vi.stubGlobal("indexedDB", undefined);
    expect(await writeDeletionNotice(notice())).toBe(false);
  });
});

describe("reading notices", () => {
  it("lists an athlete's unacknowledged notices, oldest deletion first", async () => {
    await writeDeletionNotice(notice({ id: "b", deletedAt: NOW }));
    await writeDeletionNotice(notice({ id: "a", deletedAt: NOW - DAY }));
    await writeDeletionNotice(notice({ id: "c", athleteId: "someone-else" }));
    await writeDeletionNotice(notice({ id: "d", acknowledged: true }));

    expect((await pendingDeletionNotices("joey")).map((n) => n.id)).toEqual(["a", "b"]);
    expect((await pendingDeletionNotices("someone-else")).map((n) => n.id)).toEqual(["c"]);
  });

  it("is empty with no IndexedDB", async () => {
    vi.stubGlobal("indexedDB", undefined);
    expect(await pendingDeletionNotices("joey")).toEqual([]);
  });
});

describe("acknowledging a notice", () => {
  it("marks it acknowledged and drops it from the list", async () => {
    await writeDeletionNotice(notice());
    expect(await acknowledgeDeletionNotice("joey", "file-1", () => NOW + 1)).toBe(true);
    expect(await pendingDeletionNotices("joey")).toEqual([]);
    expect(fake.rows(NOTICES_DB, "notices").get("file-1")).toMatchObject({ acknowledged: true, acknowledgedAt: NOW + 1 });
  });

  it("refuses another athlete's notice, or one that is not there, and changes nothing", async () => {
    await writeDeletionNotice(notice());
    expect(await acknowledgeDeletionNotice("someone-else", "file-1")).toBe(false);
    expect(await acknowledgeDeletionNotice("joey", "missing")).toBe(false);
    expect((await pendingDeletionNotices("joey")).map((n) => n.id)).toEqual(["file-1"]);
  });
});

describe("pruning", () => {
  it("removes acknowledged notices once the window has passed, on an injected clock", async () => {
    await writeDeletionNotice(notice({ id: "old" }));
    await writeDeletionNotice(notice({ id: "recent" }));
    await acknowledgeDeletionNotice("joey", "old", () => NOW);
    await acknowledgeDeletionNotice("joey", "recent", () => NOW + 6 * DAY);

    await pruneDeletionNotices(NOW + NOTICE_PRUNE_AFTER_DAYS * DAY);
    expect([...fake.rows(NOTICES_DB, "notices").keys()]).toEqual(["recent"]);
    await pruneDeletionNotices(NOW + 6 * DAY + NOTICE_PRUNE_AFTER_DAYS * DAY);
    expect(fake.rows(NOTICES_DB, "notices").size).toBe(0);
  });

  it("never removes a notice the athlete has not acknowledged, however old", async () => {
    await writeDeletionNotice(notice({ deletedAt: NOW - 400 * DAY }));
    await pruneDeletionNotices(NOW);
    expect(fake.rows(NOTICES_DB, "notices").size).toBe(1);
  });

  it("keeps an acknowledged notice with no acknowledgement time, rather than guess", async () => {
    await writeDeletionNotice(notice({ acknowledged: true }));
    await pruneDeletionNotices(NOW + 400 * DAY);
    expect(fake.rows(NOTICES_DB, "notices").size).toBe(1);
  });
});
