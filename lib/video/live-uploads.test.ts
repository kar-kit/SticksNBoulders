import {
  clearLiveUpload,
  liveUploadsSnapshot,
  reportLiveUpload,
  resetLiveUploads,
  subscribeLiveUploads,
} from "./live-uploads";

beforeEach(resetLiveUploads);

describe("live uploads", () => {
  it("records percent and when it last moved, and tells subscribers", () => {
    const listener = vi.fn();
    subscribeLiveUploads(listener);
    reportLiveUpload("s1", 10, 1_000);
    expect(liveUploadsSnapshot().get("s1")).toEqual({ percent: 10, movedAt: 1_000 });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("a repeated percent is not movement: the time stays and nobody is told", () => {
    reportLiveUpload("s1", 10, 1_000);
    const listener = vi.fn();
    subscribeLiveUploads(listener);
    reportLiveUpload("s1", 10, 9_000);
    expect(liveUploadsSnapshot().get("s1")).toEqual({ percent: 10, movedAt: 1_000 });
    expect(listener).not.toHaveBeenCalled();
  });

  it("hands out the same snapshot until something changes", () => {
    reportLiveUpload("s1", 10, 1_000);
    const before = liveUploadsSnapshot();
    expect(liveUploadsSnapshot()).toBe(before);
    reportLiveUpload("s1", 11, 2_000);
    expect(liveUploadsSnapshot()).not.toBe(before);
  });

  it("clearing removes it, and clearing nothing is quiet", () => {
    reportLiveUpload("s1", 10, 1_000);
    const listener = vi.fn();
    subscribeLiveUploads(listener);
    clearLiveUpload("s1");
    clearLiveUpload("s1");
    expect(liveUploadsSnapshot().has("s1")).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
