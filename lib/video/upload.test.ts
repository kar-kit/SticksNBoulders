import { attachClipToSet, removeParkedUpload, resumeInterruptedUploads, retryParkedUpload } from "./upload";
import { PARK_AFTER_MS } from "./park";
import type { PendingUpload } from "./pending-store";

const store = vi.hoisted(() => ({
  pendingUploads: vi.fn(),
  forgetUpload: vi.fn(),
  recordPassEnd: vi.fn(),
  rememberUpload: vi.fn(),
  parkUpload: vi.fn(),
  unparkUpload: vi.fn(),
  stampStartedAt: vi.fn(),
}));
vi.mock("./pending-store", () => store);

const notices = vi.hoisted(() => ({
  writeDeletionNotice: vi.fn(),
  pruneDeletionNotices: vi.fn(),
  log: [] as string[],
}));
vi.mock("./deletion-notices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./deletion-notices")>()),
  writeDeletionNotice: notices.writeDeletionNotice,
  pruneDeletionNotices: notices.pruneDeletionNotices,
}));

const transport = vi.hoisted(() => ({ uploadResumable: vi.fn() }));
vi.mock("./resumable-upload", () => transport);

const offline = vi.hoisted(() => ({ enqueue: vi.fn() }));
vi.mock("@/lib/offline/client", () => offline);

// The poster (F12) is best effort and tested on its own (poster-upload.test.ts);
// here it only has to arrive in the attach op, or not.
const posters = vi.hoisted(() => ({ startPoster: vi.fn() }));
vi.mock("./poster-upload", () => posters);

const pending = (over: Partial<PendingUpload> = {}): PendingUpload => ({
  fileId: "file-1",
  setId: "set-1",
  athleteId: "joey",
  name: "clip.mp4",
  type: "video/mp4",
  size: 20_000_000,
  blob: new Blob(["x"]),
  startedAt: Date.now(),
  attempts: 1,
  ...over,
});

beforeEach(() => {
  // Braced: a concise arrow returns the mock, and Vitest calls a hook's
  // return value as teardown.
  vi.clearAllMocks();
  store.pendingUploads.mockResolvedValue([]);
  store.forgetUpload.mockResolvedValue(undefined);
  store.recordPassEnd.mockResolvedValue(undefined);
  notices.writeDeletionNotice.mockResolvedValue(true);
  notices.pruneDeletionNotices.mockResolvedValue(undefined);
  store.rememberUpload.mockResolvedValue(undefined);
  store.parkUpload.mockResolvedValue(undefined);
  store.unparkUpload.mockResolvedValue(undefined);
  store.stampStartedAt.mockResolvedValue(undefined);
  offline.enqueue.mockResolvedValue(undefined);
  posters.startPoster.mockImplementation(async (_clip: Blob, clipId: string) => `${clipId}_poster`);
});

