import { beforeEach, describe, expect, it, vi } from "vitest";
import { deleteClipIfUnused } from "./clip-cleanup";

const appwrite = vi.hoisted(() => ({
  listRows: vi.fn<(p: { tableId: string; queries: string[] }) => Promise<unknown>>(),
  getRow: vi.fn<(p: { tableId: string; rowId: string }) => Promise<unknown>>(),
  deleteFile: vi.fn<(p: { bucketId: string; fileId: string }) => Promise<unknown>>(),
}));
vi.mock("@/appwrite/browser-client", () => ({
  browserAppwrite: () => ({
    databaseId: "db",
    tables: { getRow: appwrite.getRow, listRows: appwrite.listRows },
    storage: { deleteFile: appwrite.deleteFile },
  }),
}));

const notFound = { code: 404, message: "not found" };

beforeEach(() => {
  appwrite.getRow.mockReset();
  appwrite.listRows.mockReset().mockResolvedValue({ total: 0, rows: [] });
  appwrite.deleteFile.mockReset().mockResolvedValue({});
});

describe("deleteClipIfUnused", () => {
  it("deletes the file once its set has gone", async () => {
    appwrite.getRow.mockRejectedValue(notFound);
    await deleteClipIfUnused("st-1", "vid-1");
    expect(appwrite.getRow).toHaveBeenCalledWith({ databaseId: "db", tableId: "sets", rowId: "st-1" });
    expect(appwrite.deleteFile).toHaveBeenCalledWith({ bucketId: "set_videos", fileId: "vid-1" });
  });

  it("takes the clip's poster with it, and a clip with no poster is not an error (F12)", async () => {
    appwrite.getRow.mockRejectedValue(notFound);
    appwrite.deleteFile.mockImplementation(async (p) => {
      if (p.bucketId === "set_video_posters") throw notFound;
      return {};
    });
    await expect(deleteClipIfUnused("st-1", "vid-1")).resolves.toBeUndefined();
    expect(appwrite.deleteFile.mock.calls.map(([p]) => p)).toEqual([
      { bucketId: "set_videos", fileId: "vid-1" },
      { bucketId: "set_video_posters", fileId: "vid-1_poster" },
      { bucketId: "set_video_proxies", fileId: "vid-1_proxy" },
    ]);
  });

  it("takes the proxy too, and an original the worker already pruned is not an error (v22)", async () => {
    appwrite.getRow.mockResolvedValue({ $id: "st-1", video_file_id: "vid-2" });
    appwrite.deleteFile.mockImplementation(async (p) => {
      if (p.bucketId === "set_videos") throw notFound;
      return {};
    });
    await expect(deleteClipIfUnused("st-1", "vid-1")).resolves.toBeUndefined();
    expect(appwrite.deleteFile.mock.calls.map(([p]) => p)).toEqual([
      { bucketId: "set_videos", fileId: "vid-1" },
      { bucketId: "set_video_posters", fileId: "vid-1_poster" },
      { bucketId: "set_video_proxies", fileId: "vid-1_proxy" },
    ]);
  });

  it("keeps the clip of a set whose delete was refused -- the coach is still watching it", async () => {
    appwrite.getRow.mockResolvedValue({ $id: "st-1" });
    await deleteClipIfUnused("st-1", "vid-1");
    expect(appwrite.deleteFile).not.toHaveBeenCalled();
  });

  it("keeps the clip while the set still names it -- the detach in front has not landed", async () => {
    appwrite.getRow.mockResolvedValue({ $id: "st-1", video_file_id: "vid-1" });
    await deleteClipIfUnused("st-1", "vid-1");
    expect(appwrite.deleteFile).not.toHaveBeenCalled();
  });

  it("deletes a clip the athlete deleted once the set no longer names it, poster too (F13)", async () => {
    appwrite.getRow.mockResolvedValue({ $id: "st-1", video_file_id: null });
    await deleteClipIfUnused("st-1", "vid-1");
    expect(appwrite.deleteFile.mock.calls.map(([p]) => p)).toEqual([
      { bucketId: "set_videos", fileId: "vid-1" },
      { bucketId: "set_video_posters", fileId: "vid-1_poster" },
      { bucketId: "set_video_proxies", fileId: "vid-1_proxy" },
    ]);
  });

  it("deletes a replaced clip once the set names the new one (F13)", async () => {
    appwrite.getRow.mockResolvedValue({ $id: "st-1", video_file_id: "vid-2" });
    await deleteClipIfUnused("st-1", "vid-1");
    expect(appwrite.deleteFile).toHaveBeenCalledWith({ bucketId: "set_videos", fileId: "vid-1" });
    expect(appwrite.deleteFile).not.toHaveBeenCalledWith(expect.objectContaining({ fileId: "vid-2" }));
  });

  it("retries rather than guesses when the set cannot be read", async () => {
    appwrite.getRow.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(deleteClipIfUnused("st-1", "vid-1")).rejects.toThrow("Failed to fetch");
    expect(appwrite.deleteFile).not.toHaveBeenCalled();
  });

  it("counts a file already gone as done", async () => {
    appwrite.getRow.mockRejectedValue(notFound);
    appwrite.deleteFile.mockRejectedValue(notFound);
    await expect(deleteClipIfUnused("st-1", "vid-1")).resolves.toBeUndefined();
  });
});

describe("deleteClipIfUnused and a clip a health hold keeps (B1)", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    appwrite.getRow.mockRejectedValue(notFound); // the set no longer names it: exactly how a held clip looks
  });
  afterEach(() => vi.unstubAllEnvs());

  it("keeps a clip that a hold on its set names, and deletes no file", async () => {
    appwrite.listRows.mockResolvedValue({ total: 1, rows: [{ $id: "set1", video_file_id: "clip1" }] });
    await deleteClipIfUnused("set1", "clip1");
    expect(appwrite.deleteFile).not.toHaveBeenCalled();
    expect(appwrite.listRows).toHaveBeenCalledWith(expect.objectContaining({ tableId: "health_holds" }));
  });

  it("keeps it when the hold is a second one under a derived id", async () => {
    appwrite.listRows.mockResolvedValue({ total: 2, rows: [{ $id: "h_abc", video_file_id: null }, { $id: "h_def", video_file_id: "clip1" }] });
    await deleteClipIfUnused("set1", "clip1");
    expect(appwrite.deleteFile).not.toHaveBeenCalled();
  });

  it("still deletes a clip no hold names", async () => {
    appwrite.listRows.mockResolvedValue({ total: 1, rows: [{ $id: "set1", video_file_id: "another-clip" }] });
    await deleteClipIfUnused("set1", "clip1");
    expect(appwrite.deleteFile).toHaveBeenCalledWith({ bucketId: "set_videos", fileId: "clip1" });
  });

  it("retries rather than deletes when the holds cannot be read", async () => {
    appwrite.listRows.mockRejectedValue({ code: 500, message: "boom" });
    await expect(deleteClipIfUnused("set1", "clip1")).rejects.toMatchObject({ code: 500 });
    expect(appwrite.deleteFile).not.toHaveBeenCalled();
  });

  it("treats a missing table (v30 not applied) as no holds", async () => {
    appwrite.listRows.mockRejectedValue(notFound);
    await deleteClipIfUnused("set1", "clip1");
    expect(appwrite.deleteFile).toHaveBeenCalledWith({ bucketId: "set_videos", fileId: "clip1" });
  });

  it("flag off: the holds are never read", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "");
    await deleteClipIfUnused("set1", "clip1");
    expect(appwrite.listRows).not.toHaveBeenCalled();
    expect(appwrite.deleteFile).toHaveBeenCalled();
  });
});
