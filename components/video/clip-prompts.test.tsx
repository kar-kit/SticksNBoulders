import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ClipPrompts } from "./clip-prompts";
import { fakeIndexedDb } from "@/lib/video/idb-fake.testkit";
import { resetParkedPromptSnooze } from "@/lib/video/parked-prompt";
import { pendingUploads, rememberUpload, type PendingUpload } from "@/lib/video/pending-store";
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
