import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ClipPrompts } from "./clip-prompts";
import { fakeIndexedDb } from "@/lib/video/idb-fake.testkit";
import { resetParkedPromptSnooze } from "@/lib/video/parked-prompt";
import { forgetUpload, pendingUploads, rememberUpload, type PendingUpload } from "@/lib/video/pending-store";
import { pendingDeletionNotices, pruneDeletionNotices } from "@/lib/video/deletion-notices";
import { resumeInterruptedUploads } from "@/lib/video/upload";

/**
 * The popup against the real pending store, over an in-memory IndexedDB. What
 * this adds to the mocked suites: the app-start pass is what parks a clip and
 * brings the popup up, and the popup's own mark is what makes a clip deletable.
 */

const DEC_12 = Date.UTC(2026, 11, 12, 9, 0, 0);
const DAY = 86_400_000;

const transport = vi.hoisted(() => ({ uploadResumable: vi.fn() }));
vi.mock("@/lib/video/resumable-upload", () => transport);
vi.mock("@/lib/offline/client", () => ({ enqueue: vi.fn(async () => undefined) }));
vi.mock("@/lib/video/poster-upload", () => ({ startPoster: vi.fn(async () => null) }));
vi.mock("@/lib/video/set-facts", () => ({
  fetchSetFacts: async (_a: string, ids: string[]) =>
    new Map(ids.map((id) => [id, { exerciseId: "squat", setNumber: 3, loggedAt: DEC_12 }])),
}));
vi.mock("@/lib/exercises/library-context", () => ({
  useExerciseLibrary: () => ({
    state: { status: "ready", exercises: [{ id: "squat", name: "Back squat", normalisedName: "back squat", isGlobal: true }] },
  }),
}));
vi.mock("@/lib/coach/link-store", () => ({ fetchMyCoach: vi.fn(async () => ({ coachId: "c", coachName: "R" })) }));
vi.mock("@/lib/legal/health-gate-client", async (original) => ({
  ...(await original<typeof import("@/lib/legal/health-gate-client")>()),
  useHealthConsent: () => ({ status: "open" }),
}));
vi.mock("@/lib/logging/session-context", () => ({
  useTrainingSessions: () => ({ state: { status: "ready" }, active: null }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/today" }));

const stuck = { ok: false, retryable: true, message: "Upload did not finish", uploadedCount: 0 };
const entry = (over: Partial<PendingUpload> = {}): PendingUpload => ({
  fileId: "file-1",
  setId: "set-1",
  athleteId: "joey",
  name: "clip.mp4",
  type: "video/mp4",
  size: 10,
  blob: new Blob(["x"]),
  startedAt: DEC_12,
  attempts: 0,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  resetParkedPromptSnooze();
  vi.stubGlobal("indexedDB", fakeIndexedDb().indexedDB);
  transport.uploadResumable.mockResolvedValue(stuck);
});
afterEach(() => vi.unstubAllGlobals());

describe("the waiting popup against the real store", () => {
  it("mounts nothing while no clip is parked, and comes up when the app-start pass parks one", async () => {
    await rememberUpload(entry({ attempts: 99 }));
    render(<ClipPrompts athleteId="joey" />);
    await waitFor(() => expect(screen.queryByText("Clips waiting to send")).toBeNull());

    // The pass that runs on app open: the 100th counted failure parks the clip.
    await resumeInterruptedUploads("joey", () => DEC_12 + 20 * DAY);
    expect(await screen.findByText("Clips waiting to send")).toBeInTheDocument();
  });

  it("writes promptedAt for the clip it named, which is what lets the cap delete it later", async () => {
    await rememberUpload(entry({ attempts: 100, parkedAt: DEC_12 + 14 * DAY }));
    expect((await pendingUploads())[0].promptedAt).toBeUndefined();

    render(<ClipPrompts athleteId="joey" />);
    expect(await screen.findByText("Clips waiting to send")).toBeInTheDocument();
    await waitFor(async () => expect((await pendingUploads())[0].promptedAt).toEqual(expect.any(Number)));
  });

  it("does not offer another athlete's parked clip, and writes nothing for it", async () => {
    await rememberUpload(entry({ athleteId: "someone-else", attempts: 100, parkedAt: DEC_12 + 14 * DAY }));
    render(<ClipPrompts athleteId="joey" />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText("Clips waiting to send")).toBeNull();
    expect((await pendingUploads())[0].promptedAt).toBeUndefined();
  });

  it("Later leaves the clip parked and unsent, and marked as seen", async () => {
    await rememberUpload(entry({ attempts: 100, parkedAt: DEC_12 + 14 * DAY }));
    render(<ClipPrompts athleteId="joey" />);
    await userEvent.click(await screen.findByRole("button", { name: "Later" }));
    await waitFor(() => expect(screen.queryByText("Clips waiting to send")).toBeNull());
    expect(transport.uploadResumable).not.toHaveBeenCalled();
    const [clip] = await pendingUploads();
    expect(clip.parkedAt).toEqual(expect.any(Number));
    expect(clip.promptedAt).toEqual(expect.any(Number));
  });
});

describe("the removal notice against the real stores", () => {
  /**
   * Clip A was parked, shown, retried by the athlete, and has now failed a
   * hundred counted passes since: the cap deletes it and writes the notice
   * first. Clip B is parked and has never been shown.
   */
  const seed = async () => {
    await rememberUpload(entry({ fileId: "file-a", setId: "set-1", attempts: 99, unparkedAt: DEC_12 + 15 * DAY, promptedAt: DEC_12 + 15 * DAY }));
    await rememberUpload(entry({ fileId: "file-b", setId: "set-2", attempts: 100, parkedAt: DEC_12 + 16 * DAY }));
  };

  it("shows the notice the cap wrote, not the popup, and marks nothing; the popup comes once the notice is answered", async () => {
    await seed();
    await resumeInterruptedUploads("joey", () => DEC_12 + 20 * DAY); // A reaches the cap and is deleted
    expect(await pendingDeletionNotices("joey")).toHaveLength(1);

    render(<ClipPrompts athleteId="joey" />);
    expect(await screen.findByRole("heading", { name: "A clip was removed" })).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText("Clips waiting to send")).not.toBeInTheDocument();
    // Nothing marks B while the notice is up: it has not been shown.
    expect((await pendingUploads()).find((upload) => upload.fileId === "file-b")?.promptedAt).toBeUndefined();

    await userEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(await screen.findByText("Clips waiting to send")).toBeInTheDocument();
    expect(await pendingDeletionNotices("joey")).toEqual([]);
  });

  it("when the notice arrives while the popup is up, the popup steps aside and comes back after", async () => {
    await seed();
    render(<ClipPrompts athleteId="joey" />);
    expect(await screen.findByText("Clips waiting to send")).toBeInTheDocument();

    // The app-start pass finishes after the popup is up: A is deleted with a notice.
    await resumeInterruptedUploads("joey", () => DEC_12 + 20 * DAY);
    expect(await screen.findByRole("heading", { name: "A clip was removed" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Send now" })).toBeNull());

    await userEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(await screen.findByRole("button", { name: "Send now" })).toBeInTheDocument();
  });

  it("shows a notice left from an earlier app open, with no clip parked at all", async () => {
    await seed();
    await resumeInterruptedUploads("joey", () => DEC_12 + 20 * DAY);
    await pendingUploads().then((all) => Promise.all(all.map((upload) => forgetUpload(upload.fileId))));
    render(<ClipPrompts athleteId="joey" />);
    expect(await screen.findByRole("heading", { name: "A clip was removed" })).toBeInTheDocument();
  });

  it("is not shown to another athlete on the same phone", async () => {
    await seed();
    await resumeInterruptedUploads("joey", () => DEC_12 + 20 * DAY);
    render(<ClipPrompts athleteId="someone-else" />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("heading", { name: "A clip was removed" })).toBeNull();
  });
});

describe("a removal notice left unseen for a long time", () => {
  it("is shown once after 100 days away, then goes 90 days after that showing, if never answered", async () => {
    await rememberUpload(entry({ fileId: "file-a", setId: "set-1", attempts: 99, unparkedAt: DEC_12 + 15 * DAY, promptedAt: DEC_12 + 15 * DAY }));
    await resumeInterruptedUploads("joey", () => DEC_12 + 20 * DAY); // the cap deletes it and writes the notice

    // The app is opened again 100 days after the removal. The open-time pass prunes first, then the notice shows.
    const reopened = DEC_12 + 20 * DAY + 100 * DAY;
    await resumeInterruptedUploads("joey", () => reopened);
    render(<ClipPrompts athleteId="joey" />);
    expect(await screen.findByRole("heading", { name: "A clip was removed" })).toBeInTheDocument();
    await waitFor(async () => expect((await pendingDeletionNotices("joey"))[0]?.firstShownAt).toEqual(expect.any(Number)));

    // Never answered. Pruning 89 days after that showing keeps it; at 90 days it goes.
    const shownAt = (await pendingDeletionNotices("joey"))[0].firstShownAt as number;
    await pruneDeletionNotices(shownAt + 89 * DAY);
    expect(await pendingDeletionNotices("joey")).toHaveLength(1);
    await pruneDeletionNotices(shownAt + 90 * DAY);
    expect(await pendingDeletionNotices("joey")).toEqual([]);
  });
});
