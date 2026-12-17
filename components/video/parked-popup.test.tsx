import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ParkedPopup } from "./parked-popup";
import { PARKED_CAPTION } from "@/lib/video/parked-copy";
import { resetParkedPromptSnooze } from "@/lib/video/parked-prompt";

const DEC_12 = Date.UTC(2026, 11, 12, 9, 0, 0);

const store = vi.hoisted(() => ({
  parked: [] as Array<Record<string, unknown>>,
  listeners: new Set<() => void>(),
  markPrompted: vi.fn(),
}));
vi.mock("@/lib/video/pending-store", () => ({
  parkedUploads: async () => store.parked,
  markPrompted: store.markPrompted,
  subscribePendingUploads: (listener: () => void) => {
    store.listeners.add(listener);
    return () => void store.listeners.delete(listener);
  },
}));

const actions = vi.hoisted(() => ({ retryParkedClips: vi.fn() }));
vi.mock("@/lib/video/parked-actions", () => actions);

const coach = vi.hoisted(() => ({ fetchMyCoach: vi.fn() }));
vi.mock("@/lib/coach/link-store", () => coach);

vi.mock("@/lib/video/set-facts", () => ({
  fetchSetFacts: async () =>
    new Map([
      ["set-1", { exerciseId: "squat", setNumber: 3, loggedAt: DEC_12 }],
      ["set-2", { exerciseId: "bench", setNumber: 2, loggedAt: DEC_12 + 86_400_000 }],
    ]),
}));
vi.mock("@/lib/exercises/library-context", () => ({
  useExerciseLibrary: () => ({
    state: {
      status: "ready",
      exercises: [
        { id: "squat", name: "Back squat", normalisedName: "back squat", isGlobal: true },
        { id: "bench", name: "Bench press", normalisedName: "bench press", isGlobal: true },
      ],
    },
  }),
}));

const ui = vi.hoisted(() => ({
  health: { status: "open" } as { status: "open" } | { status: "closed"; reason: "withdrawn" },
  training: { state: { status: "ready" }, active: null } as { state: { status: string }; active: { startedAt: Date } | null },
  pathname: "/today",
}));
vi.mock("@/lib/legal/health-gate-client", async (original) => ({
  ...(await original<typeof import("@/lib/legal/health-gate-client")>()),
  useHealthConsent: () => ui.health,
}));
vi.mock("@/lib/logging/session-context", () => ({ useTrainingSessions: () => ui.training }));
vi.mock("next/navigation", () => ({ usePathname: () => ui.pathname }));

const clip = (fileId: string, setId: string, parkedAt: number, over: Record<string, unknown> = {}) => ({
  fileId,
  setId,
  athleteId: "joey",
  name: "x.mp4",
  type: "video/mp4",
  size: 10,
  blob: new Blob(["x"]),
  startedAt: DEC_12,
  attempts: 100,
  parkedAt,
  ...over,
});

const popup = () => screen.queryByRole("dialog", { name: "Clips waiting to send" }) ?? screen.queryByText("Clips waiting to send");

beforeEach(() => {
  vi.clearAllMocks();
  resetParkedPromptSnooze();
  store.parked = [];
  store.listeners.clear();
  store.markPrompted.mockResolvedValue(undefined);
  actions.retryParkedClips.mockResolvedValue("started");
  coach.fetchMyCoach.mockResolvedValue({ coachId: "c1", coachName: "Ruairi" });
  ui.health = { status: "open" };
  ui.training = { state: { status: "ready" }, active: null };
  ui.pathname = "/today";
});

