import { resumeInterruptedUploads, retryParkedUpload } from "./upload";
import { NOTICES_DB, acknowledgeDeletionNotice, pendingDeletionNotices } from "./deletion-notices";
import { fakeIndexedDb, type FakeIndexedDb } from "./idb-fake.testkit";
import { markParkedPrompted } from "./parked-prompt";
import { parkedUploads, pendingUploads, rememberUpload, type PendingUpload } from "./pending-store";

/**
 * The attempt cap against the real stores, over an in-memory IndexedDB. Only
 * the network, the offline queue and the poster are faked. What the mocked
 * suites cannot show is what survives a crash between the notice and the
 * delete, so that is what this file is for.
 */

const transport = vi.hoisted(() => ({ uploadResumable: vi.fn() }));
vi.mock("./resumable-upload", () => transport);
const offline = vi.hoisted(() => ({ enqueue: vi.fn() }));
vi.mock("@/lib/offline/client", () => offline);
vi.mock("./poster-upload", () => ({ startPoster: vi.fn(async () => null) }));

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const clock = () => NOW;
const stuck = { ok: false, retryable: true, message: "Upload did not finish", uploadedCount: 0 };

const entry = (over: Partial<PendingUpload> = {}): PendingUpload => ({
  fileId: "file-1",
  setId: "set-1",
  athleteId: "joey",
  name: "clip.mp4",
  type: "video/mp4",
  size: 10,
  blob: new Blob(["x"]),
  startedAt: NOW - 1000,
  attempts: 99,
  ...over,
});

let fake: FakeIndexedDb;
beforeEach(() => {
  vi.clearAllMocks();
  fake = fakeIndexedDb();
  vi.stubGlobal("indexedDB", fake.indexedDB);
  offline.enqueue.mockResolvedValue(undefined);
  transport.uploadResumable.mockResolvedValue(stuck);
});
afterEach(() => vi.unstubAllGlobals());

