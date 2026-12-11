import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CurrentMaxes } from "./current-maxes";

const store = vi.hoisted(() => ({
  fetchReferenceMaxes: vi.fn(),
  fetchEstimatedMaxes: vi.fn(),
  setReferenceMax: vi.fn(),
  removeReferenceMax: vi.fn(),
}));
vi.mock("@/lib/strength/reference-max-store", () => store);

const library = vi.hoisted(() => ({ fetchExerciseLibrary: vi.fn() }));
vi.mock("@/lib/exercises/library", () => library);

const dots = vi.hoisted(() => ({ fetchDots: vi.fn() }));
vi.mock("@/lib/strength/dots-store", () => dots);

vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({
    state: { status: "signed-in", user: { id: "coach", name: "Ruairi", email: "" }, coach: { isCoach: true, athleteIds: ["joey"] } },
    refresh: vi.fn(),
  }),
}));

const SQUAT = "ex-squat";
const BENCH = "ex-bench";
const DEADLIFT = "ex-dead";
const ROW = "ex-row";

const exercise = (id: string, name: string) => ({
  id,
  name,
  normalisedName: name.toLowerCase(),
  isGlobal: true,
  ownerId: null,
});

beforeEach(() => {
  // Braced, not concise: a concise arrow returns the mock and Vitest calls a
  // hook's return value as teardown.
  store.fetchReferenceMaxes.mockReset();
  store.fetchEstimatedMaxes.mockReset();
  store.setReferenceMax.mockReset();
  store.removeReferenceMax.mockReset();
  store.fetchReferenceMaxes.mockResolvedValue([]);
  store.fetchEstimatedMaxes.mockResolvedValue(new Map());
  dots.fetchDots.mockReset();
  dots.fetchDots.mockResolvedValue({ status: "no-bodyweight" });
  library.fetchExerciseLibrary.mockResolvedValue([
    exercise(SQUAT, "Squat"),
    exercise(BENCH, "Bench Press"),
    exercise(DEADLIFT, "Deadlift"),
    exercise(ROW, "Barbell Row"),
  ]);
});

const maxRow = (over: Record<string, unknown> = {}) => ({
  id: "m1",
  exerciseId: SQUAT,
  kind: "training" as const,
  valueKg: 180,
  effectiveFrom: "2026-08-12T00:00:00.000Z",
  recordedBy: "coach",
  ...over,
});

const cells = (row: HTMLElement) => within(row).getAllByRole("cell");

describe("an athlete with maxes", () => {
  it("shows each number with the date and who set it", async () => {
    store.fetchReferenceMaxes.mockResolvedValue([maxRow({ kind: "tested", recordedBy: "joey" })]);
    render(<CurrentMaxes athleteId="joey" />);

    const row = await screen.findByRole("row", { name: /Squat/ });
    const [tested] = cells(row);
    expect(tested).toHaveTextContent("180");
    expect(tested).toHaveTextContent("12 Aug");
    expect(tested).toHaveTextContent("set by them");
  });

  it("shows all three kinds side by side, not just the preferred one", async () => {
    // The blueprint asks for three per lift. The old panel showed only the one
    // preferredMax picked, which hid exactly the comparison a coach wants.
    store.fetchReferenceMaxes.mockResolvedValue([
      maxRow({ id: "t", kind: "tested", valueKg: 200 }),
      maxRow({ id: "tm", valueKg: 170 }),
    ]);
    store.fetchEstimatedMaxes.mockResolvedValue(
      new Map([[SQUAT, { valueKg: 191, asOf: "2026-09-11T00:00:00.000Z" }]]),
    );
    render(<CurrentMaxes athleteId="joey" />);

    const row = await screen.findByRole("row", { name: /Squat/ });
    const [tested, training, estimated] = cells(row);
    expect(tested).toHaveTextContent("200");
    expect(training).toHaveTextContent("170");
    expect(estimated).toHaveTextContent("191");
    expect(estimated).toHaveTextContent("from logged sets");
  });

  it("marks the training max as the one percentages use", async () => {
    store.fetchReferenceMaxes.mockResolvedValue([maxRow({ id: "t", kind: "tested", valueKg: 200 }), maxRow()]);
    render(<CurrentMaxes athleteId="joey" />);

    const row = await screen.findByRole("row", { name: /Squat/ });
    const [tested, training] = cells(row);
    expect(within(training).getByLabelText("used for percentages")).toBeInTheDocument();
    expect(within(tested).queryByLabelText("used for percentages")).not.toBeInTheDocument();
  });

  it("leaves out non-competition lifts with no max at all", async () => {
    render(<CurrentMaxes athleteId="joey" />);
    await screen.findByRole("row", { name: /Squat/ });
    expect(screen.queryByRole("row", { name: /Barbell Row/ })).not.toBeInTheDocument();
  });
});