describe("picking up an interrupted upload", () => {
  it("does nothing when there is nothing pending", async () => {
    expect(await resumeInterruptedUploads("joey")).toEqual({ resumed: 0, failed: 0 });
    expect(transport.uploadResumable).not.toHaveBeenCalled();
  });

  /**
   * The whole point: a locked phone or a killed tab costs the remaining
   * chunks, not the file. The transport asks the server where it got to.
   */
  it("finishes the clip and records it on the set", async () => {
    store.pendingUploads.mockResolvedValue([pending()]);
    transport.uploadResumable.mockResolvedValue({ ok: true, fileId: "file-1" });

    expect(await resumeInterruptedUploads("joey")).toEqual({ resumed: 1, failed: 0 });
    expect(offline.enqueue).toHaveBeenCalledWith("set.attachVideo", {
      setId: "set-1",
      videoFileId: "file-1",
      videoPosterId: "file-1_poster",
    });
    expect(store.forgetUpload).toHaveBeenCalledWith("file-1");
  });

  /**
   * Counting happens when a pass ends, never when it starts. A pass that is
   * killed (a phone locked mid-upload, iOS suspending the PWA) ends nothing, so
   * it counts nothing: otherwise the foreground resumes of PR D would spend the
   * cap on a clip that is moving one chunk per unlock. The 14 day park, not the
   * count, is what bounds a clip that crashes the app on every pass.
   */
  it("does not count a pass at its start, so a killed pass counts nothing", async () => {
    store.pendingUploads.mockResolvedValue([pending()]);
    let duringPass = -1;
    transport.uploadResumable.mockImplementation(async () => {
      duringPass = store.recordPassEnd.mock.calls.length;
      return { ok: true, fileId: "file-1" };
    });

    await resumeInterruptedUploads("joey");
    expect(duringPass).toBe(0);
    // A pass that finishes writes nothing about attempts either: the clip is gone.
    expect(store.recordPassEnd).not.toHaveBeenCalled();
  });

  it("keeps a clip that failed for a retryable reason, for next time", async () => {
    store.pendingUploads.mockResolvedValue([pending()]);
    transport.uploadResumable.mockResolvedValue({
      ok: false,
      retryable: true,
      message: "network",
      uploadedCount: 2,
    });

    expect(await resumeInterruptedUploads("joey")).toEqual({ resumed: 0, failed: 1 });
    expect(store.forgetUpload).not.toHaveBeenCalled();
    expect(offline.enqueue).not.toHaveBeenCalled();
    // Two chunks confirmed this pass: progress, so it is not counted against the file.
    expect(store.recordPassEnd).toHaveBeenCalledWith("file-1", { counted: false, uploadedCount: 2 });
  });

  /**
   * A file the server will never accept must not sit in a phone's quota being
   * retried forever. Retrying a 4xx is a loop, not resilience.
   */
  it("drops a clip the server rejected permanently", async () => {
    store.pendingUploads.mockResolvedValue([pending()]);
    transport.uploadResumable.mockResolvedValue({
      ok: false,
      retryable: false,
      message: "File size not allowed",
      uploadedCount: 0,
    });

    expect(await resumeInterruptedUploads("joey")).toEqual({ resumed: 0, failed: 1 });
    expect(store.forgetUpload).toHaveBeenCalledWith("file-1");
  });

  /**
   * Signed out is not the file's fault. Counting it would let a long sign-in
   * outage spend the cap on a clip nobody ever refused.
   */
  it("keeps a clip blocked on sign-in, and does not count the attempt against it", async () => {
    store.pendingUploads.mockResolvedValue([pending({ attempts: 99 })]);
    transport.uploadResumable.mockResolvedValue({
      ok: false,
      retryable: true,
      authExpired: true,
      message: "Not signed in",
      uploadedCount: 3,
    });

    expect(await resumeInterruptedUploads("joey")).toEqual({ resumed: 0, failed: 1 });
    expect(store.forgetUpload).not.toHaveBeenCalled();
    expect(store.recordPassEnd).toHaveBeenCalledWith("file-1", { counted: false, uploadedCount: 3 });
    // Not deleted at 99 either, though one more counted failure would have capped it.
    expect(notices.writeDeletionNotice).not.toHaveBeenCalled();
    expect(offline.enqueue).not.toHaveBeenCalled();
  });

  it("counts a failure that was not about sign-in", async () => {
    store.pendingUploads.mockResolvedValue([pending()]);
    transport.uploadResumable.mockResolvedValue({ ok: false, retryable: true, message: "network", uploadedCount: 0 });

    await resumeInterruptedUploads("joey");
    expect(store.recordPassEnd).toHaveBeenCalledWith("file-1", { counted: true, uploadedCount: 0 });
  });

  /**
   * The old rule deleted the clip at the fifth app start. Opening the app five
   * times between sets is normal, so a count of five means nothing now.
   */
  it("keeps retrying a clip that has been opened many times, and never deletes it below the cap", async () => {
    store.pendingUploads.mockResolvedValue([pending({ attempts: 5 }), pending({ fileId: "file-2", attempts: 98 })]);
    transport.uploadResumable.mockResolvedValue({ ok: false, retryable: true, message: "network", uploadedCount: 0 });

    expect(await resumeInterruptedUploads("joey")).toEqual({ resumed: 0, failed: 2 });
    expect(transport.uploadResumable).toHaveBeenCalledTimes(2);
    expect(store.forgetUpload).not.toHaveBeenCalled();
    expect(store.parkUpload).not.toHaveBeenCalled();
    expect(notices.writeDeletionNotice).not.toHaveBeenCalled();
  });

  it("leaves another athlete's clip alone on a shared phone, for when they sign back in", async () => {
    // Resumed under this athlete's session, it would upload as them and queue
    // a write against a set that is not theirs.
    store.pendingUploads.mockResolvedValue([pending({ athleteId: "someone-else" })]);

    expect(await resumeInterruptedUploads("joey")).toEqual({ resumed: 0, failed: 0 });
    expect(transport.uploadResumable).not.toHaveBeenCalled();
    expect(store.recordPassEnd).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
  });

  it("carries on through the rest when one clip fails", async () => {
    store.pendingUploads.mockResolvedValue([
      pending({ fileId: "bad", setId: "set-a" }),
      pending({ fileId: "good", setId: "set-b" }),
    ]);
    transport.uploadResumable
      .mockResolvedValueOnce({ ok: false, retryable: true, message: "x", uploadedCount: 1 })
      .mockResolvedValueOnce({ ok: true, fileId: "good" });

    expect(await resumeInterruptedUploads("joey")).toEqual({ resumed: 1, failed: 1 });
    expect(offline.enqueue).toHaveBeenCalledWith("set.attachVideo", {
      setId: "set-b",
      videoFileId: "good",
      videoPosterId: "good_poster",
    });
  });
});

