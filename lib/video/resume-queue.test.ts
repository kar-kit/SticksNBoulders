import { clearLiveUpload, reportLiveUpload, resetLiveUploads } from "./live-uploads";
import { resumeSerially, whenResumeIdle } from "./resume-queue";

const upload = vi.hoisted(() => ({ resumeInterruptedUploads: vi.fn() }));
vi.mock("./upload", () => upload);

const gate = () => {
  let release!: () => void;
  const promise = new Promise<{ resumed: number; failed: number }>((resolve) => {
    release = () => resolve({ resumed: 1, failed: 0 });
  });
  return { promise, release };
};

beforeEach(() => {
  vi.clearAllMocks();
  resetLiveUploads();
});

describe("one resume pass at a time", () => {
  it("starts at once when nothing is running, in the same tick", () => {
    upload.resumeInterruptedUploads.mockResolvedValue({ resumed: 0, failed: 0 });
    void resumeSerially("joey");
    expect(upload.resumeInterruptedUploads).toHaveBeenCalledTimes(1);
    expect(upload.resumeInterruptedUploads).toHaveBeenCalledWith("joey", Date.now, new Set());
  });

  it("holds a second pass until the first has ended, so two uploaders never share a file id", async () => {
    const first = gate();
    upload.resumeInterruptedUploads.mockReturnValueOnce(first.promise).mockResolvedValue({ resumed: 0, failed: 0 });
    const a = resumeSerially("joey");
    const b = resumeSerially("joey");
    await Promise.resolve();
    expect(upload.resumeInterruptedUploads).toHaveBeenCalledTimes(1);
    first.release();
    await a;
    await b;
    expect(upload.resumeInterruptedUploads).toHaveBeenCalledTimes(2);
  });

  it("runs the next pass even when the one before it failed", async () => {
    upload.resumeInterruptedUploads.mockRejectedValueOnce(new Error("boom")).mockResolvedValue({ resumed: 1, failed: 0 });
    const a = resumeSerially("joey");
    const b = resumeSerially("joey");
    await expect(a).rejects.toThrow("boom");
    await expect(b).resolves.toEqual({ resumed: 1, failed: 0 });
  });

  it("tells the pass which sets the camera is uploading right now, read when the pass starts", async () => {
    const first = gate();
    upload.resumeInterruptedUploads.mockReturnValueOnce(first.promise).mockResolvedValue({ resumed: 0, failed: 0 });
    const a = resumeSerially("joey");
    const b = resumeSerially("joey"); // waits for the first
    reportLiveUpload("set-live", 40, Date.now()); // the camera starts a clip after both were asked for
    first.release();
    await a;
    await b;
    expect(upload.resumeInterruptedUploads.mock.calls[0][2]).toEqual(new Set());
    expect(upload.resumeInterruptedUploads.mock.calls[1][2]).toEqual(new Set(["set-live"]));
    clearLiveUpload("set-live");
  });

  it("is idle again once the passes have ended", async () => {
    upload.resumeInterruptedUploads.mockResolvedValue({ resumed: 0, failed: 0 });
    await resumeSerially("joey");
    await whenResumeIdle();
    void resumeSerially("joey");
    expect(upload.resumeInterruptedUploads).toHaveBeenCalledTimes(2);
  });
});
