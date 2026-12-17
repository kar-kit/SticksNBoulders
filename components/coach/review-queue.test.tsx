import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ReviewQueue } from "./review-queue";
import type { ClipSet } from "@/lib/review/queue";
import { MAX_FILES } from "@/lib/video/clip-limits";

/**
 * Order 16.6 on the Review Queue: an athlete unlinking is a normal state. Their
 * clips leave with a reason, nothing on screen errors, and a re-link puts them
 * back. The queue's own behaviour (ordering, advancing) is tested in
 * lib/review/queue.test.ts; this covers what a revoked link does to it, and
 * playback URLs for a queue longer than /api/clip will mint in one request.
 */

const session = vi.hoisted(() => ({ athleteIds: ["joey", "sam"], refresh: vi.fn() }));
vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({
    state: {
      status: "signed-in",
      user: { id: "coach", name: "Ruairi Deane", email: "r@example.com" },
      coach: { isCoach: true, athleteIds: session.athleteIds },
    },
    refresh: session.refresh,
  }),
}));

const role = vi.hoisted(() => ({ fetchCoachStatus: vi.fn() }));
vi.mock("@/lib/auth/role", () => role);

vi.mock("@/lib/auth/athletes", () => ({
  fetchAthleteNames: async (ids: string[]) =>
    ids.map((id) => ({ id, name: id === "joey" ? "Joey Pang" : "Sam Tierney" })),
}));

let onLinkChange: () => void = () => {};
vi.mock("@/lib/coach/coach-links-store", () => ({
  subscribeToLinks: (_db: string, cb: () => void) => {
    onLinkChange = cb;
    return () => {};
  },
}));

vi.mock("@/appwrite/browser-client", () => ({ browserAppwrite: () => ({ databaseId: "db" }) }));

const clip = (id: string, athleteId: string, loggedAt: string): ClipSet => ({
  id,
  athleteId,
  exerciseId: `ex-${id}`,
  sessionId: `sess-${id}`,
  setIndex: 1,
  loadKg: 180,
  reps: 3,
  rpe: 8,
  e1rmKg: 200,
  loggedAt,
  videoFileId: `file-${id}`,
  notes: null,
});

const ALL = [
  clip("joey-1", "joey", "2026-09-20T10:00:00.000Z"),
  clip("joey-2", "joey", "2026-09-21T10:00:00.000Z"),
  clip("sam-1", "sam", "2026-09-22T10:00:00.000Z"),
];

const queueStore = vi.hoisted(() => ({
  fetchClips: vi.fn(),
  fetchReviews: vi.fn(),
  fetchExerciseNames: vi.fn(),
  fetchSessionSets: vi.fn(),
  fetchRecentSets: vi.fn(),
  fetchClipUrls: vi.fn(),
  clearClip: vi.fn(),
  restoreClip: vi.fn(),
  subscribeToClips: vi.fn(),
}));
vi.mock("@/lib/review/queue-store", () => queueStore);

const commentStore = vi.hoisted(() => ({ fetchCommentsForSets: vi.fn(), submitComment: vi.fn() }));
vi.mock("@/lib/review/comment-store", () => commentStore);

const replies = vi.hoisted(() => ({ useMarkThreadRead: vi.fn() }));
vi.mock("@/lib/review/coach-replies-context", () => replies);

let linked: string[] = [];

beforeEach(() => {
  linked = ["joey", "sam"];
  session.athleteIds = ["joey", "sam"];
  session.refresh.mockResolvedValue(undefined);
  role.fetchCoachStatus.mockImplementation(async () => ({ isCoach: linked.length > 0, athleteIds: [...linked] }));
  // The instance filters by permission: a coach who left the circle simply
  // gets fewer rows back, never an error.
  queueStore.fetchClips.mockImplementation(async (ids: string[]) => ALL.filter((c) => ids.includes(c.athleteId)));
  queueStore.fetchReviews.mockResolvedValue(new Map());
  queueStore.fetchExerciseNames.mockImplementation(
    async (ids: string[]) => new Map(ids.map((id) => [id, id.includes("sam") ? "Bench Press" : "Squat"])),
  );
  queueStore.fetchSessionSets.mockResolvedValue([]);
  queueStore.fetchRecentSets.mockResolvedValue([]);
  queueStore.fetchClipUrls.mockResolvedValue(new Map());
  queueStore.clearClip.mockResolvedValue(undefined);
  queueStore.subscribeToClips.mockReturnValue(() => {});
  commentStore.fetchCommentsForSets.mockResolvedValue([]);
});

