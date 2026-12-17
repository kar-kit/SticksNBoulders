import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ParkedClipCards } from "./parked-clip-cards";
import { PARKED_CAPTION } from "@/lib/video/parked-copy";
import { usePendingClips } from "@/lib/video/use-clip-status";

/** The Clips tab reads the store once and hands the clips down; so does this. */
function Harness() {
  return <ParkedClipCards athleteId="joey" clips={usePendingClips("joey")} />;
}

const DEC_1 = Date.UTC(2026, 11, 1, 9, 0, 0);

const store = vi.hoisted(() => ({
  uploads: [] as Array<Record<string, unknown>>,
  listeners: new Set<() => void>(),
}));
vi.mock("@/lib/video/pending-store", () => ({
  pendingUploads: async () => store.uploads,
  subscribePendingUploads: (listener: () => void) => {
    store.listeners.add(listener);
    return () => void store.listeners.delete(listener);
  },
}));

const actions = vi.hoisted(() => ({ retryParkedClips: vi.fn(), removeParkedClip: vi.fn() }));
vi.mock("@/lib/video/parked-actions", () => actions);

vi.mock("@/lib/video/set-facts", () => ({
  fetchSetFacts: async () =>
    new Map([["set-1", { exerciseId: "squat", setNumber: 3, loggedAt: Date.UTC(2026, 11, 12, 9, 0, 0) }]]),
}));
vi.mock("@/lib/exercises/library-context", () => ({
  useExerciseLibrary: () => ({
    state: { status: "ready", exercises: [{ id: "squat", name: "Back squat", normalisedName: "back squat", isGlobal: true }] },
  }),
}));
vi.mock("@/lib/legal/health-gate-client", () => ({ useHealthConsent: () => ({ status: "open" }) }));

const parked = (over: Record<string, unknown> = {}) => ({
  fileId: "file-1",
  setId: "set-1",
  athleteId: "joey",
  startedAt: DEC_1,
  attempts: 100,
  parkedAt: DEC_1 + 14 * 86_400_000,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  store.uploads = [];
  store.listeners.clear();
  actions.retryParkedClips.mockResolvedValue("started");
  actions.removeParkedClip.mockResolvedValue(true);
});

describe("the parked-clip card on the Clips tab", () => {
  it("shows nothing when no clip is parked, and a clip still retrying has no card", async () => {
    store.uploads = [parked({ parkedAt: undefined })];
    const { container } = render(<Harness />);
    await waitFor(() => expect(store.listeners.size).toBe(1));
    expect(container).toBeEmptyDOMElement();
  });

  it("names the clip, says it did not send and since when, and carries the shared caption", async () => {
    store.uploads = [parked()];
    render(<Harness />);
    const card = await screen.findByText("Back squat, set 3, 12 Dec");
    const li = card.closest("li") as HTMLElement;
    expect(li).toHaveTextContent("This clip didn't send. Waiting since 1 Dec.");
    expect(within(li).getByText(PARKED_CAPTION)).toBeInTheDocument();
    expect(within(li).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(within(li).getByRole("button", { name: "Remove from phone" })).toBeInTheDocument();
  });

  it("lists only this athlete's parked clips, oldest parked first", async () => {
    store.uploads = [
      parked({ fileId: "late", setId: "set-x", parkedAt: DEC_1 + 20 * 86_400_000 }),
      parked({ fileId: "theirs", athleteId: "someone-else" }),
      parked({ fileId: "early", parkedAt: DEC_1 + 15 * 86_400_000 }),
    ];
    const { container } = render(<Harness />);
    await waitFor(() => expect(container.querySelectorAll("[data-parked-clip]")).toHaveLength(2));
    expect([...container.querySelectorAll("[data-parked-clip]")].map((el) => el.getAttribute("data-parked-clip"))).toEqual([
      "early",
      "late",
    ]);
  });

  it("Try again lets that clip go", async () => {
    store.uploads = [parked()];
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(actions.retryParkedClips).toHaveBeenCalledWith("joey", ["file-1"]);
    expect(screen.queryByText(/No signal/)).not.toBeInTheDocument();
  });

  it("Try again with no signal says so and does not pretend it started", async () => {
    actions.retryParkedClips.mockResolvedValue("offline");
    store.uploads = [parked()];
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No signal. Try again when you're back online.")).toBeInTheDocument();
  });

  it("Remove from phone asks first, and Keep it removes nothing", async () => {
    store.uploads = [parked()];
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: "Remove from phone" }));
    expect(await screen.findByRole("heading", { name: "Remove from your phone?" })).toBeInTheDocument();
    expect(screen.getByText("Your coach never got it. This can't be undone.")).toBeInTheDocument();
    expect(actions.removeParkedClip).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(actions.removeParkedClip).not.toHaveBeenCalled();
  });

  it("Remove, once confirmed, removes that clip and no other", async () => {
    store.uploads = [parked(), parked({ fileId: "file-2", setId: "set-2", parkedAt: DEC_1 + 16 * 86_400_000 })];
    render(<Harness />);
    const firstCard = (await screen.findByText("Back squat, set 3, 12 Dec")).closest("li") as HTMLElement;
    await userEvent.click(within(firstCard).getByRole("button", { name: "Remove from phone" }));
    await userEvent.click(await screen.findByRole("button", { name: "Remove" }));
    expect(actions.removeParkedClip).toHaveBeenCalledTimes(1);
    expect(actions.removeParkedClip).toHaveBeenCalledWith("joey", "file-1");
  });

  it("falls back to a plain 'A clip' when the set cannot be looked up", async () => {
    store.uploads = [parked({ setId: "set-gone" })];
    render(<Harness />);
    expect(await screen.findByText("A clip, 1 Dec")).toBeInTheDocument();
  });
});
