import {
  markParkedPrompted,
  markParkedPromptShown,
  parkedUploadsForPrompt,
  resetParkedPromptSnooze,
} from "./parked-prompt";
import type { PendingUpload } from "./pending-store";

const store = vi.hoisted(() => ({ parkedUploads: vi.fn(), markPrompted: vi.fn() }));
vi.mock("./pending-store", () => store);

const parked = (over: Partial<PendingUpload> = {}): PendingUpload => ({
  fileId: "file-1",
  setId: "set-1",
  athleteId: "joey",
  name: "Joey Bloggs squat.mp4",
  type: "video/mp4",
  size: 40_000_000,
  blob: new Blob(["video"]),
  startedAt: 1_000,
  attempts: 3,
  parkedAt: 9_000,
  ...over,
});

beforeEach(() => {
  resetParkedPromptSnooze();
  store.parkedUploads.mockResolvedValue([]);
  store.markPrompted.mockResolvedValue(undefined);
});

describe("the clips to prompt about on app open", () => {
  it("lists this athlete's parked clips with the set each belongs to, oldest first", async () => {
    store.parkedUploads.mockResolvedValue([
      parked({ fileId: "later", setId: "set-b", parkedAt: 9_500 }),
      parked({ fileId: "theirs", athleteId: "someone-else" }),
      parked({ fileId: "first", setId: "set-a", parkedAt: 9_000, setLabel: { exerciseName: "Squat", setNumber: 2 } }),
    ]);

    expect(await parkedUploadsForPrompt("joey")).toEqual([
      {
        fileId: "first",
        setId: "set-a",
        athleteId: "joey",
        setLabel: { exerciseName: "Squat", setNumber: 2 },
        startedAt: 1_000,
        parkedAt: 9_000,
        size: 40_000_000,
      },
      { fileId: "later", setId: "set-b", athleteId: "joey", startedAt: 1_000, parkedAt: 9_500, size: 40_000_000 },
    ]);
  });

  it("hands back a projection: no blob, no file name, nothing a component should hold in state", async () => {
    store.parkedUploads.mockResolvedValue([parked()]);
    const [prompt] = await parkedUploadsForPrompt("joey");
    expect(Object.keys(prompt)).not.toContain("blob");
    expect(JSON.stringify(prompt)).not.toContain("Bloggs");
  });

  it("allows an unknown start time", async () => {
    const legacy = parked() as Partial<PendingUpload>;
    delete legacy.startedAt;
    store.parkedUploads.mockResolvedValue([legacy as PendingUpload]);
    expect((await parkedUploadsForPrompt("joey"))[0].startedAt).toBeNull();
  });

  it("is empty when nothing is parked", async () => {
    expect(await parkedUploadsForPrompt("joey")).toEqual([]);
  });
});

describe("Later", () => {
  it("hides the prompt for that athlete until the app is opened again", async () => {
    store.parkedUploads.mockResolvedValue([parked()]);
    expect(await parkedUploadsForPrompt("joey")).toHaveLength(1);

    markParkedPromptShown("joey");
    expect(await parkedUploadsForPrompt("joey")).toEqual([]);
    // Nothing was read once it was snoozed.
    store.parkedUploads.mockClear();
    await parkedUploadsForPrompt("joey");
    expect(store.parkedUploads).not.toHaveBeenCalled();
  });

  it("is per athlete, so one athlete's Later does not hide the next athlete's prompt on a shared phone", async () => {
    store.parkedUploads.mockResolvedValue([parked(), parked({ fileId: "f2", athleteId: "sam" })]);
    markParkedPromptShown("joey");
    expect(await parkedUploadsForPrompt("joey")).toEqual([]);
    expect(await parkedUploadsForPrompt("sam")).toHaveLength(1);
  });

  it("is forgotten by a reset, which is what a cold start does", async () => {
    store.parkedUploads.mockResolvedValue([parked()]);
    markParkedPromptShown("joey");
    resetParkedPromptSnooze();
    expect(await parkedUploadsForPrompt("joey")).toHaveLength(1);
  });
});

/**
 * The cap may delete a clip only after the athlete has been shown the waiting
 * popup for it. The popup (a later slice) calls this when it is shown.
 */
describe("marking the popup as shown", () => {
  it("records the time for the athlete's parked clips that were listed, and says how many", async () => {
    store.parkedUploads.mockResolvedValue([
      parked({ fileId: "a" }),
      parked({ fileId: "b" }),
      parked({ fileId: "not-listed" }),
    ]);

    expect(await markParkedPrompted("joey", ["a", "b"], () => 4_000)).toBe(2);
    expect(store.markPrompted.mock.calls).toEqual([["a", 4_000], ["b", 4_000]]);
  });

  it("refuses another athlete's clip, a clip that is not parked, and an id that is not there", async () => {
    store.parkedUploads.mockResolvedValue([parked({ fileId: "theirs", athleteId: "someone-else" })]);

    expect(await markParkedPrompted("joey", ["theirs", "live", "missing"])).toBe(0);
    expect(store.markPrompted).not.toHaveBeenCalled();
  });

  it("does nothing for an empty list", async () => {
    expect(await markParkedPrompted("joey", [])).toBe(0);
    expect(store.parkedUploads).not.toHaveBeenCalled();
  });

  it("does not snooze the prompt: that is a separate choice", async () => {
    store.parkedUploads.mockResolvedValue([parked()]);
    await markParkedPrompted("joey", ["file-1"]);
    expect(await parkedUploadsForPrompt("joey")).toHaveLength(1);
  });
});