describe("the attempt cap", () => {
  const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
  const clock = () => NOW;
  const stuck = { ok: false, retryable: true, message: "Upload did not finish", uploadedCount: 0 };
  // A clip the athlete was shown the popup for, and chose to try again: the only
  // kind the cap may delete.
  const retried = (over: Partial<PendingUpload> = {}) =>
    pending({ startedAt: NOW - 1000, unparkedAt: NOW - 500, promptedAt: NOW - 600, ...over });
  // Parked and retried, but never shown the popup (a retry from somewhere else).
  const unshown = (over: Partial<PendingUpload> = {}) =>
    pending({ startedAt: NOW - 1000, unparkedAt: NOW - 500, ...over });
  const fresh = (over: Partial<PendingUpload> = {}) => pending({ startedAt: NOW - 1000, ...over });

  it("does not touch a clip at 99 attempts: it gets its pass", async () => {
    store.pendingUploads.mockResolvedValue([retried({ attempts: 99 })]);
    // Not a counted failure either: this pass is cut short by sign-in.
    transport.uploadResumable.mockResolvedValue({ ...stuck, authExpired: true });

    await resumeInterruptedUploads("joey", clock);
    expect(transport.uploadResumable).toHaveBeenCalledTimes(1);
    expect(notices.writeDeletionNotice).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
    expect(store.parkUpload).not.toHaveBeenCalled();
  });

  /**
   * Joey's rule: the athlete sees the "clips waiting" prompt before any
   * removal. So the first time a clip reaches the cap it is parked, and the
   * file stays.
   */
  it("parks a fresh clip that starts a pass at 100, keeps the file, and does not try it", async () => {
    store.pendingUploads.mockResolvedValue([fresh({ attempts: 100 })]);

    expect(await resumeInterruptedUploads("joey", clock)).toEqual({ resumed: 0, failed: 0 });
    expect(store.parkUpload).toHaveBeenCalledWith("file-1", NOW);
    expect(transport.uploadResumable).not.toHaveBeenCalled();
    expect(notices.writeDeletionNotice).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
  });

  it("parks a fresh clip the moment a counted failure makes the 100th, keeping the file", async () => {
    store.pendingUploads.mockResolvedValue([fresh({ attempts: 99 })]);
    transport.uploadResumable.mockResolvedValue(stuck);

    expect(await resumeInterruptedUploads("joey", clock)).toEqual({ resumed: 0, failed: 1 });
    expect(store.recordPassEnd).toHaveBeenCalledWith("file-1", { counted: true, uploadedCount: 0 });
    expect(store.parkUpload).toHaveBeenCalledWith("file-1", NOW);
    expect(notices.writeDeletionNotice).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
  });

  it("deletes a clip that was parked and retried and starts a pass at the cap again, with a notice, without trying it", async () => {
    store.pendingUploads.mockResolvedValue([
      retried({ attempts: 100, setLabel: { exerciseName: "Squat", setNumber: 2 } }),
    ]);

    expect(await resumeInterruptedUploads("joey", clock)).toEqual({ resumed: 0, failed: 1 });
    expect(transport.uploadResumable).not.toHaveBeenCalled();
    expect(notices.writeDeletionNotice).toHaveBeenCalledWith({
      id: "file-1",
      athleteId: "joey",
      setId: "set-1",
      setLabel: { exerciseName: "Squat", setNumber: 2 },
      clipStartedAt: NOW - 1000,
      deletedAt: NOW,
      reason: "max-attempts",
      acknowledged: false,
    });
    expect(store.forgetUpload).toHaveBeenCalledWith("file-1");
    expect(store.parkUpload).not.toHaveBeenCalled();
  });

  it("deletes a retried clip the moment a counted failure makes it reach the cap again", async () => {
    store.pendingUploads.mockResolvedValue([retried({ attempts: 99 })]);
    transport.uploadResumable.mockResolvedValue(stuck);

    expect(await resumeInterruptedUploads("joey", clock)).toEqual({ resumed: 0, failed: 1 });
    expect(notices.writeDeletionNotice).toHaveBeenCalledTimes(1);
    expect(store.forgetUpload).toHaveBeenCalledWith("file-1");
  });

  /**
   * Mr. Mackey's gate: the cap never deletes a clip until the athlete has been
   * shown the waiting popup for it. Until then it only keeps it parked.
   */
  it("keeps a parked-and-retried clip that was never shown the popup, parked, at the cap", async () => {
    store.pendingUploads.mockResolvedValue([unshown({ attempts: 100 })]);

    expect(await resumeInterruptedUploads("joey", clock)).toEqual({ resumed: 0, failed: 0 });
    expect(store.parkUpload).toHaveBeenCalledWith("file-1", NOW);
    expect(notices.writeDeletionNotice).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
    expect(transport.uploadResumable).not.toHaveBeenCalled();
  });

  it("keeps it parked, file kept, when the counted failure that reaches the cap comes before the popup", async () => {
    store.pendingUploads.mockResolvedValue([unshown({ attempts: 99 })]);
    transport.uploadResumable.mockResolvedValue(stuck);

    await resumeInterruptedUploads("joey", clock);
    expect(store.parkUpload).toHaveBeenCalledWith("file-1", NOW);
    expect(notices.writeDeletionNotice).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
  });

  it("writes the notice before the delete", async () => {
    store.pendingUploads.mockResolvedValue([retried({ attempts: 100 })]);
    await resumeInterruptedUploads("joey", clock);
    expect(notices.writeDeletionNotice.mock.invocationCallOrder[0]).toBeLessThan(
      store.forgetUpload.mock.invocationCallOrder[0],
    );
  });

  /**
   * Never silent: if the notice cannot be stored (quota, private mode) the clip
   * stays, and is simply tried like any other.
   */
  it("does not delete a retried clip when its notice could not be written", async () => {
    notices.writeDeletionNotice.mockResolvedValue(false);
    store.pendingUploads.mockResolvedValue([retried({ attempts: 100 })]);
    transport.uploadResumable.mockResolvedValue({ ...stuck, authExpired: true });

    await resumeInterruptedUploads("joey", clock);
    expect(store.forgetUpload).not.toHaveBeenCalled();
    expect(transport.uploadResumable).toHaveBeenCalledTimes(1);
  });

  it("does not delete after a counted failure when its notice could not be written", async () => {
    notices.writeDeletionNotice.mockResolvedValue(false);
    store.pendingUploads.mockResolvedValue([retried({ attempts: 99 })]);
    transport.uploadResumable.mockResolvedValue(stuck);

    await resumeInterruptedUploads("joey", clock);
    expect(store.forgetUpload).not.toHaveBeenCalled();
  });

  it("parks an old clip by age before the cap is looked at, whatever its count", async () => {
    store.pendingUploads.mockResolvedValue([pending({ attempts: 100, startedAt: NOW - 20 * 24 * 60 * 60 * 1000 })]);

    await resumeInterruptedUploads("joey", clock);
    expect(store.parkUpload).toHaveBeenCalledWith("file-1", NOW);
    expect(notices.writeDeletionNotice).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
  });

  it("never touches a parked clip, whatever its count", async () => {
    store.pendingUploads.mockResolvedValue([pending({ attempts: 500, parkedAt: 1, startedAt: 1, unparkedAt: 0 })]);
    await resumeInterruptedUploads("joey", clock);
    expect(notices.writeDeletionNotice).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
    expect(store.recordPassEnd).not.toHaveBeenCalled();
  });

  it("does not delete or park another athlete's clip on a shared phone", async () => {
    store.pendingUploads.mockResolvedValue([retried({ attempts: 100, athleteId: "someone-else" })]);
    await resumeInterruptedUploads("joey", clock);
    expect(notices.writeDeletionNotice).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
    expect(store.parkUpload).not.toHaveBeenCalled();
  });

  it("copes with an entry that has no attempt count or start time", async () => {
    const legacy = pending() as Partial<PendingUpload>;
    delete legacy.attempts;
    delete legacy.startedAt;
    store.pendingUploads.mockResolvedValue([legacy as PendingUpload]);
    transport.uploadResumable.mockResolvedValue(stuck);

    await resumeInterruptedUploads("joey", clock);
    expect(store.recordPassEnd).toHaveBeenCalledWith("file-1", { counted: true, uploadedCount: 0 });
    expect(notices.writeDeletionNotice).not.toHaveBeenCalled();
    expect(store.parkUpload).not.toHaveBeenCalled();
  });

  it("prunes acknowledged notices at the start of a pass", async () => {
    await resumeInterruptedUploads("joey", clock);
    expect(notices.pruneDeletionNotices).toHaveBeenCalledWith(NOW);
  });
});