it("marks the thread under the clip on screen read, with the comments it shows (F26)", async () => {
  const reply = { id: "r1", setId: "joey-1", athleteId: "joey", authorId: "joey", body: "Felt it.", parentId: null, createdAt: "2026-09-21T09:00:00.000Z" };
  commentStore.fetchCommentsForSets.mockResolvedValue([reply]);
  render(<ReviewQueue />);
  await screen.findByText("3 waiting");
  await waitFor(() => expect(replies.useMarkThreadRead).toHaveBeenLastCalledWith("joey-1", [reply]));
});

it("reads who is linked fresh, so a stale session never lists an ex-athlete's clips", async () => {
  linked = ["sam"]; // Joey unlinked after the app loaded.
  render(<ReviewQueue />);
  expect(await screen.findByText("1 waiting")).toBeInTheDocument();
  expect(queueStore.fetchClips).toHaveBeenCalledWith(["sam"]);
  expect(screen.queryByText("Joey Pang")).not.toBeInTheDocument();
  // The rail and badge read the session, so it is corrected too.
  expect(session.refresh).toHaveBeenCalled();
});

it("drops an athlete's clips live when they unlink, and says why", async () => {
  render(<ReviewQueue />);
  expect(await screen.findByText("3 waiting")).toBeInTheDocument();

  linked = ["sam"];
  act(() => onLinkChange());

  expect(await screen.findByText("1 waiting")).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent(
    "2 clips left the queue because the athletes who filmed them are no longer linked with you.",
  );
  expect(screen.queryByText(/would not load/)).not.toBeInTheDocument();
});

it("flushes a half-written comment on a clip that left", async () => {
  render(<ReviewQueue />);
  const box = await screen.findByRole("textbox");
  await userEvent.type(box, "Knees caving on the way up");

  linked = ["sam"];
  act(() => onLinkChange());

  await screen.findByText("1 waiting");
  expect(screen.getByRole("textbox")).toHaveValue("");
});

it("treats a refused comment as a possible unlink and re-reads", async () => {
  render(<ReviewQueue />);
  const box = await screen.findByRole("textbox");
  await userEvent.type(box, "Brace harder");

  // The athlete unlinked a moment ago and realtime has not said so yet.
  linked = ["sam"];
  commentStore.submitComment.mockResolvedValue({ ok: false, reason: "failed" });
  await userEvent.keyboard("{Control>}{Enter}{/Control}");

  expect(await screen.findByText("1 waiting")).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent(/left the queue/);
});

it("shows the reason on the empty screen when the last athlete leaves", async () => {
  linked = ["joey"];
  session.athleteIds = ["joey"];
  render(<ReviewQueue />);
  await screen.findByText("2 waiting");

  linked = [];
  act(() => onLinkChange());

  expect(await screen.findByText("Nothing to review")).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent(/2 clips left the queue/);
});

it("puts the clips back on re-link and clears the notice", async () => {
  render(<ReviewQueue />);
  await screen.findByText("3 waiting");

  linked = ["sam"];
  act(() => onLinkChange());
  await screen.findByText("1 waiting");

  linked = ["joey", "sam"];
  act(() => onLinkChange());
  expect(await screen.findByText("3 waiting")).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
});