describe("hitting the cap, for real", () => {
  /**
   * Joey's rule: the athlete sees the "clips waiting" prompt before anything is
   * removed. A clip reaching 100 for the first time is parked, file kept.
   */
  it("parks a fresh clip when the 100th counted failure lands, keeps the file, and writes no notice", async () => {
    await rememberUpload(entry({ attempts: 99 }));

    expect(await resumeInterruptedUploads("joey", clock)).toEqual({ resumed: 0, failed: 1 });

    expect(await pendingUploads()).toHaveLength(1);
    expect((await parkedUploads()).map((upload) => upload.fileId)).toEqual(["file-1"]);
    expect(await pendingDeletionNotices("joey")).toEqual([]);
    // Parked, so the next app open does not retry it.
    transport.uploadResumable.mockClear();
    await resumeInterruptedUploads("joey", clock);
    expect(transport.uploadResumable).not.toHaveBeenCalled();
  });

  /**
   * The whole life of a stuck clip: parked at 100, the athlete chooses Try
   * again, 100 more counted failures, then the cap deletes it with a notice.
   * Retry-now is not a loop without an end.
   */
  it("parks at 100, is shown the popup, is retried by the athlete, and is deleted with a notice after 100 more", async () => {
    await rememberUpload(entry({ attempts: 99, setLabel: { exerciseName: "Squat", setNumber: 2 } }));
    await resumeInterruptedUploads("joey", clock); // 100th: parked
    expect(await markParkedPrompted("joey", ["file-1"], clock)).toBe(1); // the popup is shown
    expect(await retryParkedUpload("joey", "file-1", clock)).toBe(true);
    expect((await pendingUploads())[0]).toMatchObject({ attempts: 0 });

    for (let pass = 1; pass <= 99; pass += 1) await resumeInterruptedUploads("joey", clock);
    expect(await pendingUploads()).toHaveLength(1); // 99 counted: still there
    expect(await pendingDeletionNotices("joey")).toEqual([]);

    await resumeInterruptedUploads("joey", clock); // the 100th since the retry
    expect(await pendingUploads()).toEqual([]);
    expect(await pendingDeletionNotices("joey")).toEqual([
      expect.objectContaining({ id: "file-1", setId: "set-1", setLabel: { exerciseName: "Squat", setNumber: 2 }, reason: "max-attempts" }),
    ]);
  });

  it("keeps a clip at 98 and counts the pass", async () => {
    await rememberUpload(entry({ attempts: 98 }));
    await resumeInterruptedUploads("joey", clock);
    expect((await pendingUploads())[0]).toMatchObject({ attempts: 99 });
    expect(await parkedUploads()).toEqual([]);
    expect(await pendingDeletionNotices("joey")).toEqual([]);
  });

  it("a pass that makes progress is not counted, so a clip moving one chunk at a time never reaches the cap", async () => {
    await rememberUpload(entry({ attempts: 99 }));
    for (let confirmed = 1; confirmed <= 30; confirmed += 1) {
      transport.uploadResumable.mockResolvedValue({ ...stuck, uploadedCount: confirmed });
      await resumeInterruptedUploads("joey", clock);
    }
    expect((await pendingUploads())[0]).toMatchObject({ attempts: 99, chunksConfirmed: 30 });
    expect(await pendingDeletionNotices("joey")).toEqual([]);
  });

  /**
   * The crash the notice exists to survive: the phone dies after the notice is
   * written and before the clip is deleted. The clip is still there, so the
   * next pass finishes the job. The athlete gets one notice, with the original
   * deletion time.
   */
  it("survives a crash between the notice and the delete: one notice, then the delete", async () => {
    await rememberUpload(entry({ attempts: 100, unparkedAt: NOW - 500, promptedAt: NOW - 600 }));
    fake.failDeletes("snb-video", true);

    await resumeInterruptedUploads("joey", () => NOW);
    expect(await pendingUploads()).toHaveLength(1); // the delete did not happen
    expect(await pendingDeletionNotices("joey")).toHaveLength(1); // the notice did

    fake.failDeletes("snb-video", false);
    await resumeInterruptedUploads("joey", () => NOW + 60_000);

    expect(await pendingUploads()).toEqual([]);
    const notices = await pendingDeletionNotices("joey");
    expect(notices).toHaveLength(1);
    expect(notices[0].deletedAt).toBe(NOW);
  });

  /**
   * The same life without the popup: the cap keeps the clip, parked, as many
   * times as it is reached. It deletes only what the athlete has been shown.
   */
  it("never deletes a clip the athlete was not shown the popup for, however many cycles", async () => {
    await rememberUpload(entry({ attempts: 99 }));
    await resumeInterruptedUploads("joey", clock); // parked
    for (let cycle = 0; cycle < 2; cycle += 1) {
      expect(await retryParkedUpload("joey", "file-1", clock)).toBe(true);
      for (let pass = 1; pass <= 100; pass += 1) await resumeInterruptedUploads("joey", clock);
      expect((await parkedUploads()).map((upload) => upload.fileId)).toEqual(["file-1"]);
      expect(await pendingDeletionNotices("joey")).toEqual([]);
    }
    expect(await pendingUploads()).toHaveLength(1);
  });

  it("keeps the clip, tells nobody anything false, when the notice cannot be written", async () => {
    await rememberUpload(entry({ attempts: 100, unparkedAt: NOW - 500, promptedAt: NOW - 600 }));
    fake.failWrites(NOTICES_DB, true);
    transport.uploadResumable.mockResolvedValue({ ...stuck, authExpired: true });

    await resumeInterruptedUploads("joey", clock);
    expect(await pendingUploads()).toHaveLength(1);
    expect(fake.rows(NOTICES_DB, "notices").size).toBe(0);
  });

  it("is quiet about notices once acknowledged, and prunes them a week on", async () => {
    await rememberUpload(entry({ attempts: 100, unparkedAt: NOW - 500, promptedAt: NOW - 600 }));
    await resumeInterruptedUploads("joey", clock);
    expect(await acknowledgeDeletionNotice("joey", "file-1", clock)).toBe(true);
    expect(await pendingDeletionNotices("joey")).toEqual([]);
    expect(fake.rows(NOTICES_DB, "notices").size).toBe(1);

    await resumeInterruptedUploads("joey", () => NOW + 8 * 24 * 60 * 60 * 1000);
    expect(fake.rows(NOTICES_DB, "notices").size).toBe(0);
  });
});