describe("which failed passes count towards the cap", () => {
  const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
  const clock = () => NOW;
  const run = async (result: object, entry: Partial<PendingUpload> = {}) => {
    store.pendingUploads.mockResolvedValue([pending({ startedAt: NOW - 1000, ...entry })]);
    transport.uploadResumable.mockResolvedValue({ ok: false, retryable: true, uploadedCount: 0, ...result });
    await resumeInterruptedUploads("joey", clock);
    return store.recordPassEnd.mock.calls[0]?.[1];
  };

  it("counts a pass that was online, signed in and confirmed nothing new", async () => {
    expect(await run({ message: "Upload did not finish" })).toEqual({ counted: true, uploadedCount: 0 });
  });

  it("does not count a pass that confirmed new chunks, however often it happens", async () => {
    expect(await run({ message: "network", uploadedCount: 5 }, { attempts: 99, chunksConfirmed: 4 })).toEqual({
      counted: false,
      uploadedCount: 5,
    });
    expect(notices.writeDeletionNotice).not.toHaveBeenCalled();
  });

  it("does not count a pass that ended because the phone was offline, so no signal cannot burn the cap", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      expect(await run({ message: "Failed to fetch" }, { attempts: 99 })).toEqual({ counted: false, uploadedCount: 0 });
      expect(notices.writeDeletionNotice).not.toHaveBeenCalled();
      expect(store.forgetUpload).not.toHaveBeenCalled();
    } finally {
      online.mockRestore();
    }
  });

  // Temporary: PR C reports this as a message, not a typed field (see park.ts).
  it("does not count the transport's own 'Offline' result", async () => {
    expect(await run({ message: "Offline" }, { attempts: 99 })).toEqual({ counted: false, uploadedCount: 0 });
    expect(notices.writeDeletionNotice).not.toHaveBeenCalled();
  });

  it("does not count a sign-in failure", async () => {
    expect(await run({ message: "Not signed in", authExpired: true })).toEqual({ counted: false, uploadedCount: 0 });
  });

  it("does not count a pass cancelled because consent was withdrawn mid-upload, or any pass that did not fail", async () => {
    store.pendingUploads.mockResolvedValue([pending()]);
    transport.uploadResumable.mockResolvedValue({ ok: true, fileId: "file-1" });
    await resumeInterruptedUploads("joey", clock);
    expect(store.recordPassEnd).not.toHaveBeenCalled();
  });
});