it("leaves Enter on the focused Adjust program link to the link, rather than clearing the clip", async () => {
  render(<ReviewQueue />);
  await screen.findByText("3 waiting");
  const adjust = screen.getByRole("link", { name: /Adjust program/ });
  expect(adjust).toHaveAttribute("href", "/coach/programs?athlete=joey");
  expect(adjust).toHaveAttribute("target", "_blank");

  // The comment box takes focus when the clip arrives, in an effect that can
  // land after "3 waiting" is on screen. Let it land first: otherwise it can
  // pull focus off the link. Enter then goes to the textarea, which ignores
  // it, and "2 waiting" never shows.
  await waitFor(() => expect(screen.getByRole("textbox")).toHaveFocus());

  adjust.focus();
  expect(adjust).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(queueStore.clearClip).not.toHaveBeenCalled();
  expect(screen.getByText("3 waiting")).toBeInTheDocument();

  // Off the link, Enter still clears and advances, as before.
  adjust.blur();
  expect(document.body).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(await screen.findByText("2 waiting")).toBeInTheDocument();
  expect(queueStore.clearClip).toHaveBeenCalledWith(
    "coach",
    expect.objectContaining({ id: "joey-1", athleteId: "joey", videoFileId: ALL[0].videoFileId }),
  );
});

it("marks a clip the athlete left a note on, and shows the note beside it (F11)", async () => {
  queueStore.fetchClips.mockImplementation(async (ids: string[]) =>
    [{ ...ALL[0], notes: "Hip pinched" }, ALL[1], ALL[2]].filter((c) => ids.includes(c.athleteId)),
  );
  render(<ReviewQueue />);
  await screen.findByText("3 waiting");
  expect(screen.getAllByRole("img", { name: "athlete left a note" })).toHaveLength(1);
  // The first clip is the current one, so its note is in the context panel.
  expect(screen.getByText("“Hip pinched”")).toBeInTheDocument();
});

/** Joey's clips, oldest first, enough of them to need more than one URL request. */
const many = (count: number): ClipSet[] =>
  Array.from({ length: count }, (_, i) =>
    clip(`n${String(i).padStart(3, "0")}`, "joey", new Date(Date.UTC(2026, 8, 1, 0, i)).toISOString()),
  );

const mint = async (batch: readonly string[]) => new Map(batch.map((id) => [id, `/api/clip/${id}`]));

