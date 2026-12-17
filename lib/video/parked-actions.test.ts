import { removeParkedClip, retryParkedClips } from "./parked-actions";
import { fakeIndexedDb } from "./idb-fake.testkit";
import { parkedUploads, pendingUploads, rememberUpload, type PendingUpload } from "./pending-store";
import { whenResumeIdle } from "./resume-queue";
import { pendingDeletionNotices } from "./deletion-notices";
import { clearLiveUpload, reportLiveUpload } from "./live-uploads";

/**
 * The card's and the popup's buttons against the real pending store, over an
 * in-memory IndexedDB. Only the network and the offline queue are faked.
 */

const transport = vi.hoisted(() => ({ uploadResumable: vi.fn() }));
vi.mock("./resumable-upload", () => transport);
vi.mock("@/lib/offline/client", () => ({ enqueue: vi.fn(async () => undefined) }));
vi.mock("./poster-upload", () => ({ startPoster: vi.fn(async () => null) }));

const NOW = Date.UTC(2026, 11, 15, 9, 0, 0);
const parked = (over: Partial<PendingUpload> = {}): PendingUpload => ({
  fileId: "file-1",
  setId: "set-1",
  athleteId: "joey",
  name: "clip.mp4",
  type: "video/mp4",
  size: 10,
  blob: new Blob(["x"]),
  startedAt: NOW - 20 * 86_400_000,
  attempts: 100,
  parkedAt: NOW - 86_400_000,
  promptedAt: NOW - 3_600_000,
  ...over,
});

const online = (value: boolean) => vi.spyOn(navigator, "onLine", "get").mockReturnValue(value);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("indexedDB", fakeIndexedDb().indexedDB);
  transport.uploadResumable.mockResolvedValue({ ok: false, retryable: true, message: "Upload did not finish", uploadedCount: 0 });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Try again and Send now", () => {
  it("with no signal changes nothing: the clip stays parked and no upload starts", async () => {
    online(false);
    await rememberUpload(parked());

    expect(await retryParkedClips("joey", ["file-1"])).toBe("offline");

    expect((await parkedUploads()).map((upload) => upload.fileId)).toEqual(["file-1"]);
    expect(transport.uploadResumable).not.toHaveBeenCalled();
  });

  it("with signal lets the clip go and starts one pass that tries it", async () => {
    online(true);
    await rememberUpload(parked());

    expect(await retryParkedClips("joey", ["file-1"])).toBe("started");
    await whenResumeIdle();

    expect(await parkedUploads()).toEqual([]);
    expect(transport.uploadResumable).toHaveBeenCalledTimes(1);
    // The athlete has seen the clip, and the count restarted for a fair run.
    expect((await pendingUploads())[0]).toMatchObject({ attempts: 1, promptedAt: NOW - 3_600_000 });
  });

  it("sends several clips in one pass, and only this athlete's", async () => {
    online(true);
    await rememberUpload(parked({ fileId: "a" }));
    await rememberUpload(parked({ fileId: "b", setId: "set-2" }));
    await rememberUpload(parked({ fileId: "theirs", athleteId: "someone-else" }));

    await retryParkedClips("joey", ["a", "b", "theirs"]);
    await whenResumeIdle();

    expect((await parkedUploads()).map((upload) => upload.fileId)).toEqual(["theirs"]);
    expect(transport.uploadResumable).toHaveBeenCalledTimes(2);
  });
});

describe("a clip the camera is uploading in this tab", () => {
  it("is left alone by the pass Try again starts, so no second uploader shares its file id", async () => {
    online(true);
    await rememberUpload(parked({ fileId: "parked", setId: "set-parked" }));
    // The athlete filmed another set, left the Log screen mid-upload, and is on Clips.
    await rememberUpload(parked({ fileId: "in-flight", setId: "set-live", parkedAt: undefined, attempts: 0 }));
    reportLiveUpload("set-live", 40, NOW);

    await retryParkedClips("joey", ["parked"]);
    await whenResumeIdle();
    clearLiveUpload("set-live");

    expect(transport.uploadResumable).toHaveBeenCalledTimes(1);
    expect(transport.uploadResumable.mock.calls[0][1]).toMatchObject({ fileId: "parked" });
  });
});

describe("Remove from phone", () => {
  it("deletes the phone copy and writes no notice, because the athlete chose it", async () => {
    await rememberUpload(parked());

    expect(await removeParkedClip("joey", "file-1")).toBe(true);

    expect(await pendingUploads()).toEqual([]);
    expect(await pendingDeletionNotices("joey")).toEqual([]);
  });

  it("refuses another athlete's clip and a clip that is not parked", async () => {
    await rememberUpload(parked({ fileId: "theirs", athleteId: "someone-else" }));
    await rememberUpload(parked({ fileId: "moving", parkedAt: undefined }));

    expect(await removeParkedClip("joey", "theirs")).toBe(false);
    expect(await removeParkedClip("joey", "moving")).toBe(false);
    expect(await pendingUploads()).toHaveLength(2);
  });
});