describe("parking a clip that has not uploaded for too long", () => {
  const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
  const clock = () => NOW;
  const DAY = 24 * 60 * 60 * 1000;

  it("keeps retrying a clip younger than the limit", async () => {
    store.pendingUploads.mockResolvedValue([pending({ startedAt: NOW - PARK_AFTER_MS + 1 })]);
    transport.uploadResumable.mockResolvedValue({ ok: true, fileId: "file-1" });

    expect(await resumeInterruptedUploads("joey", clock)).toEqual({ resumed: 1, failed: 0 });
    expect(transport.uploadResumable).toHaveBeenCalledTimes(1);
    expect(store.parkUpload).not.toHaveBeenCalled();
  });

  it("parks a clip older than the limit, without retrying it, counting an attempt or deleting it", async () => {
    store.pendingUploads.mockResolvedValue([pending({ startedAt: NOW - PARK_AFTER_MS - 1, attempts: 3 })]);

    expect(await resumeInterruptedUploads("joey", clock)).toEqual({ resumed: 0, failed: 0 });
    expect(store.parkUpload).toHaveBeenCalledWith("file-1", NOW);
    expect(transport.uploadResumable).not.toHaveBeenCalled();
    expect(store.recordPassEnd).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
    expect(offline.enqueue).not.toHaveBeenCalled();
  });

  it("parks an old clip even after thousands of attempts, and an old one with few", async () => {
    store.pendingUploads.mockResolvedValue([
      pending({ fileId: "a", startedAt: NOW - 20 * DAY, attempts: 1 }),
      pending({ fileId: "b", startedAt: NOW - 20 * DAY, attempts: 9999 }),
    ]);

    await resumeInterruptedUploads("joey", clock);
    expect(store.parkUpload.mock.calls.map((call) => call[0])).toEqual(["a", "b"]);
    expect(store.forgetUpload).not.toHaveBeenCalled();
  });

  it("leaves an already parked clip alone: not retried, not parked again, not deleted", async () => {
    store.pendingUploads.mockResolvedValue([pending({ startedAt: NOW - 40 * DAY, parkedAt: NOW - 26 * DAY })]);

    expect(await resumeInterruptedUploads("joey", clock)).toEqual({ resumed: 0, failed: 0 });
    expect(transport.uploadResumable).not.toHaveBeenCalled();
    expect(store.parkUpload).not.toHaveBeenCalled();
    expect(store.recordPassEnd).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
    expect(notices.writeDeletionNotice).not.toHaveBeenCalled();
  });

  it("carries on with the other clips when one is parked", async () => {
    store.pendingUploads.mockResolvedValue([
      pending({ fileId: "old", setId: "set-a", startedAt: NOW - 20 * DAY }),
      pending({ fileId: "new", setId: "set-b", startedAt: NOW - DAY }),
    ]);
    transport.uploadResumable.mockResolvedValue({ ok: true, fileId: "new" });

    expect(await resumeInterruptedUploads("joey", clock)).toEqual({ resumed: 1, failed: 0 });
    expect(transport.uploadResumable.mock.calls.map((call) => call[1].fileId)).toEqual(["new"]);
    expect(store.parkUpload).toHaveBeenCalledWith("old", NOW);
  });

  it("does not park another athlete's clip on a shared phone", async () => {
    store.pendingUploads.mockResolvedValue([pending({ athleteId: "someone-else", startedAt: NOW - 20 * DAY })]);

    await resumeInterruptedUploads("joey", clock);
    expect(store.parkUpload).not.toHaveBeenCalled();
  });

  /**
   * An entry from before startedAt was written, or a damaged one. It must not
   * crash the pass, and it must not be parked or deleted on missing data. The
   * clock starts at first sight, so it parks 14 days from now at the earliest.
   */
  it("starts the clock for an entry with no start time, and retries it as normal", async () => {
    const legacy = pending() as Partial<PendingUpload>;
    delete legacy.startedAt;
    store.pendingUploads.mockResolvedValue([legacy as PendingUpload]);
    transport.uploadResumable.mockResolvedValue({ ok: false, retryable: true, message: "network", uploadedCount: 1 });

    expect(await resumeInterruptedUploads("joey", clock)).toEqual({ resumed: 0, failed: 1 });
    expect(store.stampStartedAt).toHaveBeenCalledWith("file-1", NOW);
    expect(store.parkUpload).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
    expect(transport.uploadResumable).toHaveBeenCalledTimes(1);
  });

  it("treats a start time that is not a number the same way", async () => {
    store.pendingUploads.mockResolvedValue([pending({ startedAt: "soon" as unknown as number })]);
    transport.uploadResumable.mockResolvedValue({ ok: true, fileId: "file-1" });

    expect(await resumeInterruptedUploads("joey", clock)).toEqual({ resumed: 1, failed: 0 });
    expect(store.stampStartedAt).toHaveBeenCalledWith("file-1", NOW);
    expect(store.parkUpload).not.toHaveBeenCalled();
  });

  it("uses the real clock when none is passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(NOW);
      store.pendingUploads.mockResolvedValue([pending({ startedAt: NOW - 15 * DAY })]);
      await resumeInterruptedUploads("joey");
      expect(store.parkUpload).toHaveBeenCalledWith("file-1", NOW);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not park a clip the athlete just chose to retry, even though it was started long ago", async () => {
    const entry = pending({ startedAt: NOW - 40 * DAY, unparkedAt: NOW - DAY });
    store.pendingUploads.mockResolvedValue([entry]);
    transport.uploadResumable.mockResolvedValue({ ok: true, fileId: "file-1" });

    expect(await resumeInterruptedUploads("joey", clock)).toEqual({ resumed: 1, failed: 0 });
    expect(store.parkUpload).not.toHaveBeenCalled();
  });

  it("parks it again once the limit has passed since the retry", async () => {
    store.pendingUploads.mockResolvedValue([pending({ startedAt: NOW - 90 * DAY, unparkedAt: NOW - 15 * DAY })]);

    await resumeInterruptedUploads("joey", clock);
    expect(store.parkUpload).toHaveBeenCalledWith("file-1", NOW);
    expect(transport.uploadResumable).not.toHaveBeenCalled();
  });
});

