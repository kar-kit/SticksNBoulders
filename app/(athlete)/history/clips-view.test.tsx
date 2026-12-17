import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ClipsView } from "./clips-view";
import type { ClipSet } from "@/lib/review/queue";
import type { QueuedOp } from "@/lib/offline/queue";
import type { ClipPageRequest } from "@/lib/video/my-clips-store";
import { SLOW_AFTER_MS } from "@/lib/video/clip-status";
import { reportLiveUpload, resetLiveUploads } from "@/lib/video/live-uploads";

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({
    state: { status: "signed-in", user: { id: "joey", name: "Joey", email: "j@e.com" } },
    refresh: vi.fn(),
  }),
}));

vi.mock("@/lib/exercises/library-context", () => ({
  useExerciseLibrary: () => ({
    state: {
      status: "ready",
      exercises: [
        { id: "squat", name: "Squat", normalisedName: "squat", isGlobal: true },
        { id: "bench", name: "Bench Press", normalisedName: "bench press", isGlobal: true },
      ],
    },
  }),
}));

const units = vi.hoisted(() => ({ unit: "kg" as "kg" | "lb" }));
vi.mock("@/lib/profile/units-context", () => ({ useUnits: () => ({ unit: units.unit, setUnit: vi.fn() }) }));

const queue = vi.hoisted(() => ({ ops: [] as QueuedOp[], listener: null as null | ((ops: QueuedOp[]) => void) }));
vi.mock("@/lib/offline/client", () => ({
  subscribeToQueue: (listener: (ops: QueuedOp[]) => void) => {
    queue.listener = listener;
    listener(queue.ops);
    return () => {};
  },
}));

const pending = vi.hoisted(() => ({
  uploads: [] as { athleteId: string; setId: string; fileId?: string; startedAt?: number; parkedAt?: number }[],
  listeners: new Set<() => void>(),
}));
vi.mock("@/lib/video/pending-store", () => ({
  pendingUploads: async () => pending.uploads,
  subscribePendingUploads: (listener: () => void) => {
    pending.listeners.add(listener);
    return () => void pending.listeners.delete(listener);
  },
}));

const health = vi.hoisted(() => ({
  ui: { status: "open" } as { status: "open" } | { status: "closed"; reason: "withdrawn" | "never" | "outdated" },
}));
vi.mock("@/lib/legal/health-gate-client", () => ({ useHealthConsent: () => health.ui }));

// The parked card names its clip from the server; here no set is found.
vi.mock("@/lib/video/set-facts", () => ({ fetchSetFacts: async () => new Map() }));
vi.mock("@/lib/video/parked-actions", () => ({ retryParkedClips: vi.fn(), removeParkedClip: vi.fn() }));

// Posters are F12's business and tested there; here a thumbnail is a box.
vi.mock("@/lib/video/poster-cache", () => ({ usePosterUrl: () => null }));

const fetchMyClips = vi.hoisted(() => vi.fn<(request: ClipPageRequest) => Promise<{ clips: ClipSet[]; cursor: string | null }>>());
vi.mock("@/lib/video/my-clips-store", () => ({ fetchMyClips }));

const clip = (id: string, over: Partial<ClipSet> = {}): ClipSet => ({
  id,
  athleteId: "joey",
  exerciseId: "squat",
  sessionId: "s1",
  setIndex: 1,
  loadKg: 180,
  reps: 3,
  rpe: 8,
  e1rmKg: 196,
  loggedAt: "2026-10-06T18:00:00.000Z",
  videoFileId: `file-${id}`,
  videoPosterId: null,
  notes: null,
  isWarmup: false,
  ...over,
});

const grid = () => screen.getByRole("list");
const tiles = () => within(grid()).getAllByRole("link");

// The consent branches are behind the flag (docs/consent.md).
vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");

beforeEach(() => {
  vi.clearAllMocks();
  units.unit = "kg";
  queue.ops = [];
  pending.uploads = [];
  pending.listeners.clear();
  health.ui = { status: "open" };
  resetLiveUploads();
  fetchMyClips.mockResolvedValue({ clips: [], cursor: null });
});