describe("the waiting popup", () => {
  it("lists each parked clip by exercise, set and day, with the caption and the two buttons", async () => {
    store.parked = [clip("a", "set-1", 10), clip("b", "set-2", 20)];
    render(<ParkedPopup athleteId="joey" noticePending={false} />);

    expect(await screen.findByText("Clips waiting to send")).toBeInTheDocument();
    expect(screen.getByText("These clips haven't sent, so your coach can't see them yet:")).toBeInTheDocument();
    // The set is read from the server a moment after the popup opens.
    expect(await screen.findByText("Back squat, set 3, 12 Dec")).toBeInTheDocument();
    expect(await screen.findByText("Bench press, set 2, 13 Dec")).toBeInTheDocument();
    expect(screen.getByText(PARKED_CAPTION)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send now" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Later" })).toBeInTheDocument();
  });

  it("records that the athlete saw it, once it is on screen, for the clips it names", async () => {
    store.parked = [clip("a", "set-1", 10), clip("b", "set-2", 20)];
    render(<ParkedPopup athleteId="joey" noticePending={false} />);
    await screen.findByText("Clips waiting to send");
    await waitFor(() => expect(store.markPrompted).toHaveBeenCalledTimes(2));
    expect(store.markPrompted.mock.calls.map(([id]) => id).sort()).toEqual(["a", "b"]);
  });

  it("shows four rows then 'and 2 more', and marks only the four it named", async () => {
    store.parked = ["a", "b", "c", "d", "e", "f"].map((id, index) => clip(id, "set-1", index));
    render(<ParkedPopup athleteId="joey" noticePending={false} />);
    await screen.findByText("Clips waiting to send");
    await waitFor(() => expect(screen.getAllByText("Back squat, set 3, 12 Dec")).toHaveLength(4));
    expect(screen.getByText("and 2 more")).toBeInTheDocument();
    await waitFor(() => expect(store.markPrompted).toHaveBeenCalledTimes(4));
    expect(store.markPrompted.mock.calls.map(([id]) => id).sort()).toEqual(["a", "b", "c", "d"]);
  });

  it("still shows when the write that records it fails", async () => {
    store.markPrompted.mockRejectedValue(new Error("quota"));
    store.parked = [clip("a", "set-1", 10)];
    render(<ParkedPopup athleteId="joey" noticePending={false} />);
    expect(await screen.findByText("Clips waiting to send")).toBeInTheDocument();
  });

  it("drops 'so your coach can't see them yet' when no coach is linked", async () => {
    coach.fetchMyCoach.mockResolvedValue(null);
    store.parked = [clip("a", "set-1", 10)];
    render(<ParkedPopup athleteId="joey" noticePending={false} />);
    expect(await screen.findByText("These clips haven't sent:")).toBeInTheDocument();
  });

  it("offers only this athlete's clips, and nothing when none is parked", async () => {
    store.parked = [clip("theirs", "set-1", 10, { athleteId: "someone-else" })];
    render(<ParkedPopup athleteId="joey" noticePending={false} />);
    await waitFor(() => expect(store.listeners.size).toBe(1));
    expect(popup()).toBeNull();
    expect(store.markPrompted).not.toHaveBeenCalled();
  });
});