describe("a self-reported max", () => {
  const reported = (over: Record<string, unknown> = {}) =>
    maxRow({ id: "r", kind: "tested", source: "self_reported", recordedBy: "joey", valueKg: 250, effectiveFrom: "2026-12-11T00:00:00.000Z", ...over });

  it("shows beside the proven figure with a visible badge, and never in place of it", async () => {
    store.fetchReferenceMaxes.mockResolvedValue([maxRow({ id: "t", kind: "tested", valueKg: 200 }), reported()]);
    render(<CurrentMaxes athleteId="joey" />);

    const row = await screen.findByRole("row", { name: /Squat/ });
    const [tested] = cells(row);
    // The proven number leads the cell; the reported one follows, marked.
    expect(tested.textContent?.indexOf("200")).toBeLessThan(tested.textContent?.indexOf("250") ?? -1);
    expect(within(tested).getByLabelText("Self-reported 250 kilograms, not proven in the app")).toBeVisible();
    expect(within(tested).getByText("self-reported")).toBeVisible();
  });

  it("with no proven figure the tested cell stays empty above it: the reported number is not promoted", async () => {
    store.fetchReferenceMaxes.mockResolvedValue([reported()]);
    render(<CurrentMaxes athleteId="joey" />);

    const row = await screen.findByRole("row", { name: /Squat/ });
    const [tested] = cells(row);
    expect(within(tested).getByText("self-reported")).toBeVisible();
    // Nothing in the cell claims a proven or percentage-basis number.
    expect(within(tested).queryByLabelText("used for percentages")).not.toBeInTheDocument();
    expect(tested).not.toHaveTextContent("set by them");
  });

  it("is never marked as the number a percentage uses", async () => {
    store.fetchReferenceMaxes.mockResolvedValue([reported()]);
    render(<CurrentMaxes athleteId="joey" />);
    await screen.findByRole("row", { name: /Squat/ });
    expect(screen.queryByLabelText("used for percentages")).not.toBeInTheDocument();
  });

  it("explains itself once, in a caption, only when one is on show", async () => {
    store.fetchReferenceMaxes.mockResolvedValue([reported()]);
    const first = render(<CurrentMaxes athleteId="joey" />);
    expect(await screen.findByText(/the athlete’s own word from onboarding/)).toBeVisible();
    first.unmount();

    store.fetchReferenceMaxes.mockResolvedValue([maxRow({ kind: "tested" })]);
    render(<CurrentMaxes athleteId="joey" />);
    await screen.findByRole("row", { name: /Squat/ });
    expect(screen.queryByText(/the athlete’s own word from onboarding/)).not.toBeInTheDocument();
    expect(screen.queryByText("self-reported")).not.toBeInTheDocument();
  });
});

describe("only the competition lifts", () => {
  it("lists squat, bench and deadlift in that order and nothing else, even a lift with an e1RM", async () => {
    store.fetchReferenceMaxes.mockResolvedValue([maxRow({ exerciseId: ROW, kind: "tested", valueKg: 140 })]);
    store.fetchEstimatedMaxes.mockResolvedValue(new Map([[ROW, { valueKg: 150, asOf: "2026-09-14" }]]));
    render(<CurrentMaxes athleteId="joey" />);
    await screen.findByRole("row", { name: /Squat/ });
    const names = screen.getAllByRole("rowheader").map((cell) => cell.textContent);
    expect(names).toEqual(["Squat", "Bench Press", "Deadlift", "DOTS"]);
  });
});