describe("the grid", () => {
  it("shows the athlete's clips newest first, each opening its own screen", async () => {
    fetchMyClips.mockResolvedValue({
      clips: [
        clip("st-2", { loggedAt: new Date(2026, 9, 8, 18, 0).toISOString(), loadKg: 185 }),
        clip("st-1", { exerciseId: "bench", loadKg: 120, reps: 5, rpe: null }),
      ],
      cursor: null,
    });
    render(<ClipsView />);
    await screen.findByRole("list");
    expect(fetchMyClips).toHaveBeenCalledWith({ athleteId: "joey", exerciseId: null });
    const [first, second] = tiles();
    expect(first).toHaveAttribute("href", "/history/clips/st-2");
    expect(first).toHaveAccessibleName(/^Squat, 185 kg × 3 at RPE 8, 8 Oct$/);
    expect(second).toHaveAccessibleName(/^Bench Press, 120 kg × 5, \d+ Oct$/);
    // The thumbnail is decorative: the link already names the clip.
    expect(first.querySelector("[data-clip-thumb]")).toHaveAttribute("aria-hidden", "true");
  });

  it("reads loads in the athlete's unit", async () => {
    units.unit = "lb";
    fetchMyClips.mockResolvedValue({ clips: [clip("st-1", { loadKg: 100 })], cursor: null });
    render(<ClipsView />);
    expect(await screen.findByRole("link")).toHaveTextContent(/220(\.\d)? lb × 3/);
  });

  it("has a real empty state for an athlete who has filmed nothing", async () => {
    render(<ClipsView />);
    expect(await screen.findByText("No clips yet")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Filter by lift" })).not.toBeInTheDocument();
  });
});

describe("paging", () => {
  it("loads older clips on request, after the cursor it was handed", async () => {
    fetchMyClips
      .mockResolvedValueOnce({ clips: [clip("st-3"), clip("st-2")], cursor: "st-2" })
      .mockResolvedValueOnce({ clips: [clip("st-1")], cursor: null });
    const user = userEvent.setup();
    render(<ClipsView />);
    await screen.findByRole("list");
    expect(tiles()).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Load more clips" }));
    await waitFor(() => expect(tiles()).toHaveLength(3));
    expect(fetchMyClips).toHaveBeenLastCalledWith({ athleteId: "joey", exerciseId: null, cursor: "st-2" });
    // That was the last page.
    expect(screen.queryByRole("button", { name: "Load more clips" })).not.toBeInTheDocument();
  });

  it("keeps the grid when a later page fails, and says so", async () => {
    fetchMyClips
      .mockResolvedValueOnce({ clips: [clip("st-2")], cursor: "st-2" })
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const user = userEvent.setup();
    render(<ClipsView />);
    await screen.findByRole("list");
    await user.click(screen.getByRole("button", { name: "Load more clips" }));
    expect(await screen.findByText(/Couldn't load more/)).toBeInTheDocument();
    expect(tiles()).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Load more clips" })).toBeEnabled();
  });
});

describe("the lift filter", () => {
  it("offers the filmed lifts and asks the server for the one chosen", async () => {
    fetchMyClips.mockImplementation(async ({ exerciseId }) =>
      exerciseId === "bench"
        ? { clips: [clip("b-old", { exerciseId: "bench" }), clip("b-older", { exerciseId: "bench" })], cursor: null }
        : { clips: [clip("s1"), clip("s2"), clip("b1", { exerciseId: "bench" })], cursor: "b1" },
    );
    const user = userEvent.setup();
    render(<ClipsView />);
    const filter = await screen.findByRole("group", { name: "Filter by lift" });
    expect(within(filter).getAllByRole("button").map((b) => b.textContent)).toEqual(["All", "Squat", "Bench Press"]);
    expect(within(filter).getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");

    await user.click(within(filter).getByRole("button", { name: "Bench Press" }));
    await waitFor(() => expect(tiles()).toHaveLength(2));
    expect(fetchMyClips).toHaveBeenLastCalledWith({ athleteId: "joey", exerciseId: "bench" });
    expect(tiles().map((t) => t.getAttribute("href"))).toEqual(["/history/clips/b-old", "/history/clips/b-older"]);
    // Choosing a lift does not make the others vanish from the row.
    expect(within(filter).getByRole("button", { name: "Squat" })).toBeInTheDocument();
    expect(within(filter).getByRole("button", { name: "Bench Press" })).toHaveAttribute("aria-pressed", "true");

    // Back to All shows what was already loaded, without asking again.
    const calls = fetchMyClips.mock.calls.length;
    await user.click(within(filter).getByRole("button", { name: "All" }));
    expect(tiles()).toHaveLength(3);
    expect(fetchMyClips.mock.calls.length).toBe(calls);
  });

  it("says so when a lift has no clips", async () => {
    fetchMyClips.mockImplementation(async ({ exerciseId }) =>
      exerciseId === "bench"
        ? { clips: [], cursor: null }
        : { clips: [clip("s1"), clip("b1", { exerciseId: "bench" })], cursor: null },
    );
    const user = userEvent.setup();
    render(<ClipsView />);
    await user.click(await screen.findByRole("button", { name: "Bench Press" }));
    expect(await screen.findByRole("status")).toHaveTextContent("No Bench Press clips yet.");
  });
});

describe("offline", () => {
  it("says nothing is lost when the first page cannot load, and retries", async () => {
    fetchMyClips.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce({
      clips: [clip("st-1")],
      cursor: null,
    });
    const user = userEvent.setup();
    render(<ClipsView />);
    expect(await screen.findByText("Couldn't load your clips")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list")).toBeInTheDocument();
  });

  it("hides a clip deleted with no signal, and marks one replaced as pending", async () => {
    fetchMyClips.mockResolvedValue({ clips: [clip("gone"), clip("swapped"), clip("kept")], cursor: null });
    render(<ClipsView />);
    await screen.findByRole("list");
    act(() =>
      queue.listener!([
        { id: "o1", kind: "set.attachVideo", payload: { setId: "gone", videoFileId: null }, sequence: 1, attempts: 0, nextAttemptAt: 0 },
        { id: "o2", kind: "set.attachVideo", payload: { setId: "swapped", videoFileId: "file-new" }, sequence: 2, attempts: 0, nextAttemptAt: 0 },
      ]),
    );
    expect(tiles().map((t) => t.getAttribute("href"))).toEqual(["/history/clips/swapped", "/history/clips/kept"]);
    expect(within(tiles()[0]).getByLabelText("Queued, will sync")).toBeInTheDocument();
    expect(within(tiles()[1]).queryByLabelText("Queued, will sync")).not.toBeInTheDocument();
  });

  describe("the clips still on this phone", () => {
    const line = () => document.querySelector("[data-clip-status]");
    /** The whole line as one string: the count and the status sit in separate nodes. */
    const said = async (text: RegExp) => waitFor(() => expect(line()?.textContent ?? "").toMatch(text));

    it("says a clip is not sent yet when nothing is moving it, counting only this athlete's", async () => {
      pending.uploads = [
        { athleteId: "joey", setId: "st-9" },
        { athleteId: "someone-else", setId: "st-8" },
      ];
      render(<ClipsView />);
      await said(/1 clip: Not sent yet\. Open SNB with signal to finish\./);
      expect(line()).toHaveAttribute("data-clip-status", "waiting");
    });

    it("gives a parked clip its card, and the one line speaks only of the clips that are still going", async () => {
      pending.uploads = [
        { athleteId: "joey", fileId: "f-9", setId: "st-9", startedAt: Date.UTC(2026, 11, 1, 9), parkedAt: Date.UTC(2026, 11, 15, 9) },
        { athleteId: "joey", setId: "st-8", startedAt: Date.UTC(2026, 11, 10, 9) },
      ];
      render(<ClipsView />);
      await said(/1 clip: Not sent yet\. Open SNB with signal to finish\./);
      expect(document.querySelectorAll("[data-parked-clip]")).toHaveLength(1);
      expect(screen.getByRole("button", { name: "Try again", description: "" })).toBeInTheDocument();
    });

    it("with only a parked clip there is no line that tells the athlete to open SNB", async () => {
      pending.uploads = [{ athleteId: "joey", fileId: "f-9", setId: "st-9", startedAt: Date.UTC(2026, 11, 1, 9), parkedAt: Date.UTC(2026, 11, 15, 9) }];
      render(<ClipsView />);
      await waitFor(() => expect(document.querySelectorAll("[data-parked-clip]")).toHaveLength(1));
      expect(screen.queryByText(/Open SNB with signal/)).not.toBeInTheDocument();
    });

    it("while video is off a parked clip is held: the line says so and there is no card to retry", async () => {
      health.ui = { status: "closed", reason: "withdrawn" };
      pending.uploads = [{ athleteId: "joey", fileId: "f-9", setId: "st-9", startedAt: Date.UTC(2026, 11, 1, 9), parkedAt: Date.UTC(2026, 11, 15, 9) }];
      render(<ClipsView />);
      await said(/1 clip waiting\. It sends when you turn health information back on in Me\./);
      expect(document.querySelector("[data-parked-clip]")).toBeNull();
    });

    it("says nothing when no clip is waiting", async () => {
      render(<ClipsView />);
      await screen.findByText("No clips yet");
      expect(line()).toBeNull();
    });

    it("follows the store while the screen is open: a clip arriving, then leaving", async () => {
      render(<ClipsView />);
      await screen.findByText("No clips yet");

      pending.uploads = [{ athleteId: "joey", setId: "st-9" }];
      act(() => pending.listeners.forEach((listener) => listener()));
      await said(/1 clip: Not sent yet/);

      pending.uploads = [
        { athleteId: "joey", setId: "st-9" },
        { athleteId: "joey", setId: "st-10" },
      ];
      act(() => pending.listeners.forEach((listener) => listener()));
      await said(/2 clips: Not sent yet/);

      pending.uploads = [];
      act(() => pending.listeners.forEach((listener) => listener()));
      await waitFor(() => expect(line()).toBeNull());
    });

    it("stops listening when the screen goes", async () => {
      const { unmount } = render(<ClipsView />);
      await screen.findByText("No clips yet");
      expect(pending.listeners.size).toBe(1);
      unmount();
      expect(pending.listeners.size).toBe(0);
    });

    it("says Sending, with the percent, for a clip this tab is uploading", async () => {
      pending.uploads = [{ athleteId: "joey", setId: "st-9" }];
      render(<ClipsView />);
      await said(/1 clip: Not sent yet/);
      act(() => reportLiveUpload("st-9", 37, Date.now()));
      await said(/1 clip: Sending 37%/);
      expect(screen.queryByText(/uploading/i)).not.toBeInTheDocument();
    });

    it("goes to the slow line after 20 seconds without movement, and back when it moves", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        pending.uploads = [{ athleteId: "joey", setId: "st-9" }];
        render(<ClipsView />);
        await said(/1 clip: Not sent yet/);
        act(() => reportLiveUpload("st-9", 37, Date.now()));
        await said(/Sending 37%/);

        await act(async () => {
          await vi.advanceTimersByTimeAsync(SLOW_AFTER_MS + 100);
        });
        expect(line()?.textContent).toMatch(/Slow signal\. Still sending, 37%\./);

        act(() => reportLiveUpload("st-9", 40, Date.now()));
        expect(line()?.textContent).toMatch(/Sending 40%/);
      } finally {
        vi.useRealTimers();
      }
    });

    it.each(["withdrawn", "never", "outdated"] as const)(
      "with video off (%s) says the clip is waiting and sends when video is back on, never uploading",
      async (reason) => {
        health.ui = { status: "closed", reason };
        pending.uploads = [{ athleteId: "joey", setId: "st-9" }];
        render(<ClipsView />);
        await said(/^1 clip waiting\. It sends when you turn health information back on in Me\.$/);
        expect(screen.queryByText(/uploading|sending/i)).not.toBeInTheDocument();
      },
    );

    it("with video off and several clips, counts them and says they send", async () => {
      health.ui = { status: "closed", reason: "withdrawn" };
      pending.uploads = [
        { athleteId: "joey", setId: "st-9" },
        { athleteId: "joey", setId: "st-10" },
      ];
      render(<ClipsView />);
      await said(/^2 clips waiting\. They send when you turn health information back on in Me\.$/);
    });
  });
});