describe("when it holds back", () => {
  it("waits while a session is in progress, then shows once it has finished, without having marked anything", async () => {
    ui.training = { state: { status: "ready" }, active: { startedAt: new Date() } };
    store.parked = [clip("a", "set-1", 10)];
    const { rerender } = render(<ParkedPopup athleteId="joey" noticePending={false} />);
    await waitFor(() => expect(store.listeners.size).toBe(1));
    expect(popup()).toBeNull();
    expect(store.markPrompted).not.toHaveBeenCalled();

    ui.training = { state: { status: "ready" }, active: null };
    rerender(<ParkedPopup athleteId="joey" noticePending={false} />);
    expect(await screen.findByText("Clips waiting to send")).toBeInTheDocument();
    await waitFor(() => expect(store.markPrompted).toHaveBeenCalledTimes(1));
  });

  it("waits on the Log screen and shows on the next one", async () => {
    ui.pathname = "/log";
    store.parked = [clip("a", "set-1", 10)];
    const { rerender } = render(<ParkedPopup athleteId="joey" noticePending={false} />);
    await waitFor(() => expect(store.listeners.size).toBe(1));
    expect(popup()).toBeNull();
    ui.pathname = "/today";
    rerender(<ParkedPopup athleteId="joey" noticePending={false} />);
    expect(await screen.findByText("Clips waiting to send")).toBeInTheDocument();
  });

  it("waits while the training state loads, while video is off and while a removal notice is up", async () => {
    store.parked = [clip("a", "set-1", 10)];
    ui.training = { state: { status: "loading" }, active: null };
    const { rerender } = render(<ParkedPopup athleteId="joey" noticePending={false} />);
    await waitFor(() => expect(store.listeners.size).toBe(1));
    expect(popup()).toBeNull();

    ui.training = { state: { status: "ready" }, active: null };
    ui.health = { status: "closed", reason: "withdrawn" };
    rerender(<ParkedPopup athleteId="joey" noticePending={false} />);
    expect(popup()).toBeNull();

    ui.health = { status: "open" };
    rerender(<ParkedPopup athleteId="joey" noticePending />);
    expect(popup()).toBeNull();
    expect(store.markPrompted).not.toHaveBeenCalled();
  });

  it("waits while the re-consent screen is up, marks nothing, and shows once it has gone", async () => {
    store.parked = [clip("a", "set-1", 10)];
    const { rerender } = render(<ParkedPopup athleteId="joey" noticePending={false} reconsentUp />);
    await waitFor(() => expect(store.listeners.size).toBe(1));
    expect(popup()).toBeNull();
    expect(store.markPrompted).not.toHaveBeenCalled();
    rerender(<ParkedPopup athleteId="joey" noticePending={false} reconsentUp={false} />);
    expect(await screen.findByText("Clips waiting to send")).toBeInTheDocument();
  });

  it("shows when a clip is parked after the screen opened (the app-start pass parks it)", async () => {
    render(<ParkedPopup athleteId="joey" noticePending={false} />);
    await waitFor(() => expect(store.listeners.size).toBe(1));
    expect(popup()).toBeNull();
    store.parked = [clip("a", "set-1", 10)];
    act(() => store.listeners.forEach((listener) => listener()));
    expect(await screen.findByText("Clips waiting to send")).toBeInTheDocument();
  });
});

describe("the buttons", () => {
  it("Send now lets every listed clip go, including the ones past 'and N more', then closes", async () => {
    store.parked = ["a", "b", "c", "d", "e"].map((id, index) => clip(id, "set-1", index));
    render(<ParkedPopup athleteId="joey" noticePending={false} />);
    await userEvent.click(await screen.findByRole("button", { name: "Send now" }));
    expect(actions.retryParkedClips).toHaveBeenCalledWith("joey", ["a", "b", "c", "d", "e"]);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Send now" })).toBeNull());
  });

  it("Send now with no signal says so, promises no automatic send, and OK closes it", async () => {
    actions.retryParkedClips.mockResolvedValue("offline");
    store.parked = [clip("a", "set-1", 10)];
    render(<ParkedPopup athleteId="joey" noticePending={false} />);
    await userEvent.click(await screen.findByRole("button", { name: "Send now" }));
    expect(await screen.findByText("No signal. Try again when you're back online.")).toBeInTheDocument();
    expect(screen.queryByText(/send when you're back online/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "OK" }));
    await waitFor(() => expect(screen.queryByText("No signal. Try again when you're back online.")).toBeNull());
  });

  it("Later sends nothing, closes, and the popup does not come back until the next app open", async () => {
    store.parked = [clip("a", "set-1", 10)];
    const { rerender, unmount } = render(<ParkedPopup athleteId="joey" noticePending={false} />);
    await userEvent.click(await screen.findByRole("button", { name: "Later" }));
    expect(actions.retryParkedClips).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText("Clips waiting to send")).toBeNull());
    // A store write after Later (another clip parks) does not bring it back.
    store.parked = [clip("a", "set-1", 10), clip("b", "set-2", 20)];
    act(() => store.listeners.forEach((listener) => listener()));
    rerender(<ParkedPopup athleteId="joey" noticePending={false} />);
    expect(screen.queryByText("Clips waiting to send")).toBeNull();

    // A fresh app open (module memory cleared, new mount) shows it again.
    unmount();
    resetParkedPromptSnooze();
    render(<ParkedPopup athleteId="joey" noticePending={false} />);
    expect(await screen.findByText("Clips waiting to send")).toBeInTheDocument();
  });
});