describe("a playback url that expires", () => {
  /**
   * Batches are minted when the queue changes, and the ticket lasts five
   * minutes. When the player reports the current clip failing, the queue
   * mints just that one again rather than leaving the coach on a dead clip.
   */
  it("re-mints the current clip's url when the player reports it failing", async () => {
    queueStore.fetchClipUrls.mockImplementation(async (batch: readonly string[]) =>
      batch.length === 1
        ? new Map([[batch[0], `/api/clip/${batch[0]}?t=fresh`]])
        : new Map(batch.map((id) => [id, `/api/clip/${id}?t=stale`])),
    );
    const { container } = render(<ReviewQueue />);
    await waitFor(() =>
      expect(container.querySelector("video")).toHaveAttribute("src", "/api/clip/file-joey-1?t=stale"),
    );

    act(() => {
      container.querySelector("video")!.dispatchEvent(new Event("error"));
    });

    await waitFor(() =>
      expect(container.querySelector("video")).toHaveAttribute("src", "/api/clip/file-joey-1?t=fresh"),
    );
    expect(queueStore.fetchClipUrls).toHaveBeenLastCalledWith(["file-joey-1"]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("asks for the proxy a row names, keyed by the clip, and re-mints it the same way (v22)", async () => {
    queueStore.fetchClips.mockResolvedValue([{ ...ALL[0], videoProxyId: "file-joey-1_proxy" }, ALL[1]]);
    queueStore.fetchClipUrls.mockImplementation(async (batch: ReadonlyArray<string | { fileId: string }>) =>
      new Map(batch.map((c) => (typeof c === "string" ? [c, `/api/clip/${c}?t=x`] : [c.fileId, `/api/clip/${c.fileId}_proxy?t=x`]))),
    );
    const { container } = render(<ReviewQueue />);
    await waitFor(() =>
      expect(container.querySelector("video")).toHaveAttribute("src", "/api/clip/file-joey-1_proxy?t=x"),
    );
    expect(queueStore.fetchClipUrls.mock.calls[0][0]).toEqual([
      { fileId: "file-joey-1", proxyId: "file-joey-1_proxy" },
      "file-joey-2",
    ]);

    act(() => {
      container.querySelector("video")!.dispatchEvent(new Event("error"));
    });
    await waitFor(() =>
      expect(queueStore.fetchClipUrls).toHaveBeenLastCalledWith([{ fileId: "file-joey-1", proxyId: "file-joey-1_proxy" }]),
    );
  });
});

describe("playback urls for a long queue", () => {
  it("asks for no more than MAX_FILES a request, so 61 clips still play", async () => {
    queueStore.fetchClips.mockResolvedValue(many(MAX_FILES + 1));
    queueStore.fetchClipUrls.mockImplementation(async (batch: readonly string[]) => {
      if (batch.length > MAX_FILES) throw new Error("clip urls failed: 400");
      return mint(batch);
    });
    const { container } = render(<ReviewQueue />);

    expect(await screen.findByText("61 waiting")).toBeInTheDocument();
    await waitFor(() => expect(container.querySelector("video")).toHaveAttribute("src", "/api/clip/file-n000"));
    expect(queueStore.fetchClipUrls.mock.calls.map(([batch]) => batch.length).sort()).toEqual([1, 60]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("plays the first batch while a later one is still in flight", async () => {
    queueStore.fetchClips.mockResolvedValue(many(130));
    queueStore.fetchClipUrls.mockImplementation((batch: readonly string[]) =>
      batch.length === 60 && batch[0] === "file-n000" ? mint(batch) : new Promise(() => {}),
    );
    const { container } = render(<ReviewQueue />);

    await screen.findByText("130 waiting");
    await waitFor(() => expect(container.querySelector("video")).toHaveAttribute("src", "/api/clip/file-n000"));
  });

  it("names a failed batch, keeps the batches that landed, and retries on request", async () => {
    queueStore.fetchClips.mockResolvedValue(many(130));
    let healthy = false;
    queueStore.fetchClipUrls.mockImplementation(async (batch: readonly string[]) => {
      // The middle batch of three is the one that fails.
      if (!healthy && batch[0] === "file-n060") throw new Error("clip urls failed: 500");
      return mint(batch);
    });
    const { container } = render(<ReviewQueue />);

    // The clip on screen is in a batch that landed: it plays, and the failure is still said.
    expect(await screen.findByRole("alert")).toHaveTextContent("60 clips could not be prepared for playback.");
    await waitFor(() => expect(container.querySelector("video")).toHaveAttribute("src", "/api/clip/file-n000"));
    expect(screen.getByText("130 waiting")).toBeInTheDocument();

    healthy = true;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("says so in the player when the current clip is the one that failed", async () => {
    queueStore.fetchClips.mockResolvedValue(many(3));
    queueStore.fetchClipUrls.mockRejectedValue(new Error("clip urls failed: 500"));
    const { container } = render(<ReviewQueue />);

    expect(await screen.findByRole("alert")).toHaveTextContent("3 clips could not be prepared for playback.");
    expect(screen.getByText(/video for this clip could not be loaded/)).toBeInTheDocument();
    expect(screen.queryByText("Loading the clip…")).not.toBeInTheDocument();
    expect(container.querySelector("video")).toBeNull();
  });
});

it("puts a clip back when the athlete replaced the one this coach cleared (v18)", async () => {
  queueStore.fetchReviews.mockResolvedValue(
    new Map<string, string | null>([
      // Cleared, then replaced: the review names the old file.
      ["joey-1", "an-older-take"],
      // Cleared and unchanged.
      ["joey-2", ALL[1].videoFileId],
      // Cleared before v18, which recorded no file: still cleared.
      ["sam-1", null],
    ]),
  );
  render(<ReviewQueue />);
  expect(await screen.findByText("1 waiting")).toBeInTheDocument();
});