describe("retry now and remove, for a card to call later", () => {
  const parked = (over: Partial<PendingUpload> = {}) => pending({ parkedAt: 1_000, ...over });

  it("retry-now un-parks a parked clip and does not start an upload itself", async () => {
    store.pendingUploads.mockResolvedValue([parked()]);

    expect(await retryParkedUpload("joey", "file-1")).toBe(true);
    expect(store.unparkUpload).toHaveBeenCalledWith("file-1", expect.any(Number));
    expect(transport.uploadResumable).not.toHaveBeenCalled();
    expect(store.forgetUpload).not.toHaveBeenCalled();
  });

  it("retry-now stamps the un-park with the clock it is given", async () => {
    store.pendingUploads.mockResolvedValue([parked()]);

    await retryParkedUpload("joey", "file-1", () => 42);
    expect(store.unparkUpload).toHaveBeenCalledWith("file-1", 42);
  });

  it("retry-now does nothing for a clip that is not parked, another athlete's, or not there", async () => {
    store.pendingUploads.mockResolvedValue([pending(), parked({ fileId: "theirs", athleteId: "someone-else" })]);

    expect(await retryParkedUpload("joey", "file-1")).toBe(false);
    expect(await retryParkedUpload("joey", "theirs")).toBe(false);
    expect(await retryParkedUpload("joey", "missing")).toBe(false);
    expect(store.unparkUpload).not.toHaveBeenCalled();
  });

  it("remove deletes a parked clip, and only when it is called", async () => {
    store.pendingUploads.mockResolvedValue([parked()]);
    // A whole resume pass, which must not remove it.
    await resumeInterruptedUploads("joey");
    expect(store.forgetUpload).not.toHaveBeenCalled();

    expect(await removeParkedUpload("joey", "file-1")).toBe(true);
    expect(store.forgetUpload).toHaveBeenCalledTimes(1);
    expect(store.forgetUpload).toHaveBeenCalledWith("file-1");
  });

  it("remove refuses a clip that is not parked, another athlete's, or not there", async () => {
    store.pendingUploads.mockResolvedValue([pending(), parked({ fileId: "theirs", athleteId: "someone-else" })]);

    expect(await removeParkedUpload("joey", "file-1")).toBe(false);
    expect(await removeParkedUpload("joey", "theirs")).toBe(false);
    expect(await removeParkedUpload("joey", "missing")).toBe(false);
    expect(store.forgetUpload).not.toHaveBeenCalled();
  });
});