describe("DOTS, in the same table", () => {
  const ready = {
    status: "ready",
    score: 402.84,
    totalKg: 594,
    bodyweightKg: 82.3,
    measuredOn: "2026-10-16",
    stale: false,
    lifts: [
      { lift: "squat", valueKg: 202.5, kind: "estimated" },
      { lift: "bench press", valueKg: 144, kind: "estimated" },
      { lift: "deadlift", valueKg: 247.5, kind: "estimated" },
    ],
  };

  it("is the last row, with the score and the total it came from", async () => {
    dots.fetchDots.mockResolvedValue(ready);
    render(<CurrentMaxes athleteId="joey" />);
    const row = await screen.findByRole("row", { name: /^DOTS/ });
    expect(row).toHaveTextContent("402.8");
    expect(row).toHaveTextContent("from 202.5 / 144 / 247.5 at 82.3 kg");
    expect(dots.fetchDots).toHaveBeenCalledWith("joey");
    const rows = screen.getAllByRole("row");
    expect(rows[rows.length - 1]).toBe(row);
  });

  it("dates the bodyweight behind a stale score", async () => {
    dots.fetchDots.mockResolvedValue({ ...ready, stale: true, measuredOn: "2026-09-20" });
    render(<CurrentMaxes athleteId="joey" />);
    expect(await screen.findByRole("row", { name: /^DOTS/ })).toHaveTextContent("weighed 20 Sep");
  });

  it("says what it is waiting on, in the coach's words, when there is no score", async () => {
    dots.fetchDots.mockResolvedValue({ status: "incomplete-total", missing: ["deadlift"] });
    render(<CurrentMaxes athleteId="joey" />);
    expect(await screen.findByRole("row", { name: /^DOTS/ })).toHaveTextContent(
      "Waiting on deadlift — no tested max and nothing logged yet.",
    );
  });

  it("leaves the row out, and the maxes up, when DOTS cannot be read", async () => {
    dots.fetchDots.mockRejectedValue(new Error("offline"));
    render(<CurrentMaxes athleteId="joey" />);
    await screen.findByRole("row", { name: /Squat/ });
    expect(screen.queryByRole("row", { name: /^DOTS/ })).not.toBeInTheDocument();
  });

  it("is read again after a save, so a new max moves the score", async () => {
    dots.fetchDots.mockResolvedValue(ready);
    store.setReferenceMax.mockResolvedValue("new-row");
    const user = userEvent.setup();
    render(<CurrentMaxes athleteId="joey" />);
    await user.click(await screen.findByRole("button", { name: "Set tested for Bench Press" }));
    dots.fetchDots.mockResolvedValue({ ...ready, score: 410.11 });
    await user.type(screen.getByLabelText("tested for Bench Press, kg"), "150{Enter}");
    expect(await screen.findByText("410.1")).toBeInTheDocument();
    expect(dots.fetchDots).toHaveBeenCalledTimes(2);
  });
});

describe("an athlete with nothing yet", () => {
  /** Ruairi's first session is an entirely empty account. */
  it("still offers the three competition lifts to set a first max on", async () => {
    render(<CurrentMaxes athleteId="joey" />);
    expect(await screen.findByRole("button", { name: "Set training max for Squat" })).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /Bench Press/ })).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /Deadlift/ })).toBeInTheDocument();
  });
});

