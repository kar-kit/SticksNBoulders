import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RemovalNotice } from "./removal-notice";
import type { DeletionNotice } from "@/lib/video/deletion-notices";

const DEC_12 = Date.UTC(2026, 11, 12, 9, 0, 0);
const DEC_29 = Date.UTC(2026, 11, 29, 9, 0, 0);

const notices = vi.hoisted(() => ({ acknowledgeDeletionNotice: vi.fn(), markNoticesShown: vi.fn() }));
vi.mock("@/lib/video/deletion-notices", () => notices);

const upload = vi.hoisted(() => ({ attachClipToSet: vi.fn() }));
vi.mock("@/lib/video/upload", () => upload);

const facts = vi.hoisted(() => ({ found: new Set(["set-1", "set-2", "set-3"]) }));
vi.mock("@/lib/video/set-facts", () => ({
  fetchSetFacts: async (_athlete: string, ids: string[]) =>
    new Map(
      ids
        .filter((id) => facts.found.has(id))
        .map((id) => [id, { exerciseId: id === "set-2" ? "bench" : "squat", setNumber: id === "set-3" ? 1 : 3, loggedAt: DEC_12 }]),
    ),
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

const health = vi.hoisted(() => ({ ui: { status: "open" } as { status: "open" } | { status: "closed"; reason: "withdrawn" } }));
vi.mock("@/lib/legal/health-gate-client", async (original) => ({
  ...(await original<typeof import("@/lib/legal/health-gate-client")>()),
  useHealthConsent: () => health.ui,
}));

const notice = (id: string, setId: string, over: Partial<DeletionNotice> = {}): DeletionNotice => ({
  id,
  athleteId: "joey",
  setId,
  clipStartedAt: DEC_12,
  deletedAt: DEC_29,
  reason: "max-attempts",
  acknowledged: false,
  ...over,
});

const reload = vi.fn();
const show = (list: DeletionNotice[]) => render(<RemovalNotice athleteId="joey" notices={list} reload={reload} />);

beforeEach(() => {
  vi.clearAllMocks();
  facts.found = new Set(["set-1", "set-2", "set-3"]);
  health.ui = { status: "open" };
  notices.acknowledgeDeletionNotice.mockResolvedValue(true);
  notices.markNoticesShown.mockResolvedValue(undefined);
  upload.attachClipToSet.mockResolvedValue({ ok: true, fileId: "f" });
});

describe("the removal notice, one clip", () => {
  it("says which clip, why, when, and what the coach got, and does not claim the server copy is gone", async () => {
    show([notice("n1", "set-1")]);
    expect(await screen.findByRole("heading", { name: "A clip was removed" })).toBeInTheDocument();
    expect(
      await screen.findByText(
        "We couldn't send your clip for Back squat, set 3 (12 Dec) after many tries, so we removed it from your phone on 29 Dec. Your coach didn't get it.",
      ),
    ).toBeInTheDocument();
    // The sweep that clears a partial file on the server does not exist yet, so the sentence about it is not shown.
    expect(document.body).not.toHaveTextContent(/still be on our server|deleted from our server/i);
  });

  it("stays until acknowledged: Escape and a tap outside do nothing", async () => {
    show([notice("n1", "set-1")]);
    await screen.findByRole("heading", { name: "A clip was removed" });
    const dialog = document.querySelector("dialog") as HTMLDialogElement;
    fireEvent.keyDown(dialog, { key: "Escape" });
    fireEvent.click(dialog);
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(screen.getByRole("heading", { name: "A clip was removed" })).toBeInTheDocument();
    expect(notices.acknowledgeDeletionNotice).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it("OK acknowledges it and asks for the list again", async () => {
    show([notice("n1", "set-1")]);
    await userEvent.click(await screen.findByRole("button", { name: "OK" }));
    expect(notices.acknowledgeDeletionNotice).toHaveBeenCalledWith("joey", "n1");
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it("Add the clip again acknowledges on the tap and opens the picker in the same tick", async () => {
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    show([notice("n1", "set-1")]);
    const add = await screen.findByRole("button", { name: "Add the clip again" });
    await waitFor(() => expect(add).toBeInTheDocument());
    // hasSet is known only after the set has been read; wait for it to be the shown button.
    await userEvent.click(add);
    expect(click).toHaveBeenCalledTimes(1);
    expect(notices.acknowledgeDeletionNotice).toHaveBeenCalledWith("joey", "n1");
    click.mockRestore();
  });

  it("puts the picked file on that set through the same path as the camera", async () => {
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    show([notice("n1", "set-1")]);
    await userEvent.click(await screen.findByRole("button", { name: "Add the clip again" }));
    const file = new File(["video"], "squat.mp4", { type: "video/mp4" });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(input, file);
    await waitFor(() => expect(upload.attachClipToSet).toHaveBeenCalledTimes(1));
    expect(upload.attachClipToSet.mock.calls[0].slice(0, 3)).toEqual(["set-1", "joey", file]);
  });

  it("says why a picked clip was refused, instead of closing on it silently", async () => {
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    upload.attachClipToSet.mockResolvedValue({ ok: false, reason: "failed", message: "That file is empty. Try filming again." });
    show([notice("n1", "set-1")]);
    await userEvent.click(await screen.findByRole("button", { name: "Add the clip again" }));
    await userEvent.upload(document.querySelector('input[type="file"]') as HTMLInputElement, new File(["v"], "a.mp4", { type: "video/mp4" }));
    expect(await screen.findByText("That file is empty. Try filming again.")).toBeInTheDocument();
  });

  it("hides Add the clip again when the set is gone", async () => {
    facts.found = new Set();
    show([notice("n1", "set-1")]);
    await screen.findByRole("heading", { name: "A clip was removed" });
    expect(screen.getByRole("button", { name: "OK" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add the clip again" })).not.toBeInTheDocument();
  });

  it("hides Add the clip again while video is off", async () => {
    health.ui = { status: "closed", reason: "withdrawn" };
    show([notice("n1", "set-1")]);
    await screen.findByRole("heading", { name: "A clip was removed" });
    expect(screen.queryByRole("button", { name: "Add the clip again" })).not.toBeInTheDocument();
  });

  it("falls back to plain words when the set cannot be read, and never shows load or notes", async () => {
    facts.found = new Set();
    show([notice("n1", "set-1", { setLabel: undefined })]);
    expect(
      await screen.findByText(
        "We couldn't send your clip for a set (12 Dec) after many tries, so we removed it from your phone on 29 Dec. Your coach didn't get it.",
      ),
    ).toBeInTheDocument();
  });
});

describe("the removal notice, several clips", () => {
  const several = [notice("n1", "set-1"), notice("n2", "set-2"), notice("n3", "set-3")];

  it("lists them under one title with one OK and no per-row button", async () => {
    show(several);
    expect(await screen.findByRole("heading", { name: "Clips were removed" })).toBeInTheDocument();
    expect(screen.getByText("We couldn't send these after many tries, so we removed them from your phone:")).toBeInTheDocument();
    expect(await screen.findByText("Back squat, set 3, 12 Dec")).toBeInTheDocument();
    expect(await screen.findByText("Bench press, set 3, 12 Dec")).toBeInTheDocument();
    expect(screen.getByText("You can add each clip again from its set.")).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Add the clip again" })).not.toBeInTheDocument();
  });

  it("OK acknowledges every one of them", async () => {
    show(several);
    await userEvent.click(await screen.findByRole("button", { name: "OK" }));
    expect(notices.acknowledgeDeletionNotice.mock.calls.map(([, id]) => id).sort()).toEqual(["n1", "n2", "n3"]);
  });
});

describe("while the re-consent screen is up", () => {
  it("waits, and shows once it has gone", async () => {
    const { rerender } = render(<RemovalNotice athleteId="joey" notices={[notice("n1", "set-1")]} reload={reload} held />);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(document.querySelector("dialog")).toBeNull();
    rerender(<RemovalNotice athleteId="joey" notices={[notice("n1", "set-1")]} reload={reload} held={false} />);
    expect(await screen.findByRole("heading", { name: "A clip was removed" })).toBeInTheDocument();
  });
});

describe("with nothing to say", () => {
  it("renders no dialog", () => {
    show([]);
    expect(document.querySelector("dialog")).toBeNull();
  });
});

describe("the removal notice records when it was first shown", () => {
  it("marks the notices on screen once they show, so the 90 days count from then", async () => {
    show([notice("n1", "set-1"), notice("n2", "set-2")]);
    await screen.findByRole("heading", { name: "Clips were removed" });
    await waitFor(() => expect(notices.markNoticesShown).toHaveBeenCalledTimes(1));
    expect(notices.markNoticesShown).toHaveBeenCalledWith("joey", ["n1", "n2"], expect.any(Number));
  });

  it("marks nothing while the notice is held back for the re-consent screen", async () => {
    render(<RemovalNotice athleteId="joey" notices={[notice("n1", "set-1")]} reload={reload} held />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("heading", { name: "A clip was removed" })).toBeNull();
    expect(notices.markNoticesShown).not.toHaveBeenCalled();
  });

  it("does not mark again when it re-renders with the same notices", async () => {
    const view = show([notice("n1", "set-1")]);
    await screen.findByRole("heading", { name: "A clip was removed" });
    await waitFor(() => expect(notices.markNoticesShown).toHaveBeenCalledTimes(1));
    view.rerender(<RemovalNotice athleteId="joey" notices={[notice("n1", "set-1")]} reload={reload} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(notices.markNoticesShown).toHaveBeenCalledTimes(1);
  });
});