describe("the poster never costs the clip (F12)", () => {
  const clip = () => new File([new Uint8Array(16)], "squat.mov", { type: "video/quicktime" });

  it("attaches the clip without a poster when the frame grab or its upload fails", async () => {
    transport.uploadResumable.mockImplementation(async (_blob, { fileId }) => ({ ok: true, fileId }));
    posters.startPoster.mockResolvedValue(null);

    const result = await attachClipToSet("set-1", "joey", clip());
    expect(result.ok).toBe(true);
    expect(offline.enqueue).toHaveBeenCalledWith("set.attachVideo", expect.objectContaining({ videoPosterId: null }));
  });

  it("starts the poster from the same file, under the clip's id, before the clip finishes", async () => {
    transport.uploadResumable.mockImplementation(async (_blob, { fileId }) => ({ ok: true, fileId }));
    const file = clip();
    await attachClipToSet("set-1", "joey", file);
    const fileId = store.rememberUpload.mock.calls[0][0].fileId;
    expect(posters.startPoster).toHaveBeenCalledWith(file, fileId, "joey");
    expect(posters.startPoster.mock.invocationCallOrder[0]).toBeLessThan(
      transport.uploadResumable.mock.invocationCallOrder[0],
    );
  });

  it("keeps the clip on the phone until its attach is queued, so a lock while the poster settles loses nothing", async () => {
    transport.uploadResumable.mockImplementation(async (_blob, { fileId }) => ({ ok: true, fileId }));
    await attachClipToSet("set-1", "joey", clip());
    expect(store.forgetUpload.mock.invocationCallOrder[0]).toBeGreaterThan(offline.enqueue.mock.invocationCallOrder[0]);

    vi.clearAllMocks();
    store.pendingUploads.mockResolvedValue([pending()]);
    transport.uploadResumable.mockResolvedValue({ ok: true, fileId: "file-1" });
    posters.startPoster.mockResolvedValue(null);
    await resumeInterruptedUploads("joey");
    expect(store.forgetUpload.mock.invocationCallOrder[0]).toBeGreaterThan(offline.enqueue.mock.invocationCallOrder[0]);
  });

  it("attaches nothing for a clip that did not land", async () => {
    transport.uploadResumable.mockResolvedValue({ ok: false, retryable: true, message: "x", uploadedCount: 0 });
    await attachClipToSet("set-1", "joey", clip());
    expect(offline.enqueue).not.toHaveBeenCalled();
  });

  it("makes a poster for a resumed clip from the blob kept on the phone", async () => {
    const blob = new Blob(["kept"]);
    store.pendingUploads.mockResolvedValue([pending({ blob })]);
    transport.uploadResumable.mockResolvedValue({ ok: true, fileId: "file-1" });
    await resumeInterruptedUploads("joey");
    expect(posters.startPoster).toHaveBeenCalledWith(blob, "file-1", "joey");
  });
});