describe("setting a max inline", () => {
  it("saves what the coach typed against the right lift and kind", async () => {
    store.setReferenceMax.mockResolvedValue("new-row");
    const user = userEvent.setup();
    render(<CurrentMaxes athleteId="joey" />);

    await user.click(await screen.findByRole("button", { name: "Set training max for Squat" }));
    await user.type(screen.getByLabelText("training max for Squat, kg"), "182,5{Enter}");

    await waitFor(() => expect(store.setReferenceMax).toHaveBeenCalledTimes(1));
    expect(store.setReferenceMax.mock.calls[0][0]).toMatchObject({
      athleteId: "joey",
      exerciseId: SQUAT,
      kind: "training",
      valueKg: 182.5,
    });
    expect(await screen.findByRole("status")).toHaveTextContent("Saved 182.5 training max on Squat");
    // Refetched, so the grid shows what the server now holds.
    expect(store.fetchReferenceMaxes).toHaveBeenCalledTimes(2);
  });

  it("holds a future-dated max back until its day, from local midnight", async () => {
    // Next block's training max. Dropping the date would make it effective
    // now and re-price every % line on the athlete's phone today. 19 Oct is
    // still BST, so a UTC midnight would be an hour late in London.
    store.setReferenceMax.mockResolvedValue("new-row");
    const user = userEvent.setup();
    render(<CurrentMaxes athleteId="joey" />);

    await user.click(await screen.findByRole("button", { name: "Set training max for Squat" }));
    const date = screen.getByLabelText("Takes effect from");
    await user.clear(date);
    await user.type(date, "2026-10-19");
    await user.type(screen.getByLabelText("training max for Squat, kg"), "190{Enter}");

    await waitFor(() => expect(store.setReferenceMax).toHaveBeenCalledTimes(1));
    const sent = store.setReferenceMax.mock.calls[0][0];
    expect(sent).toMatchObject({ exerciseId: SQUAT, kind: "training", valueKg: 190 });
    expect(sent.effectiveFrom).toEqual(new Date(2026, 9, 19));
  });

  it("defaults to today's date as the athlete's clock reads it, just after midnight", async () => {
    // 23:30 UTC on Sunday 11 Oct is 00:30 on Monday 12 Oct in London. The
    // default must be the local day, or a late-night edit lands a day early.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-11T23:30:00Z"));
    try {
      store.setReferenceMax.mockResolvedValue("new-row");
      const user = userEvent.setup();
      render(<CurrentMaxes athleteId="joey" />);

      await user.click(await screen.findByRole("button", { name: "Set training max for Squat" }));
      await user.type(screen.getByLabelText("training max for Squat, kg"), "185{Enter}");

      await waitFor(() => expect(store.setReferenceMax).toHaveBeenCalledTimes(1));
      const now = new Date();
      expect(store.setReferenceMax.mock.calls[0][0].effectiveFrom).toEqual(
        new Date(now.getFullYear(), now.getMonth(), now.getDate()),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses something that is not a weight before any round trip", async () => {
    const user = userEvent.setup();
    render(<CurrentMaxes athleteId="joey" />);

    await user.click(await screen.findByRole("button", { name: "Set tested for Bench Press" }));
    await user.type(screen.getByLabelText("tested for Bench Press, kg"), "75%{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("Type a weight in kilos");
    expect(store.setReferenceMax).not.toHaveBeenCalled();
  });

  it("shows the server's reason when it refuses", async () => {
    store.setReferenceMax.mockRejectedValue(new Error("A max over 600kg is a typo."));
    const user = userEvent.setup();
    render(<CurrentMaxes athleteId="joey" />);

    await user.click(await screen.findByRole("button", { name: "Set tested for Squat" }));
    await user.type(screen.getByLabelText("tested for Squat, kg"), "6000{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("A max over 600kg is a typo.");
  });

  it("cancels on Escape without writing", async () => {
    const user = userEvent.setup();
    render(<CurrentMaxes athleteId="joey" />);

    await user.click(await screen.findByRole("button", { name: "Set tested for Squat" }));
    await user.type(screen.getByLabelText("tested for Squat, kg"), "200{Escape}");

    expect(screen.queryByLabelText("tested for Squat, kg")).not.toBeInTheDocument();
    expect(store.setReferenceMax).not.toHaveBeenCalled();
  });

  it("undoes a save by deleting the row it just wrote", async () => {
    store.setReferenceMax.mockResolvedValue("new-row");
    store.removeReferenceMax.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<CurrentMaxes athleteId="joey" />);

    await user.click(await screen.findByRole("button", { name: "Set training max for Deadlift" }));
    await user.type(screen.getByLabelText("training max for Deadlift, kg"), "220{Enter}");
    await user.click(await screen.findByRole("button", { name: "Undo" }));

    await waitFor(() => expect(store.removeReferenceMax).toHaveBeenCalledWith("new-row"));
  });
});

describe("when the read fails", () => {
  it("says the maxes could not load rather than showing none", async () => {
    // "No maxes yet" for a failed read would tell a coach their athlete has
    // never been tested, which is a different and much worse lie.
    store.fetchReferenceMaxes.mockImplementation(async () => {
      throw new Error("offline");
    });
    render(<CurrentMaxes athleteId="joey" />);
    expect(await screen.findByText(/Couldn’t load maxes/)).toBeInTheDocument();
  });
});

describe("switching athletes", () => {
  it("does not leave the previous athlete's numbers on screen", async () => {
    store.fetchReferenceMaxes.mockResolvedValue([maxRow({ valueKg: 180 })]);
    const view = render(<CurrentMaxes athleteId="joey" />);
    await screen.findByText("180");

    let release: (value: unknown) => void = () => {};
    store.fetchReferenceMaxes.mockReturnValue(new Promise((resolve) => (release = resolve)));
    view.rerender(<CurrentMaxes athleteId="sam" />);

    // Loading, not Joey's 180 under Sam's name, while Sam's numbers are on the way.
    expect(screen.queryByText("180")).not.toBeInTheDocument();
    release([maxRow({ valueKg: 205 })]);
    await waitFor(() => expect(screen.getByText("205")).toBeInTheDocument());
  });
});