describe("attaching a fresh clip to a set", () => {
  const clip = (name = "squat.mp4", bytes = 1024) =>
    new File([new Uint8Array(bytes)], name, { type: "video/mp4" });

  /** The id the upload chose, read from what was remembered before it began. */
  const rememberedId = (): string => store.rememberUpload.mock.calls[0][0].fileId;

  it("records the clip on the set once the upload lands", async () => {
    transport.uploadResumable.mockImplementation(async (_blob, { fileId }) => ({ ok: true, fileId }));

    const result = await attachClipToSet("set-1", "joey", clip());

    const fileId = rememberedId();
    expect(result).toEqual({ ok: true, fileId });
    // Through the queue, keyed to the same id the upload used.
    expect(offline.enqueue).toHaveBeenCalledWith("set.attachVideo", {
      setId: "set-1",
      videoFileId: fileId,
      videoPosterId: `${fileId}_poster`,
    });
    expect(transport.uploadResumable.mock.calls[0][1]).toMatchObject({ fileId, athleteId: "joey" });
    expect(store.forgetUpload).toHaveBeenCalledWith(fileId);
  });

  /**
   * Remembered before the first byte, so a phone locked mid-upload leaves
   * something for the next app start to find.
   */
  it("remembers the upload before sending anything", async () => {
    transport.uploadResumable.mockImplementation(async (_blob, { fileId }) => ({ ok: true, fileId }));
    await attachClipToSet("set-1", "joey", clip());

    expect(store.rememberUpload.mock.calls[0][0]).toMatchObject({ setId: "set-1", athleteId: "joey", attempts: 0 });
    expect(store.rememberUpload.mock.invocationCallOrder[0]).toBeLessThan(
      transport.uploadResumable.mock.invocationCallOrder[0],
    );
  });

  it("keeps a clip that failed for a retryable reason, and does not record it yet", async () => {
    transport.uploadResumable.mockResolvedValue({ ok: false, retryable: true, message: "network", uploadedCount: 2 });

    const result = await attachClipToSet("set-1", "joey", clip());

    // Pending, not failed: the clip is on the phone and will go by itself.
    expect(result).toMatchObject({ ok: false, reason: "pending" });
    // Said as reassurance, not the raw transport error: the set is saved.
    expect((result as { message: string }).message).toContain("carry on by itself");
    expect(store.forgetUpload).not.toHaveBeenCalled();
    expect(offline.enqueue).not.toHaveBeenCalled();
  });

  /**
   * The audit's B4: the session ran out mid-upload. The clip stays on the
   * phone, the set is not pointed at a file that is not there, and the athlete
   * is told what will make it go.
   */
  it("keeps a clip whose session ran out, and says signing in will send it", async () => {
    transport.uploadResumable.mockResolvedValue({
      ok: false,
      retryable: true,
      authExpired: true,
      message: "Not signed in",
      uploadedCount: 4,
    });

    const result = await attachClipToSet("set-1", "joey", clip());

    expect(result).toMatchObject({ ok: false, reason: "pending" });
    expect((result as { message: string }).message).toContain("sign in");
    expect(store.forgetUpload).not.toHaveBeenCalled();
    expect(offline.enqueue).not.toHaveBeenCalled();
  });

  /**
   * The first try follows the same rule as every later pass: counted at its
   * end, and only if the file is the likely cause.
   */
  it("counts a first try that failed with the network up and nothing confirmed", async () => {
    transport.uploadResumable.mockResolvedValue({ ok: false, retryable: true, message: "x", uploadedCount: 0 });
    await attachClipToSet("set-1", "joey", clip());
    expect(store.recordPassEnd).toHaveBeenCalledWith(rememberedId(), { counted: true, uploadedCount: 0 });
  });

  it("does not count a first try that failed on sign-in, or that confirmed chunks first", async () => {
    transport.uploadResumable.mockResolvedValue({ ok: false, retryable: true, authExpired: true, message: "x", uploadedCount: 0 });
    await attachClipToSet("set-1", "joey", clip());
    expect(store.recordPassEnd).toHaveBeenLastCalledWith(rememberedId(), { counted: false, uploadedCount: 0 });

    store.recordPassEnd.mockClear();
    transport.uploadResumable.mockResolvedValue({ ok: false, retryable: true, message: "x", uploadedCount: 3 });
    await attachClipToSet("set-1", "joey", clip());
    expect(store.recordPassEnd).toHaveBeenLastCalledWith(expect.any(String), { counted: false, uploadedCount: 3 });
  });

  it("remembers the set's label when the caller gives one, for a later notice", async () => {
    transport.uploadResumable.mockImplementation(async (_blob, { fileId }) => ({ ok: true, fileId }));
    await attachClipToSet("set-1", "joey", clip(), { setLabel: { exerciseName: "Bench", setNumber: 4 } });
    expect(store.rememberUpload.mock.calls[0][0]).toMatchObject({ setLabel: { exerciseName: "Bench", setNumber: 4 } });
  });

  it("drops a clip the server refused, and passes on why", async () => {
    transport.uploadResumable.mockResolvedValue({
      ok: false,
      retryable: false,
      message: "File extension not allowed",
      uploadedCount: 0,
    });

    const result = await attachClipToSet("set-1", "joey", clip());

    expect(result).toEqual({ ok: false, reason: "failed", message: "File extension not allowed" });
    expect(store.forgetUpload).toHaveBeenCalledWith(rememberedId());
    expect(offline.enqueue).not.toHaveBeenCalled();
  });

  it("refuses a file that is not a video without remembering or sending it", async () => {
    const result = await attachClipToSet("set-1", "joey", clip("program.pdf"));

    expect(result).toMatchObject({ ok: false, reason: "type" });
    expect(store.rememberUpload).not.toHaveBeenCalled();
    expect(transport.uploadResumable).not.toHaveBeenCalled();
  });
});
