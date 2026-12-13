import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProgramEditor } from "./program-editor";
import { clearClip } from "@/lib/programming/clipboard";
import type { Prescription, ProgramTree } from "@/lib/programming/program";
import { planDay, remainingShape, targetsFor } from "@/lib/programming/session-plan";

const viewer = vi.hoisted(() => ({ id: "ruairi" }));
vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({
    state: { status: "signed-in", user: { id: viewer.id, name: "R", email: "r@e.com" }, coach: { isCoach: true, athleteIds: ["joey"] } },
    refresh: vi.fn(),
  }),
}));
vi.mock("@/lib/auth/athletes", () => ({
  fetchAthleteNames: async (ids: string[]) => ids.map((id) => ({ id, name: id === "andrea" ? "Andrea" : "Joey" })),
}));
vi.mock("@/lib/exercises/library", () => ({
  fetchExerciseLibrary: async () => [
    { id: "squat", name: "Squat", normalisedName: "squat", isGlobal: true },
    { id: "bench", name: "Bench Press", normalisedName: "bench press", isGlobal: true },
    { id: "deadlift", name: "Deadlift", normalisedName: "deadlift", isGlobal: true, videoDefault: true },
  ],
}));

const athleteMaxes = vi.hoisted(() => ({
  entries: [] as unknown[],
  fail: false,
  set: vi.fn<(input: Record<string, unknown>) => Promise<string>>(),
}));
vi.mock("@/lib/strength/reference-max-store", () => ({
  fetchReferenceMaxes: async () => {
    if (athleteMaxes.fail) throw new Error("offline");
    return athleteMaxes.entries;
  },
  fetchEstimatedMaxes: async () => new Map(),
  setReferenceMax: (input: Record<string, unknown>) => athleteMaxes.set(input),
}));

// The context drawer's reads: the athlete's sessions and sets, their clips and this coach's reviews.
const context = vi.hoisted(() => ({
  sessions: [{ id: "s1" }] as Array<{ id: string }>,
  sets: [] as unknown[],
  clips: [] as unknown[],
  reviewed: new Set<string>(),
}));
vi.mock("@/lib/logging/session-store", () => ({ fetchRecentSessions: async () => context.sessions }));
vi.mock("@/lib/logging/history-store", () => ({ fetchSetsForSessions: async () => context.sets }));
vi.mock("@/lib/review/queue-store", () => ({
  fetchClips: async () => context.clips,
  // Reviews from before v18 name no clip, so each counts for the set's clip.
  fetchReviews: async () => new Map([...context.reviewed].map((id) => [id, null])),
}));
const squatMax = {
  id: "m1",
  exerciseId: "squat",
  kind: "training",
  valueKg: 200,
  effectiveFrom: "2026-09-01T00:00:00Z",
  recordedBy: "ruairi",
};

const store = vi.hoisted(() => ({
  tree: null as unknown,
  send: vi.fn<(op: Record<string, unknown>) => Promise<{ rowId: string }>>(),
  logged: new Set<string>() as Set<string> | "fail",
}));
vi.mock("@/lib/programming/program-store", () => ({
  fetchProgramTree: async () => store.tree,
  sendProgramOp: (op: Record<string, unknown>) => store.send(op),
  fetchLoggedDayIds: async () => {
    if (store.logged === "fail") throw new Error("offline");
    return store.logged;
  },
}));

const tree = (): ProgramTree => ({
  id: "p1",
  coachId: "ruairi",
  athleteId: "joey",
  name: "Autumn block",
  status: "draft",
  startOn: "2026-10-05",
  notes: null,
  templateId: null,
  createdAt: "",
  updatedAt: "",
  blocks: [
    {
      id: "b1",
      programId: "p1",
      position: 0,
      name: "Block 1",
      notes: null,
      weeks: [
        {
          id: "w1",
          programId: "p1",
          blockId: "b1",
          position: 0,
          label: null,
          status: "draft",
          notes: null,
          days: [
            {
              id: "d1",
              programId: "p1",
              blockId: "b1",
              weekId: "w1",
              position: 0,
              label: "Squat day",
              scheduledOn: "2026-10-05",
              notes: null,
              prescriptions: [
                line("l1", "squat", 0, { setCount: 1, reps: 5, load: "@8", loadKind: "rpe" }),
                line("l2", "squat", 1, { setCount: 3, reps: 5, load: "75%", loadKind: "percent" }),
              ],
            },
          ],
        },
        { id: "w2", programId: "p1", blockId: "b1", position: 1, label: null, status: "draft", notes: null, days: [] },
      ],
    },
  ],
});

function line(id: string, exerciseId: string, position: number, over: Record<string, unknown>) {
  return {
    id,
    programId: "p1",
    weekId: "w1",
    dayId: "d1",
    exerciseId,
    position,
    setCount: 1,
    reps: null,
    repMax: null,
    load: null,
    loadKind: null,
    restSeconds: null,
    notes: null,
    updatedAt: "",
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  viewer.id = "ruairi";
  athleteMaxes.entries = [squatMax];
  athleteMaxes.fail = false;
  athleteMaxes.set.mockResolvedValue("m-new");
  context.sets = [];
  context.clips = [];
  context.reviewed = new Set();
  window.localStorage.clear();
  window.sessionStorage.clear();
  clearClip();
  store.tree = tree();
  store.logged = new Set();
  store.send.mockResolvedValue({ rowId: "new" });
});

const ready = async () => {
  render(<ProgramEditor programId="p1" />);
  return screen.findByRole("region", { name: "Squat day" });
};

describe("the Program Editor grid", () => {
  it("lists the weeks in the outline and lays out the day's lines with what each load cell landed as", async () => {
    const day = await ready();
    const outline = screen.getByRole("navigation", { name: "Program outline" });
    expect(within(outline).getAllByRole("button", { name: /^Week/ }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Week 1, draft",
      "Week 2, draft",
    ]);
    expect(await within(day).findByRole("row", { name: "Squat day line 1: Squat" })).toBeInTheDocument();
    expect(within(day).getByText("RPE 8 · athlete picks the weight")).toBeInTheDocument();
    // Each set has its own row, and its own read of what the load landed as.
    expect(within(day).getAllByText("Percent · 75% of training max")).toHaveLength(3);
    expect(within(day).getAllByRole("row", { name: /^Squat day line 1: Squat, set \d$/ })).toHaveLength(4);
  });

  it("saves a cell when it is left, sending only that field, and re-labels the load", async () => {
    const user = userEvent.setup();
    await ready();
    const load = screen.getByRole("textbox", { name: "Squat set 1 load" });
    await user.clear(load);
    await user.type(load, "75% @8");
    await user.tab();
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "updatePrescription", prescriptionId: "l1", load: "75% @8" }),
    );
    expect(screen.getByText("Capped · 75% of training max, stop at RPE 8")).toBeInTheDocument();
  });

  it("says why a cell will not save, and sends nothing", async () => {
    const user = userEvent.setup();
    await ready();
    const reps = screen.getByRole("textbox", { name: "Squat set 1 reps" });
    await user.clear(reps);
    await user.type(reps, "lots");
    await user.tab();
    expect(await screen.findByRole("alert")).toHaveTextContent("Reps is a number like 5, or a range like 8-10");
    expect(store.send).not.toHaveBeenCalled();
  });

  it("has no Sets or Warm-up column: the rows are the sets, and a warm-up is a tag on a row", async () => {
    await ready();
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    // Pause and backoff are options, not columns (F34). The Load header says once what it takes.
    expect(headers.slice(0, 7)).toEqual(["Exercise", "Reps", "Load (75%, @8 or 142.5)", "RPE", "Rest", "Note", "Video"]);
    expect(screen.queryByRole("textbox", { name: /^Sets, line/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /^Warm-up, line/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole("checkbox", { name: /^Squat set \d warm-up$/ })).toHaveLength(4);
  });

  it("never prints the empty-load hint on a row: it lives in the Load header", async () => {
    (store.tree as ProgramTree).blocks[0].weeks[0].days[0].prescriptions[1].load = null;
    await ready();
    expect(screen.getByRole("textbox", { name: "Squat set 2 load" })).toHaveValue("");
    expect(screen.queryByText(/No load yet/)).not.toBeInTheDocument();
    expect(screen.queryByText(/type 75%, @8 or 142.5/)).not.toBeInTheDocument();
    // On a phone the column name sits above each field: the same short hint, once per field label, not a sentence.
    expect(screen.getByRole("textbox", { name: "Squat set 2 load" }).closest("td")).toHaveAttribute("data-label", "Load (75%, @8 or 142.5)");
  });

  it("flags an exercise video-required from the keyboard, writing that one field to each of its lines", async () => {
    const user = userEvent.setup();
    await ready();
    const toggle = screen.getByRole("checkbox", { name: "Video required, line 1" });
    expect(toggle).not.toBeChecked();
    // Video is the exercise row's last cell, straight after the exercise itself.
    screen.getByRole("button", { name: "Squat" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(toggle).toHaveFocus();
    await user.keyboard(" ");
    // A flagged line asks for a clip on each of its sets, so every line of the exercise carries the flag.
    await waitFor(() => {
      expect(store.send).toHaveBeenCalledWith({ op: "updatePrescription", prescriptionId: "l1", videoRequired: true });
      expect(store.send).toHaveBeenCalledWith({ op: "updatePrescription", prescriptionId: "l2", videoRequired: true });
    });
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Video required, line 1" })).toBeChecked());
  });

  it("puts a cell back when the server refuses it", async () => {
    store.send.mockRejectedValueOnce(new Error("not-allowed"));
    const user = userEvent.setup();
    await ready();
    const reps = screen.getByRole("textbox", { name: "Squat set 1 reps" });
    await user.clear(reps);
    await user.type(reps, "3");
    await user.tab();
    expect(await screen.findByRole("alert")).toHaveTextContent("not-allowed");
    expect(screen.getByRole("textbox", { name: "Squat set 1 reps" })).toHaveValue("5");
  });

  it("moves down a column with the arrow keys and Enter, like a spreadsheet", async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("textbox", { name: "Squat set 1 load" }));
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("textbox", { name: "Squat set 2 load" })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("textbox", { name: "Squat set 1 load" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("textbox", { name: "Squat set 2 load" })).toHaveFocus();
  });

  it("adds a line by typing the exercise, never by hunting a list", async () => {
    const user = userEvent.setup();
    const day = await ready();
    await user.type(within(day).getByRole("combobox", { name: "Add exercise to Squat day" }), "bench");
    await user.click(await screen.findByRole("option", { name: "Bench Press" }));
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "addPrescription", dayId: "d1", exerciseId: "bench", setCount: 1 }),
    );
  });

  it("pre-ticks video required on a new line for an exercise whose default is on", async () => {
    const user = userEvent.setup();
    const day = await ready();
    await user.type(within(day).getByRole("combobox", { name: "Add exercise to Squat day" }), "deadl");
    await user.click(await screen.findByRole("option", { name: "Deadlift" }));
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({
        op: "addPrescription",
        dayId: "d1",
        exerciseId: "deadlift",
        setCount: 1,
        videoRequired: true,
      }),
    );
  });

  it("leaves video required out of a new line when the exercise has no default", async () => {
    const user = userEvent.setup();
    const day = await ready();
    await user.type(within(day).getByRole("combobox", { name: "Add exercise to Squat day" }), "bench");
    await user.click(await screen.findByRole("option", { name: "Bench Press" }));
    await waitFor(() => expect(store.send).toHaveBeenCalled());
    expect(store.send.mock.calls[0][0]).not.toHaveProperty("videoRequired", true);
  });

  it("does not touch an existing line's flag when its exercise is swapped for one with a default", async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Squat" }));
    await user.type(screen.getByRole("combobox", { name: "Exercise for line 1" }), "deadl");
    await user.click(await screen.findByRole("option", { name: "Deadlift" }));
    // The whole exercise swaps: each of its lines, and only the exercise.
    await waitFor(() => {
      expect(store.send).toHaveBeenCalledWith({ op: "updatePrescription", prescriptionId: "l1", exerciseId: "deadlift" });
      expect(store.send).toHaveBeenCalledWith({ op: "updatePrescription", prescriptionId: "l2", exerciseId: "deadlift" });
    });
  });

  it("creates a variation the library lacks in the athlete's library, then uses it", async () => {
    store.send.mockImplementation(async (op) => ({ rowId: op.op === "createExercise" ? "ex-tempo" : "l3" }));
    const user = userEvent.setup();
    const day = await ready();
    await user.type(within(day).getByRole("combobox", { name: "Add exercise to Squat day" }), "Tempo Squat{Enter}");
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "addPrescription", dayId: "d1", exerciseId: "ex-tempo", setCount: 1 }),
    );
    expect(store.send).toHaveBeenCalledWith({ op: "createExercise", programId: "p1", name: "Tempo Squat" });
  });

  it("dates a new day after the week's last one", async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "+ Day" }));
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "addDay", weekId: "w1", scheduledOn: "2026-10-06" }),
    );
  });

  it("publishes every draft week from the program's ⋯, and asks before removing a day from the day's ⋯", async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Program actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Publish all draft weeks" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "publishProgram", programId: "p1" }));

    await user.click(screen.getByRole("button", { name: "Squat day actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove Squat day" }));
    expect(store.send).not.toHaveBeenCalledWith({ op: "removeDay", dayId: "d1" });
    await user.click(screen.getByRole("button", { name: "Confirm remove squat day" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "removeDay", dayId: "d1" }));
  });

  it("releases one week at a time and pulls a published week back to draft", async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Publish week 1" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "publishWeek", weekId: "w1" }));
    expect(store.send).not.toHaveBeenCalledWith({ op: "publishProgram", programId: "p1" });

    const published = tree();
    published.status = "published";
    published.blocks[0].weeks[0].status = "published";
    store.tree = published;
    await user.click(screen.getByRole("button", { name: /^Week 2/ }));
    await user.click(screen.getByRole("button", { name: "Publish week 2" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "publishWeek", weekId: "w2" }));

    await user.click(screen.getByRole("button", { name: "Week 1, live" }));
    await user.click(screen.getByRole("button", { name: "Unpublish week 1" }));
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "updateWeek", weekId: "w1", status: "draft" }),
    );
  });

  it("is read-only for anyone but the coach who wrote it", async () => {
    viewer.id = "louis";
    await ready();
    expect(screen.queryByRole("button", { name: "Program actions" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /actions$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(Publish|Unpublish) week/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "+ Block" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^\+ Week/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Wed" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Squat set 1 load" })).toBeDisabled();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Remove line/ })).not.toBeInTheDocument();
  });

  it("removes exactly the exercise whose × was pressed, every line of it", async () => {
    store.tree = twoDays();
    const user = userEvent.setup();
    const day = await ready();
    await user.click(within(day).getByRole("button", { name: "Remove line 1" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "removePrescription", prescriptionId: "l2" }));
    expect(store.send).toHaveBeenCalledWith({ op: "removePrescription", prescriptionId: "l1" });
    expect(store.send).toHaveBeenCalledTimes(2);
    expect(store.send).not.toHaveBeenCalledWith(expect.objectContaining({ prescriptionId: "l3" }));
  });

  it("says so when the program cannot be read, rather than showing an empty grid", async () => {
    store.tree = null;
    render(<ProgramEditor programId="nope" />);
    expect(await screen.findByText("No such program")).toBeInTheDocument();
  });
});

/** Lines 1 and 2 of the squat day, with these fields set on them. */
const withOptions = (first: Record<string, unknown>, second: Record<string, unknown> = {}) => {
  const t = tree();
  const lines = t.blocks[0].weeks[0].days[0].prescriptions;
  Object.assign(lines[0], first);
  Object.assign(lines[1], second);
  store.tree = t;
};

const chooseOption = async (user: ReturnType<typeof userEvent.setup>, line: number, item: string) => {
  await user.click(screen.getByRole("button", { name: `Options for line ${line}` }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
};

describe("pause and backoff are options on a line (F34)", () => {
  it("draws neither on a line that has neither, and keeps them out of the headers", async () => {
    await ready();
    expect(screen.queryByRole("textbox", { name: /^Pause,/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /^Backoff,/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Pause" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Backoff" })).not.toBeInTheDocument();
  });

  it("offers both from the line's menu, to add", async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Options for line 1" }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Add pause", "Add backoff"]);
  });

  it("adds a pause: the field appears on that line only, with the keyboard in it, and saves like the cell did", async () => {
    const user = userEvent.setup();
    await ready();
    await chooseOption(user, 1, "Add pause");
    const pause = screen.getByRole("textbox", { name: "Pause, line 1" });
    expect(pause).toHaveFocus();
    expect(pause).toHaveValue("");
    expect(screen.queryByRole("textbox", { name: "Pause, line 2" })).not.toBeInTheDocument();
    // Nothing is written by adding it.
    expect(store.send).not.toHaveBeenCalled();
    await user.keyboard("2 sec");
    await user.tab();
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "updatePrescription", prescriptionId: "l1", pauseSeconds: 2 }),
    );
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Pause, line 1" })).toHaveValue("2s"));
    // Now it is there, the menu offers to take it away instead.
    await user.click(screen.getByRole("button", { name: "Options for line 1" }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Remove pause", "Add backoff"]);
  });

  it("refuses a tempo string in the pause field, sending nothing", async () => {
    const user = userEvent.setup();
    await ready();
    await chooseOption(user, 1, "Add pause");
    await user.keyboard("3-0-0");
    await user.tab();
    expect(await screen.findByRole("alert")).toHaveTextContent("Pause is whole seconds");
    expect(store.send).not.toHaveBeenCalled();
  });

  it("shows a pause the line already holds, without being asked -- 0s included", async () => {
    withOptions({ pauseSeconds: 3 }, { pauseSeconds: 0 });
    await ready();
    expect(screen.getByRole("textbox", { name: "Pause, line 1" })).toHaveValue("3s");
    expect(screen.getByRole("textbox", { name: "Pause, line 2" })).toHaveValue("0s");
  });

  it("removes a pause: clears it to null and takes the field away", async () => {
    withOptions({ pauseSeconds: 3 });
    const user = userEvent.setup();
    await ready();
    await chooseOption(user, 1, "Remove pause");
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "updatePrescription", prescriptionId: "l1", pauseSeconds: null }),
    );
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Pause, line 1" })).not.toBeInTheDocument());
  });

  it("never hides a pause the save of its removal did not clear", async () => {
    withOptions({ pauseSeconds: 3 });
    store.send.mockRejectedValueOnce(new Error("not-allowed"));
    const user = userEvent.setup();
    await ready();
    await chooseOption(user, 1, "Remove pause");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Pause, line 1" })).toHaveValue("3s");
  });

  it("removes a pause that was added and never filled in without writing anything", async () => {
    const user = userEvent.setup();
    await ready();
    await chooseOption(user, 1, "Add pause");
    await chooseOption(user, 1, "Remove pause");
    expect(screen.queryByRole("textbox", { name: "Pause, line 1" })).not.toBeInTheDocument();
    expect(store.send).not.toHaveBeenCalled();
  });

  it("puts a pause away when its text is emptied: no pause is null", async () => {
    withOptions({ pauseSeconds: 3 });
    const user = userEvent.setup();
    await ready();
    await user.clear(screen.getByRole("textbox", { name: "Pause, line 1" }));
    await user.tab();
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "updatePrescription", prescriptionId: "l1", pauseSeconds: null }),
    );
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Pause, line 1" })).not.toBeInTheDocument());
  });

  it("adds a backoff the same way, saved in its canonical spelling with what it does", async () => {
    const user = userEvent.setup();
    await ready();
    expect(screen.queryByRole("textbox", { name: "Backoff, line 1" })).not.toBeInTheDocument();
    await chooseOption(user, 1, "Add backoff");
    expect(screen.getByRole("textbox", { name: "Backoff, line 1" })).toHaveFocus();
    await user.keyboard("-10%x3");
    await user.tab();
    // The rule runs after the exercise's own sets, so it is written to the last line of them.
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "updatePrescription", prescriptionId: "l2", backoff: "3 x 90%" }),
    );
    expect(await screen.findByText("3 sets at 90% of today's top set")).toBeInTheDocument();
  });

  it("refuses a backoff it cannot execute, sending nothing", async () => {
    const user = userEvent.setup();
    await ready();
    await chooseOption(user, 1, "Add backoff");
    await user.keyboard("drop a bit");
    await user.tab();
    expect(await screen.findByRole("alert")).toHaveTextContent("Backoff is like");
    expect(store.send).not.toHaveBeenCalled();
  });

  it("shows a backoff the line already holds, and what it does", async () => {
    withOptions({}, { backoff: "3 x 90%" });
    await ready();
    // The rule sits on the exercise's last line, so the one header shows it.
    expect(screen.queryByRole("textbox", { name: "Backoff, line 2" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Backoff, line 1" })).toHaveValue("3 x 90%");
    expect(screen.getByText("3 sets at 90% of today's top set")).toBeInTheDocument();
  });

  it("removes a backoff: clears it to null and takes the field away, leaving the pause", async () => {
    withOptions({ pauseSeconds: 2, backoff: "3 x 90%" });
    const user = userEvent.setup();
    await ready();
    await chooseOption(user, 1, "Remove backoff");
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "updatePrescription", prescriptionId: "l1", backoff: null }),
    );
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Backoff, line 1" })).not.toBeInTheDocument());
    expect(screen.getByRole("textbox", { name: "Pause, line 1" })).toHaveValue("2s");
  });

  it("is not offered on a read-only program, though a value it holds still shows", async () => {
    viewer.id = "someone-else";
    withOptions({ pauseSeconds: 2 });
    await ready();
    expect(screen.queryByRole("button", { name: /^Options for line/ })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Pause, line 1" })).toBeDisabled();
  });

  it("walks an option down the lines that show it, and out to the grid from its edge", async () => {
    withOptions({ pauseSeconds: 2 }, { pauseSeconds: 4 });
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("textbox", { name: "Pause, line 1" }));
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("textbox", { name: "Pause, line 2" })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("textbox", { name: "Pause, line 1" })).toHaveFocus();
    // Enter saves and goes down, like any cell.
    await user.keyboard("{Enter}");
    expect(screen.getByRole("textbox", { name: "Pause, line 2" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("checkbox", { name: "Video required, line 2" })).toHaveFocus();
  });

  it("skips a line without the option when walking down, and stays put at the last", async () => {
    withOptions({ pauseSeconds: 2 }, {});
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("textbox", { name: "Pause, line 1" }));
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("textbox", { name: "Pause, line 1" })).toHaveFocus();
  });

  it("keeps an option with its line when the line moves", async () => {
    withOptions({ pauseSeconds: 2 });
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("textbox", { name: "Pause, line 1" }));
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({
        op: "reorder",
        level: "prescriptions",
        parentId: "d1",
        orderedIds: ["l2", "l1"],
      }),
    );
  });
});

describe("the day's note and the program's name (F33, F34)", () => {
  it("gives the day's note room for several lines, and keeps what is typed across them", async () => {
    const user = userEvent.setup();
    await ready();
    const note = screen.getByRole("textbox", { name: "Squat day note" });
    expect(note.tagName).toBe("TEXTAREA");
    expect(Number(note.getAttribute("rows"))).toBeGreaterThanOrEqual(3);
    await user.click(note);
    await user.keyboard("Belt on{Enter}Brace first");
    // Enter is a new line, not a save.
    expect(store.send).not.toHaveBeenCalled();
    expect(note).toHaveValue("Belt on\nBrace first");
    await user.tab();
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "updateDay", dayId: "d1", notes: "Belt on\nBrace first" }),
    );
  });

  it("saves the note from the keyboard with Ctrl+Enter, and puts it back on Escape", async () => {
    const user = userEvent.setup();
    await ready();
    const note = screen.getByRole("textbox", { name: "Squat day note" });
    await user.click(note);
    await user.keyboard("Drop the speed work");
    await user.keyboard("{Escape}");
    expect(screen.getByRole("textbox", { name: "Squat day note" })).toHaveValue("");
    expect(store.send).not.toHaveBeenCalled();
    await user.click(screen.getByRole("textbox", { name: "Squat day note" }));
    await user.keyboard("Drop the speed work{Control>}{Enter}{/Control}");
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "updateDay", dayId: "d1", notes: "Drop the speed work" }),
    );
  });

  it("clears the note by saving it empty", async () => {
    const t = tree();
    t.blocks[0].weeks[0].days[0].notes = "belt";
    store.tree = t;
    const user = userEvent.setup();
    await ready();
    await user.clear(screen.getByRole("textbox", { name: "Squat day note" }));
    await user.tab();
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "updateDay", dayId: "d1", notes: "" }));
  });

  it("holds a long program name whole, in a field that wraps instead of clipping", async () => {
    const long = "Rubble Needs to Be Carried Through a Twelve Week Peak Before the December Meet";
    const t = tree();
    t.name = long;
    store.tree = t;
    await ready();
    const name = screen.getByRole("textbox", { name: "Program name" });
    expect(name.tagName).toBe("TEXTAREA");
    expect(name).toHaveValue(long);
    // The header gives the title the room the tabs leave, rather than a fixed width.
    expect(name.className).toContain("w-full");
    expect(name.parentElement?.className).toContain("flex-1");
  });

  it("renames the program on Enter, which saves rather than starting a second line", async () => {
    const user = userEvent.setup();
    await ready();
    const name = screen.getByRole("textbox", { name: "Program name" });
    await user.clear(name);
    await user.type(name, "Peak block{Enter}");
    expect(name).not.toHaveValue(expect.stringContaining("\n"));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "updateProgram", programId: "p1", name: "Peak block" }));
  });
});

describe("a percentage of another lift (docs/reference-lift.md)", () => {
  it("takes `of <lift>` in the load cell as the reference, names it, and warns that its max is missing", async () => {
    const user = userEvent.setup();
    const day = await ready();
    // Squat has a training max, so the own-exercise 75% resolves: no warning.
    expect(within(day).queryByText(/No Squat training max/)).not.toBeInTheDocument();
    const load = screen.getByRole("textbox", { name: "Squat set 1 load" });
    await user.clear(load);
    await user.type(load, "75% of bench");
    await user.tab();
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({
        op: "updatePrescription",
        prescriptionId: "l1",
        // The row held RPE 8, which the new load keeps.
        load: "75% @8",
        referenceExerciseId: "bench",
      }),
    );
    expect(within(day).getByText("Capped · 75% of Bench Press (training max), stop at RPE 8")).toBeInTheDocument();
    // The load cell shows the load, the RPE cell the RPE.
    expect(screen.getByRole("textbox", { name: "Squat set 1 load" })).toHaveValue("75%");
    expect(screen.getByRole("textbox", { name: "Squat set 1 RPE" })).toHaveValue("8");
    expect(await within(day).findByText('No Bench Press training max for Joey · they see "75% of Bench Press, stop at RPE 8"')).toBeInTheDocument();
  });

  it("gives a new line on the same exercise the reference used last in the program", async () => {
    const user = userEvent.setup();
    const t = tree();
    t.blocks[0].weeks[0].days[0].prescriptions[1].referenceExerciseId = "bench";
    store.tree = t;
    const day = await ready();
    await user.type(within(day).getByRole("combobox", { name: "Add exercise to Squat day" }), "squat");
    await user.click(await screen.findByRole("option", { name: "Squat" }));
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({
        op: "addPrescription",
        dayId: "d1",
        exerciseId: "squat",
        setCount: 1,
        referenceExerciseId: "bench",
      }),
    );
  });

  it("warns on an own-exercise percentage with no max, as the resolver's comment always claimed", async () => {
    athleteMaxes.entries = [];
    const day = await ready();
    // One warning under each of the three 75% sets.
    await waitFor(() =>
      expect(within(day).getAllByText('No Squat training max for Joey · they see "75%"')).toHaveLength(3),
    );
  });

  it("says nothing about maxes it could not read: unknown is not missing", async () => {
    athleteMaxes.fail = true;
    const day = await ready();
    await within(day).findAllByText("Percent · 75% of training max");
    expect(within(day).queryByText(/training max for/)).not.toBeInTheDocument();
  });
});

/** Block 1 as in `tree()`, plus Block 2 with one empty week, w3. */
const twoBlocks = (): ProgramTree => {
  const t = tree();
  t.blocks.push({
    id: "b2",
    programId: "p1",
    position: 1,
    name: "Peak",
    notes: null,
    weeks: [{ id: "w3", programId: "p1", blockId: "b2", position: 0, label: null, status: "draft", notes: null, days: [] }],
  });
  return t;
};

const outline = () => screen.getByRole("navigation", { name: "Program outline" });

describe("the outline", () => {
  it("shows each block with its dates from the start date, and each week with its dates", async () => {
    store.tree = twoBlocks();
    await ready();
    const b1 = within(outline()).getByRole("region", { name: "Block 1" });
    const b2 = within(outline()).getByRole("region", { name: "Peak" });
    expect(within(b1).getByText("5–18 Oct")).toBeInTheDocument();
    // The block's range, and its one week's.
    expect(within(b2).getAllByText("19–25 Oct")).toHaveLength(2);
    expect(within(b1).getByRole("button", { name: "Week 2, draft" })).toHaveTextContent("12–18 Oct");
    expect(within(b2).getByRole("button", { name: "Week 3, draft" })).toBeInTheDocument();
  });

  it("shows the selected week in the main pane, titled with its block and dates", async () => {
    store.tree = twoBlocks();
    const user = userEvent.setup();
    await ready();
    expect(screen.getByRole("heading", { name: "Block 1 · Week 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Week 1, draft" })).toHaveAttribute("aria-current", "true");

    await user.click(screen.getByRole("button", { name: "Week 3, draft" }));
    expect(screen.getByRole("heading", { name: "Peak · Week 3" })).toBeInTheDocument();
    expect(screen.getByText("19–25 Oct · Draft")).toBeInTheDocument();
    expect(screen.getByText("No days in this week yet.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Squat day" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Week 3, draft" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("button", { name: "Week 1, draft" })).not.toHaveAttribute("aria-current");
  });

  it("walks every week in the program with the arrow keys, one tab stop for the lot", async () => {
    store.tree = twoBlocks();
    const user = userEvent.setup();
    await ready();
    const first = screen.getByRole("button", { name: "Week 1, draft" });
    expect(first).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("button", { name: "Week 2, draft" })).toHaveAttribute("tabindex", "-1");
    first.focus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(screen.getByRole("button", { name: "Week 3, draft" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("button", { name: "Week 3, draft" })).toHaveFocus();
    await user.keyboard("{ArrowUp}{Enter}");
    expect(screen.getByRole("heading", { name: "Block 1 · Week 2" })).toBeInTheDocument();
  });

  it("marks a week live only once its program is, and logged once a session was started from it", async () => {
    const t = twoBlocks();
    t.status = "published";
    t.blocks[0].weeks[0].status = "published";
    t.blocks[0].weeks[1].status = "published";
    t.blocks[0].weeks[1].days = [{ ...t.blocks[0].weeks[0].days[0], id: "d2", weekId: "w2", label: "Bench day", prescriptions: [] }];
    t.blocks[0].weeks[0].days[0].scheduledOn = "2026-10-05";
    store.tree = t;
    store.logged = new Set(["d1"]);
    const day = await ready();
    expect(await screen.findByRole("button", { name: "Week 1, logged" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Week 2, live" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Week 3, draft" })).toBeInTheDocument();
    expect(within(day).getByText("Logged")).toBeInTheDocument();
  });

  it("never marks a week logged when the sessions could not be read", async () => {
    const t = tree();
    t.status = "published";
    t.blocks[0].weeks[0].status = "published";
    store.tree = t;
    store.logged = "fail";
    await ready();
    expect(screen.getByRole("button", { name: "Week 1, live" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /logged$/ })).not.toBeInTheDocument();
  });

  it("names a block from its ⋯ with a phase, renames it inline, and removes it only once confirmed", async () => {
    store.tree = twoBlocks();
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Block 1 actions" }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "Call it Accumulation",
      "Call it Intensity",
      "Call it Peak",
      "Call it Taper",
      "Call it Deload",
      "Remove Block 1",
    ]);
    await user.click(screen.getByRole("menuitem", { name: "Call it Intensity" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "updateBlock", blockId: "b1", name: "Intensity" }));

    // The phase it already is is not offered again.
    await user.click(screen.getByRole("button", { name: "Peak actions" }));
    expect(screen.queryByRole("menuitem", { name: "Call it Peak" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");

    const name = screen.getByRole("textbox", { name: "Peak name" });
    await user.clear(name);
    await user.type(name, "Comp peak{Enter}");
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "updateBlock", blockId: "b2", name: "Comp peak" }));

    await user.click(screen.getByRole("button", { name: "Peak actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove Peak" }));
    expect(store.send).not.toHaveBeenCalledWith({ op: "removeBlock", blockId: "b2" });
    await user.click(screen.getByRole("button", { name: "Confirm remove peak" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "removeBlock", blockId: "b2" }));
  });
});

describe("+ Week and + Block", () => {
  it("+ Week repeats the block's LAST week, not the one on screen, and opens the copy", async () => {
    store.send.mockResolvedValue({ rowId: "w9" });
    const user = userEvent.setup();
    await ready();
    expect(screen.getByRole("heading", { name: "Block 1 · Week 1" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "+ Week in Block 1" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "duplicateWeek", weekId: "w2" }));
    expect(store.send).toHaveBeenCalledTimes(1);
  });

  it("+ Week in an empty block adds a blank week", async () => {
    const t = twoBlocks();
    t.blocks[1].weeks = [];
    store.tree = t;
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "+ Week in Peak" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "addWeek", blockId: "b2" }));
    expect(store.send).not.toHaveBeenCalledWith(expect.objectContaining({ op: "duplicateWeek" }));
  });

  it("+ Block starts with a copy of the last week before it, a week later, line for line", async () => {
    const t = tree();
    // The last week of the last block is the source: w2, given a day here.
    t.blocks[0].weeks[1].days = [
      {
        ...t.blocks[0].weeks[0].days[0],
        id: "d2",
        weekId: "w2",
        label: "Heavy",
        scheduledOn: "2026-10-14",
        notes: "belt",
        prescriptions: [
          { ...t.blocks[0].weeks[0].days[0].prescriptions[1], id: "l5", dayId: "d2", weekId: "w2", backoff: "3 x 90%" },
        ],
      },
    ];
    store.tree = t;
    const ids: Record<string, string> = { addBlock: "b9", addWeek: "w9", addDay: "d9", addPrescription: "l9" };
    store.send.mockImplementation(async (op) => ({ rowId: ids[op.op as string] ?? "x" }));
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "+ Block" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledTimes(4));
    expect(store.send.mock.calls.map((c) => c[0])).toEqual([
      { op: "addBlock", programId: "p1", name: "Block 2" },
      { op: "addWeek", blockId: "b9" },
      { op: "addDay", weekId: "w9", label: "Heavy", scheduledOn: "2026-10-21", notes: "belt" },
      {
        op: "addPrescription",
        dayId: "d9",
        exerciseId: "squat",
        setCount: 3,
        reps: 5,
        repMax: null,
        load: "75%",
        restSeconds: null,
        notes: null,
        backoff: "3 x 90%",
        videoRequired: false,
        referenceExerciseId: null,
      },
    ]);
  });

  it("+ Block with nothing before it to copy adds a block with one blank week", async () => {
    const t = tree();
    t.blocks[0].weeks = [];
    store.tree = t;
    store.send.mockImplementation(async (op) => ({ rowId: op.op === "addBlock" ? "b9" : "w9" }));
    const user = userEvent.setup();
    render(<ProgramEditor programId="p1" />);
    await user.click(await screen.findByRole("button", { name: "+ Block" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledTimes(2));
    expect(store.send.mock.calls.map((c) => c[0])).toEqual([
      { op: "addBlock", programId: "p1", name: "Block 2" },
      { op: "addWeek", blockId: "b9" },
    ]);
  });

  it("says so when the copy stops halfway, rather than failing quietly", async () => {
    const t = tree();
    t.blocks[0].weeks[1].days = [{ ...t.blocks[0].weeks[0].days[0], id: "d2", weekId: "w2", label: "Heavy" }];
    store.tree = t;
    store.send.mockImplementation(async (op) => {
      if (op.op === "addDay") throw new Error("not-allowed");
      return { rowId: op.op === "addBlock" ? "b9" : "w9" };
    });
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "+ Block" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("not-allowed");
  });
});

describe("one publish at a time", () => {
  it("offers exactly one publish button, the week's, primary; the program-wide one is in the ⋯", async () => {
    await ready();
    expect(screen.getAllByRole("button", { name: /publish/i }).map((b) => b.textContent)).toEqual(["Publish week 1"]);
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
  });

  it("swaps to a secondary Unpublish once the week is live, with no Publish beside it", async () => {
    const t = tree();
    t.status = "published";
    t.blocks[0].weeks[0].status = "published";
    store.tree = t;
    await ready();
    expect(screen.getAllByRole("button", { name: /publish/i }).map((b) => b.textContent)).toEqual(["Unpublish week 1"]);
  });

  it("treats a published week under a draft program as not live yet: Publish takes both live", async () => {
    const t = tree();
    t.blocks[0].weeks[0].status = "published";
    store.tree = t;
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Publish week 1" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "publishWeek", weekId: "w1" }));
  });

  it("drops Publish all from the ⋯ when nothing is left in draft", async () => {
    const t = tree();
    t.status = "published";
    t.blocks[0].weeks.forEach((w) => (w.status = "published"));
    store.tree = t;
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Program actions" }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Copy to…"]);
  });

  it("opens Copy to… from the program's ⋯ and closes it again", async () => {
    const user = userEvent.setup();
    await ready();
    expect(screen.queryByRole("form", { name: "Copy program" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Program actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Copy to…" }));
    const form = screen.getByRole("form", { name: "Copy program" });
    await user.click(within(form).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("form", { name: "Copy program" })).not.toBeInTheDocument();
  });

  it("removes a week from its ⋯ only once confirmed", async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Week 1 actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove week 1" }));
    expect(store.send).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Confirm remove week 1" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "removeWeek", weekId: "w1" }));
  });
});

describe("dates from the start date", () => {
  it("shows the day's weekday as the pressed chip and its date, with no date picker", async () => {
    const day = await ready();
    const chips = within(day).getByRole("group", { name: "Squat day weekday" });
    expect(within(chips).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Mon",
      "Tue",
      "Wed",
      "Thu",
      "Fri",
      "Sat",
      "Sun",
    ]);
    expect(within(chips).getByRole("button", { name: "Mon" })).toHaveAttribute("aria-pressed", "true");
    expect(within(chips).getByRole("button", { name: "Wed" })).toHaveAttribute("aria-pressed", "false");
    expect(within(day).getByText("Mon 5 Oct")).toBeInTheDocument();
    expect(within(day).queryByLabelText(/date$/)).not.toBeInTheDocument();
  });

  it("stores start + week + weekday when a chip is picked", async () => {
    const t = tree();
    t.blocks[0].weeks[1].days = [{ ...t.blocks[0].weeks[0].days[0], id: "d2", weekId: "w2", label: "Bench day", scheduledOn: "2026-10-12", prescriptions: [] }];
    store.tree = t;
    const user = userEvent.setup();
    const day = await ready();
    await user.click(within(day).getByRole("button", { name: "Wed" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "updateDay", dayId: "d1", scheduledOn: "2026-10-07" }));

    await user.click(screen.getByRole("button", { name: /^Week 2/ }));
    const bench = screen.getByRole("region", { name: "Bench day" });
    await user.click(within(bench).getByRole("button", { name: "Sat" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "updateDay", dayId: "d2", scheduledOn: "2026-10-17" }));
  });

  it("sends nothing when the chip already pressed is pressed again", async () => {
    const user = userEvent.setup();
    const day = await ready();
    await user.click(within(day).getByRole("button", { name: "Mon" }));
    expect(store.send).not.toHaveBeenCalled();
  });

  it("shows a day dated outside its week where it is, presses no chip, and moves it only when asked", async () => {
    const t = tree();
    t.blocks[0].weeks[0].days[0].scheduledOn = "2026-10-20";
    store.tree = t;
    const user = userEvent.setup();
    const day = await ready();
    expect(within(day).getByText("Tue 20 Oct · outside this week")).toBeInTheDocument();
    expect(within(day).queryByRole("button", { pressed: true })).not.toBeInTheDocument();
    expect(store.send).not.toHaveBeenCalled();
    await user.click(within(day).getByRole("button", { name: "Tue" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "updateDay", dayId: "d1", scheduledOn: "2026-10-06" }));
  });

  it("with no start date and nothing dated, asks for one and holds the chips", async () => {
    const t = tree();
    t.startOn = null;
    t.blocks[0].weeks[0].days[0].scheduledOn = null;
    store.tree = t;
    const day = await ready();
    expect(screen.getByText(/No start date yet/)).toBeInTheDocument();
    expect(within(day).getByRole("button", { name: "Mon" })).toBeDisabled();
    expect(within(day).getByText("Set a start date to date it")).toBeInTheDocument();
  });

  it("with no start date, counts from the days already dated, so the chips still work", async () => {
    const t = tree();
    t.startOn = null;
    store.tree = t;
    const user = userEvent.setup();
    const day = await ready();
    expect(screen.getByText(/count from the days already dated/)).toBeInTheDocument();
    await user.click(within(day).getByRole("button", { name: "Thu" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "updateDay", dayId: "d1", scheduledOn: "2026-10-08" }));
  });

  it("moving the start date moves the days with it, keeping their weekdays", async () => {
    const user = userEvent.setup();
    await ready();
    const start = screen.getByLabelText("Start date");
    await user.clear(start);
    await user.type(start, "2026-10-14");
    await user.tab();
    await waitFor(() => expect(store.send).toHaveBeenCalledTimes(2));
    expect(store.send.mock.calls.map((c) => c[0])).toEqual([
      { op: "updateProgram", programId: "p1", startOn: "2026-10-14" },
      { op: "updateDay", dayId: "d1", scheduledOn: "2026-10-12" },
    ]);
  });

  it("never moves a day an athlete has logged from when the start date moves", async () => {
    store.logged = new Set(["d1"]);
    const user = userEvent.setup();
    await ready();
    await screen.findByRole("button", { name: "Week 1, logged" });
    const start = screen.getByLabelText("Start date");
    await user.clear(start);
    await user.type(start, "2026-10-14");
    await user.tab();
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "updateProgram", programId: "p1", startOn: "2026-10-14" }));
    expect(store.send).toHaveBeenCalledTimes(1);
  });

  it("moves no day when it could not tell which were logged, and says so", async () => {
    store.logged = "fail";
    const user = userEvent.setup();
    await ready();
    const start = screen.getByLabelText("Start date");
    await user.clear(start);
    await user.type(start, "2026-10-14");
    await user.tab();
    expect(await screen.findByRole("alert")).toHaveTextContent("The days kept their dates");
    expect(store.send).toHaveBeenCalledTimes(1);
  });
});

/* -------------------------------------------------------------------------
 * docs/program-layout.md: kilos, shorthand, the keyboard, progression, context
 * ---------------------------------------------------------------------- */

describe("the kilos under every percentage", () => {
  it("shows what the percentage resolves to and the max behind it", async () => {
    const day = await ready();
    expect(await within(day).findAllByText("→ 150 kg · Squat training max 200, set 1 Sep")).toHaveLength(3);
  });

  it("adds a missing max from beside the cell, then prices the line off it", async () => {
    athleteMaxes.entries = [];
    athleteMaxes.set.mockImplementation(async (input) => {
      athleteMaxes.entries = [{ ...squatMax, valueKg: input.valueKg as number }];
      return "m-new";
    });
    const user = userEvent.setup();
    const day = await ready();
    expect(await within(day).findAllByText('No Squat training max for Joey · they see "75%"')).toHaveLength(3);
    await user.click(within(day).getAllByRole("button", { name: "Add one" })[0]);
    await user.type(within(day).getByRole("textbox", { name: "Squat training max, kg" }), "180{Enter}");
    expect(athleteMaxes.set).toHaveBeenCalledWith({ athleteId: "joey", exerciseId: "squat", kind: "training", valueKg: 180 });
    expect(await within(day).findAllByText("→ 135 kg · Squat training max 180, set 1 Sep")).toHaveLength(3);
    expect(store.send).not.toHaveBeenCalled();
  });

  it("says the maxes could not be read rather than showing nothing", async () => {
    athleteMaxes.fail = true;
    const day = await ready();
    expect((await within(day).findAllByText("Could not read Joey's maxes · kilos unknown")).length).toBeGreaterThan(0);
  });
});

/** Week 1 with a second day under the squat day. */
const twoDays = (): ProgramTree => {
  const t = tree();
  t.blocks[0].weeks[0].days.push({
    id: "d2",
    programId: "p1",
    blockId: "b1",
    weekId: "w1",
    position: 1,
    label: "Bench day",
    scheduledOn: "2026-10-07",
    notes: null,
    prescriptions: [{ ...line("l3", "bench", 0, { setCount: 4, reps: 6, load: "70%", loadKind: "percent" }), dayId: "d2" }],
  });
  return t;
};

describe("keyboard-first entry", () => {
  it("keeps the keyboard in the cell Enter moved to, even when the save changes that cell", async () => {
    store.tree = twoDays();
    const user = userEvent.setup();
    await ready();
    const bench = await screen.findByRole("region", { name: "Bench day" });
    const reps = within(bench).getByRole("textbox", { name: "Bench Press set 1 reps" });
    await user.clear(reps);
    await user.type(reps, "4");
    await user.keyboard("{Enter}");
    expect(within(bench).getByRole("textbox", { name: "Bench Press set 2 reps" })).toHaveFocus();
    // Set 1 now differs from the three after it: one line of one set, and a line of three.
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "updatePrescription", prescriptionId: "l3", setCount: 1, reps: 4, repMax: null }),
    );
    expect(store.send).toHaveBeenCalledWith(expect.objectContaining({ op: "addPrescription", setCount: 3, reps: 6 }));
    await waitFor(() => expect(within(bench).getByRole("textbox", { name: "Bench Press set 1 reps" })).toHaveValue("4"));
    expect(within(bench).getByRole("textbox", { name: "Bench Press set 2 reps" })).toHaveFocus();
  });

  it("goes from a day's last row to its Add exercise field on Enter, to type the next line", async () => {
    const user = userEvent.setup();
    const day = await ready();
    await user.click(screen.getByRole("textbox", { name: "Squat set 4 load" }));
    await user.keyboard("{Enter}");
    expect(within(day).getByRole("combobox", { name: "Add exercise to Squat day" })).toHaveFocus();
  });

  it("carries Up and Down on into the day card above or below, in the same column", async () => {
    store.tree = twoDays();
    const user = userEvent.setup();
    await ready();
    const bench = await screen.findByRole("region", { name: "Bench day" });
    await user.click(screen.getByRole("textbox", { name: "Squat set 4 reps" }));
    await user.keyboard("{ArrowDown}");
    expect(within(bench).getByRole("textbox", { name: "Bench Press set 1 reps" })).toHaveFocus();
    // Up from the first set row reaches the exercise's own row (its name, the nearest cell),
    // and from there on into the day above, in the same column.
    await user.keyboard("{ArrowUp}");
    expect(within(bench).getByRole("button", { name: "Bench Press" })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(within(screen.getByRole("region", { name: "Squat day" })).getByRole("button", { name: "Squat" })).toHaveFocus();
  });

  it("backs out of an exercise swap with Escape, onto the exercise cell, changing nothing", async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Squat" }));
    const field = screen.getByRole("combobox", { name: "Exercise for line 1" });
    await user.type(field, "dead");
    await user.keyboard("{Escape}{Escape}");
    expect(screen.queryByRole("combobox", { name: "Exercise for line 1" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Squat" })).toHaveFocus());
    expect(store.send).not.toHaveBeenCalled();
  });
});

/** Two weeks of the squat day: week 2 has the top set and a 77.5% backoff, and no bench line. */
const twoWeeks = (): ProgramTree => {
  const t = tree();
  const [w1, w2] = t.blocks[0].weeks;
  w1.days[0].prescriptions.push(line("l4", "bench", 2, { setCount: 4, reps: 6, load: "70%", loadKind: "percent" }));
  w2.days = [
    {
      ...w1.days[0],
      id: "d2",
      weekId: "w2",
      label: null,
      scheduledOn: "2026-10-12",
      prescriptions: [
        { ...line("l1b", "squat", 0, { setCount: 1, reps: 5, load: "@8", loadKind: "rpe" }), weekId: "w2", dayId: "d2" },
        { ...line("l2b", "squat", 1, { setCount: 3, reps: 5, load: "77.5%", loadKind: "percent" }), weekId: "w2", dayId: "d2" },
      ],
    },
  ];
  return t;
};

describe("the progression view", () => {
  const progression = async () => {
    store.tree = twoWeeks();
    render(<ProgramEditor programId="p1" view="progression" />);
    return screen.findByRole("table", { name: "Block 1 progression" });
  };

  it("lays the block out as slots by week, each cell the line in shorthand with its kilos", async () => {
    const grid = await progression();
    expect(screen.getByRole("tab", { name: "Progression" })).toHaveAttribute("aria-selected", "true");
    expect(within(grid).getByRole("textbox", { name: "Squat day · Squat (2nd), Week 1" })).toHaveValue("3x5 75%");
    expect(within(grid).getByRole("textbox", { name: "Squat day · Squat (2nd), Week 2" })).toHaveValue("3x5 77.5%");
    expect(within(grid).getByRole("textbox", { name: "Squat day · Squat, Week 2" })).toHaveValue("1x5 @8");
    // 77.5% of 200 is 155: the compact line shows the kilos, the title the rest.
    expect(await within(grid).findByText("→ 155 kg")).toHaveAttribute("title", "→ 155 kg · Squat training max 200, set 1 Sep");
  });

  it("edits a week's load in place with one number, sending only the load", async () => {
    const user = userEvent.setup();
    const grid = await progression();
    const cell = within(grid).getByRole("textbox", { name: "Squat day · Squat (2nd), Week 2" });
    await user.clear(cell);
    await user.type(cell, "80%");
    await user.tab();
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "updatePrescription", prescriptionId: "l2b", load: "80%" }),
    );
    expect(within(grid).getByRole("textbox", { name: "Squat day · Squat (2nd), Week 2" })).toHaveValue("3x5 80%");
  });

  it("adds the missing line to that week's day by typing into its empty cell", async () => {
    const user = userEvent.setup();
    const grid = await progression();
    const cell = within(grid).getByRole("textbox", { name: "Squat day · Bench Press, Week 2" });
    expect(cell).toHaveValue("");
    await user.type(cell, "4x6 72.5%");
    await user.tab();
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({
        op: "addPrescription",
        dayId: "d2",
        exerciseId: "bench",
        setCount: 4,
        reps: 6,
        repMax: null,
        load: "72.5%",
      }),
    );
  });

  it("walks the grid with the arrow keys: along a slot's weeks, and down through the slots", async () => {
    const user = userEvent.setup();
    const grid = await progression();
    await user.click(within(grid).getByRole("textbox", { name: "Squat day · Squat, Week 1" }));
    await user.keyboard("{End}{ArrowRight}");
    expect(within(grid).getByRole("textbox", { name: "Squat day · Squat, Week 2" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(within(grid).getByRole("textbox", { name: "Squat day · Squat (2nd), Week 2" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(within(grid).getByRole("textbox", { name: "Squat day · Bench Press, Week 2" })).toHaveFocus();
  });

  it("opens a week in the week view from its column heading", async () => {
    const user = userEvent.setup();
    await progression();
    await user.click(screen.getByRole("button", { name: "Open Week 2 in the week view" }));
    expect(await screen.findByRole("heading", { level: 2, name: "Block 1 · Week 2" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Week" })).toHaveAttribute("aria-selected", "true");
  });
});

describe("the context drawer", () => {
  it("opens beside the week with their last logged week and the clips this coach has not cleared", async () => {
    context.sets = [
      { exerciseId: "squat", sessionId: "s1", setIndex: 0, loadKg: 180, reps: 3, rpe: 8, isWarmup: false, loggedAt: new Date("2026-10-06T10:00:00") },
      { exerciseId: "squat", sessionId: "s1", setIndex: 1, loadKg: 150, reps: 5, rpe: 7, isWarmup: false, loggedAt: new Date("2026-10-06T10:10:00") },
      { exerciseId: "squat", sessionId: "s1", setIndex: 2, loadKg: 150, reps: 5, rpe: 7, isWarmup: false, loggedAt: new Date("2026-10-06T10:20:00") },
    ];
    context.clips = [
      { id: "c1", athleteId: "joey", exerciseId: "squat", sessionId: "s1", setIndex: 0, loadKg: 180, reps: 3, rpe: 8, e1rmKg: null, loggedAt: "2026-10-06T10:00:00Z", videoFileId: "f1", notes: null },
      { id: "c2", athleteId: "joey", exerciseId: "squat", sessionId: "s1", setIndex: 1, loadKg: 150, reps: 5, rpe: 7, e1rmKg: null, loggedAt: "2026-10-06T10:10:00Z", videoFileId: "f2", notes: null },
    ];
    context.reviewed = new Set(["c1"]);
    const user = userEvent.setup();
    await ready();
    expect(screen.queryByRole("complementary", { name: "Context" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Context" }));
    const drawer = await screen.findByRole("complementary", { name: "Context" });
    expect(await within(drawer).findByText("180 × 3 @8, 150 × 5 @7 ×2")).toBeInTheDocument();
    const videos = within(drawer).getByRole("region", { name: "Videos waiting" });
    expect(within(videos).getByText("Videos waiting · 1")).toBeInTheDocument();
    expect(within(videos).getAllByRole("listitem")).toHaveLength(1);
    expect(window.localStorage.getItem("snb.editor.context")).toBe("open");
    expect(store.send).not.toHaveBeenCalled();
  });

  it("says when their sessions did not load, rather than showing an empty week", async () => {
    context.sessions = null as unknown as Array<{ id: string }>;
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Context" }));
    expect(await screen.findByText("Their sessions did not load. Nothing here is missing; it is unknown.")).toBeInTheDocument();
    context.sessions = [{ id: "s1" }];
  });
});

describe("duplicate with a bump", () => {
  it("previews where the copy lands and what changes, then writes the copy and steps its lines", async () => {
    const copy = tree().blocks[0].weeks[0];
    const copied = {
      ...copy,
      id: "w9",
      position: 2,
      days: copy.days.map((d) => ({ ...d, id: "d9", weekId: "w9", prescriptions: d.prescriptions.map((l) => ({ ...l, id: `${l.id}-9`, weekId: "w9", dayId: "d9" })) })),
    };
    store.send.mockImplementation(async (op) => {
      if (op.op === "duplicateWeek") {
        const t = tree();
        t.blocks[0].weeks.push(copied);
        store.tree = t;
        return { rowId: "w9" };
      }
      return { rowId: "x" };
    });
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Week 1 actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Duplicate with a bump…" }));
    const form = screen.getByRole("region", { name: "Duplicate with a bump" });
    expect(within(form).getByText("Lands as Week 3, 19–25 Oct, at the end of Block 1.")).toBeInTheDocument();
    await user.type(within(form).getByRole("textbox", { name: "+ %" }), "2.5");
    await user.type(within(form).getByRole("textbox", { name: "+ RPE" }), "0.5");
    const changes = within(form).getByRole("list", { name: "Lines that change" });
    expect(within(changes).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Squat: @8 → @8.5", "Squat: 75% → 77.5%"]);
    expect(store.send).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(store.send.mock.calls.map((c) => c[0])).toEqual([
        { op: "duplicateWeek", weekId: "w1" },
        { op: "updatePrescription", prescriptionId: "l1-9", load: "@8.5" },
        { op: "updatePrescription", prescriptionId: "l2-9", load: "77.5%" },
      ]),
    );
    expect(await screen.findByRole("heading", { level: 2, name: "Block 1 · Week 3" })).toBeInTheDocument();
  });

  it("refuses a step it cannot apply, and writes nothing", async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Week 1 actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Duplicate with a bump…" }));
    const form = screen.getByRole("region", { name: "Duplicate with a bump" });
    await user.type(within(form).getByRole("textbox", { name: "+ RPE" }), "0.3{Enter}");
    expect(within(form).getByRole("alert")).toHaveTextContent("RPE moves in half points, like 0.5");
    expect(store.send).not.toHaveBeenCalled();
  });
});

/*
 * Motion that changes what is on screen and when (docs/coach-motion.md). The
 * animations themselves are CSS and are proven in a browser by
 * scripts/e2e-coach-motion.mts; these pin the behaviour around them.
 */
describe("motion", () => {
  const rowOf = (lineId: string) => document.querySelector<HTMLTableRowElement>(`tr[data-line="${lineId}"]`);
  const cellOf = (input: HTMLElement) => input.closest("td")!;
  /**
   * An animation ending. jsdom has no AnimationEvent, so React listens for the
   * prefixed name there; a browser sends the plain one. Both, so the test
   * reaches React's handler and native listeners alike.
   */
  const ended = (el: Element) =>
    act(() => {
      fireEvent.animationEnd(el);
      el.dispatchEvent(new Event("webkitAnimationEnd", { bubbles: true }));
    });

  it("takes a removed exercise off the grid when its fade ends, before the server has answered", async () => {
    let answer: (value: { rowId: string }) => void = () => {};
    store.send.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const user = userEvent.setup();
    const day = await ready();
    await user.click(within(day).getByRole("button", { name: "Remove line 1" }));

    // Fading: still in the document, already out of the accessibility tree.
    const row = rowOf("l1")!;
    expect(row).toBeInTheDocument();
    expect(row).toHaveAttribute("aria-hidden", "true");
    expect(within(day).queryByRole("row", { name: /line 1/ })).not.toBeInTheDocument();

    ended(row);
    expect(rowOf("l1")).toBeNull();
    expect(rowOf("l2")).toBeNull();

    const without = tree();
    without.blocks[0].weeks[0].days[0].prescriptions = [];
    store.tree = without;
    answer({ rowId: "l1" });
    await waitFor(() => expect(within(day).queryByRole("button", { name: "Remove line 1" })).not.toBeInTheDocument());
  });

  it("puts a removed exercise back where it was when the server refuses", async () => {
    store.send.mockRejectedValueOnce(new Error("not-allowed"));
    const user = userEvent.setup();
    const day = await ready();
    await user.click(within(day).getByRole("button", { name: "Remove line 1" }));
    ended(rowOf("l1")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("not-allowed");
    expect(within(day).getByRole("row", { name: "Squat day line 1: Squat" })).not.toHaveAttribute("aria-hidden");
  });

  it("tints a cell saved once the server takes it, and refused when it cannot be saved", async () => {
    const user = userEvent.setup();
    await ready();
    const reps = screen.getByRole("textbox", { name: "Squat set 1 reps" });
    await user.clear(reps);
    await user.type(reps, "3");
    await user.tab();
    await waitFor(() => expect(cellOf(reps)).toHaveAttribute("data-flash", "saved"));

    // A bad value in another cell: the one tinted is the cell it was typed in.
    const rest = screen.getByRole("textbox", { name: "Squat set 1 rest" });
    await user.type(rest, "2 hours");
    await user.tab();
    expect(cellOf(rest)).toHaveAttribute("data-flash", "failed");
  });

  it("tints a cell refused when the server turns the save down", async () => {
    store.send.mockRejectedValueOnce(new Error("not-allowed"));
    const user = userEvent.setup();
    await ready();
    const reps = screen.getByRole("textbox", { name: "Squat set 1 reps" });
    await user.clear(reps);
    await user.type(reps, "3");
    await user.tab();
    await waitFor(() => expect(cellOf(reps)).toHaveAttribute("data-flash", "failed"));
  });

  it("marks only a line added since the editor opened to arrive, not the ones it opened with", async () => {
    const user = userEvent.setup();
    const day = await ready();
    const added = tree();
    added.blocks[0].weeks[0].days[0].prescriptions.push(line("l3", "bench", 2, { setCount: 1 }));
    store.tree = added;
    store.send.mockResolvedValueOnce({ rowId: "l3" });
    await user.type(within(day).getByRole("combobox", { name: "Add exercise to Squat day" }), "bench");
    await user.click(await screen.findByRole("option", { name: "Bench Press" }));
    await waitFor(() => expect(rowOf("l3")).not.toBeNull());
    expect(rowOf("l3")!.className).toContain("animate-fade-in");
    expect(rowOf("l1")!.className).not.toContain("animate-fade-in");
  });

  it("keeps the context drawer on screen while it slides out, then unmounts it", async () => {
    const real = window.getComputedStyle;
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      const style = real(el, pseudo);
      if ((el as Element).tagName !== "ASIDE") return style;
      return new Proxy(style, {
        get: (target, key) =>
          key === "animationName"
            ? "drawer-out"
            : key === "animationDuration"
              ? "0.18s"
              : key === "animationDelay"
                ? "0s"
                : Reflect.get(target, key),
      });
    });
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Context" }));
    const drawer = await screen.findByRole("complementary", { name: "Context" });
    await user.click(within(drawer).getByRole("button", { name: "Close" }));

    expect(drawer).toBeInTheDocument();
    expect(drawer).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("complementary", { name: "Context" })).not.toBeInTheDocument();

    ended(drawer);
    expect(drawer).not.toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it("dims a day while its removal is on its way, and brings it back if refused", async () => {
    let refuse: (error: Error) => void = () => {};
    store.send.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
    const user = userEvent.setup();
    const day = await ready();
    await user.click(screen.getByRole("button", { name: "Squat day actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove Squat day" }));
    await user.click(screen.getByRole("button", { name: "Confirm remove squat day" }));
    expect(day).toHaveAttribute("aria-busy", "true");
    expect(day.className).toContain("animate-dim");
    refuse(new Error("not-allowed"));
    await waitFor(() => expect(day).not.toHaveAttribute("aria-busy"));
  });

  describe("adding a line before the server answers", () => {
    type Deferred = { resolve: (v: { rowId: string }) => void; reject: (e: Error) => void };
    /** Holds every addPrescription until the test answers it; anything else goes through. */
    const holdAdds = () => {
      const held: Deferred[] = [];
      store.send.mockImplementation((op) =>
        op.op === "addPrescription"
          ? new Promise((resolve, reject) => held.push({ resolve, reject }))
          : Promise.resolve({ rowId: "ok" }),
      );
      return held;
    };
    const withLine = (id: string, exerciseId: string, over: Record<string, unknown> = {}) => {
      const next = tree();
      const lines = next.blocks[0].weeks[0].days[0].prescriptions;
      lines.push(line(id, exerciseId, lines.length, { setCount: 1, ...over }));
      return next;
    };
    const add = async (user: ReturnType<typeof userEvent.setup>, day: HTMLElement, typed: string, option: string) => {
      await user.type(within(day).getByRole("combobox", { name: "Add exercise to Squat day" }), typed);
      await user.click(await screen.findByRole("option", { name: option }));
    };

    it("shows the line at once, pending, with the keyboard on its first set's reps", async () => {
      const held = holdAdds();
      const user = userEvent.setup();
      const day = await ready();
      await add(user, day, "bench", "Bench Press");

      const row = within(day).getByRole("row", { name: "Squat day line 2: Bench Press" });
      expect(held).toHaveLength(1);
      expect(row).toHaveAttribute("aria-busy", "true");
      await waitFor(() => expect(within(day).getByRole("textbox", { name: "Bench Press set 1 reps" })).toHaveFocus());
      // Nothing to write to yet: no exercise swap, no video toggle.
      expect(within(row).getByRole("button", { name: /^Bench Press/ })).toBeDisabled();
      expect(within(row).getByRole("checkbox")).toBeDisabled();
      // Nor an option to add to it.
      expect(within(row).getByRole("button", { name: "Options for line 2" })).toBeDisabled();
    });

    it("holds what is typed into it, then sends it once the line has an id, in the same row", async () => {
      const held = holdAdds();
      const user = userEvent.setup();
      const day = await ready();
      await add(user, day, "bench", "Bench Press");
      const row = within(day).getByRole("row", { name: "Squat day line 2: Bench Press" });
      const reps = within(day).getByRole("textbox", { name: "Bench Press set 1 reps" });
      await waitFor(() => expect(reps).toHaveFocus());
      await user.clear(reps);
      await user.type(reps, "4");
      // Leaving a cell holds what was typed.
      await user.tab(); // load
      await user.keyboard("75%");
      await user.tab(); // rpe
      await user.tab(); // rest
      expect(store.send).toHaveBeenCalledTimes(1); // the add, and nothing against a row that does not exist

      store.tree = withLine("l3", "bench");
      held[0].resolve({ rowId: "l3" });
      await waitFor(() =>
        expect(store.send).toHaveBeenCalledWith(
          expect.objectContaining({ op: "updatePrescription", prescriptionId: "l3", reps: 4 }),
        ),
      );
      expect(store.send).toHaveBeenCalledWith(
        expect.objectContaining({ op: "updatePrescription", prescriptionId: "l3", load: "75%" }),
      );
      // The real row is the placeholder's element: nothing jumped, the text stayed.
      const real = rowOf("l3")!;
      expect(real).toBe(row);
      expect(real).not.toHaveAttribute("aria-busy");
      expect(reps).toBeInTheDocument();
      expect(reps).toHaveValue("4");
      expect(within(real.nextElementSibling as HTMLElement).getByRole("textbox", { name: "Bench Press set 1 rest" })).toHaveFocus();
      // Folded into the tree the real row first renders from, so what the cell
      // shows under it already reads the held load.
      expect(within(real.nextElementSibling as HTMLElement).getByText("Percent · 75% of training max")).toBeInTheDocument();
    });

    it("will not move a line past one that has no id yet", async () => {
      holdAdds();
      const user = userEvent.setup();
      const day = await ready();
      await add(user, day, "bench", "Bench Press");
      const first = within(day).getByRole("textbox", { name: "Squat set 1 reps" });
      first.focus();
      await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
      expect(store.send.mock.calls.some(([op]) => op.op === "reorder")).toBe(false);
    });

    it("fades the line out and says why when the add is refused", async () => {
      const held = holdAdds();
      const user = userEvent.setup();
      const day = await ready();
      await add(user, day, "bench", "Bench Press");
      const row = within(day).getByRole("row", { name: "Squat day line 2: Bench Press" });
      held[0].reject(new Error("not-allowed"));
      expect(await screen.findByRole("alert")).toHaveTextContent("not-allowed");
      expect(row).toHaveAttribute("aria-hidden", "true");
      ended(row);
      expect(row).not.toBeInTheDocument();
    });

    it("removes a line whose × was pressed before it had an id, as soon as it has one", async () => {
      const held = holdAdds();
      const user = userEvent.setup();
      const day = await ready();
      await add(user, day, "bench", "Bench Press");
      await user.click(within(day).getByRole("button", { name: "Remove line 2" }));
      expect(within(day).queryByRole("row", { name: /line 2/ })).not.toBeInTheDocument();

      store.tree = withLine("l3", "bench");
      held[0].resolve({ rowId: "l3" });
      await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "removePrescription", prescriptionId: "l3" }));
      expect(within(day).queryByRole("row", { name: /line 2/ })).not.toBeInTheDocument();
    });

    it("sends two quick adds one after the other, in the order they were typed", async () => {
      const held = holdAdds();
      const user = userEvent.setup();
      const day = await ready();
      await add(user, day, "bench", "Bench Press");
      await add(user, day, "dead", "Deadlift");
      expect(within(day).getByRole("row", { name: "Squat day line 2: Bench Press" })).toBeInTheDocument();
      expect(within(day).getByRole("row", { name: "Squat day line 3: Deadlift" })).toBeInTheDocument();
      expect(held).toHaveLength(1);

      store.tree = withLine("l3", "bench");
      held[0].resolve({ rowId: "l3" });
      await waitFor(() => expect(held).toHaveLength(2));
      expect(store.send.mock.calls.filter(([op]) => op.op === "addPrescription").map(([op]) => op.exerciseId)).toEqual([
        "bench",
        "deadlift",
      ]);
    });
  });
});

describe("the clipboard (F28)", () => {
  // jsdom has no layout, so no scrollIntoView: a paste lands on its day.
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });
  /** Andrea's program: one draft week, empty, from Monday 2 Nov. */
  const andreas = (): ProgramTree => {
    const t = tree();
    t.id = "p2";
    t.athleteId = "andrea";
    t.name = "Winter";
    t.startOn = "2026-11-02";
    t.blocks[0].weeks = [{ ...t.blocks[0].weeks[1], id: "aw1", programId: "p2", days: [] }];
    return t;
  };
  /** A week of `t` with a second day after Squat day. */
  const twoDays = (): ProgramTree => {
    const t = tree();
    const first = t.blocks[0].weeks[0].days[0];
    t.blocks[0].weeks[0].days.push({ ...first, id: "d2", position: 1, label: "Bench day", scheduledOn: "2026-10-07", prescriptions: [] });
    return t;
  };
  const copyFromMenu = async (user: ReturnType<typeof userEvent.setup>, trigger: string, item: string) => {
    await user.click(screen.getByRole("button", { name: trigger }));
    await user.click(screen.getByRole("menuitem", { name: item }));
  };

  it("holds a day copied from its ⋯ and pastes it at the end of a week, under a request id", async () => {
    const user = userEvent.setup();
    await ready();
    expect(screen.queryByRole("group", { name: "Clipboard" })).not.toBeInTheDocument();
    await copyFromMenu(user, "Squat day actions", "Copy Squat day");
    const bar = screen.getByRole("group", { name: "Clipboard" });
    expect(bar).toHaveTextContent("Day copied");
    expect(bar).toHaveTextContent("Squat day (2 lines) · Autumn block");
    // Same athlete: nothing to warn about.
    expect(bar).not.toHaveTextContent("percentages");

    await user.click(screen.getByRole("button", { name: /^Week 2/ }));
    await user.click(screen.getByRole("button", { name: "Paste Squat day here" }));
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith(
        expect.objectContaining({ op: "copyDay", dayId: "d1", toWeekId: "w2", requestId: expect.stringMatching(/^[0-9a-f]{20}$/) }),
      ),
    );
    expect(store.send.mock.calls[0][0].position).toBeUndefined();
    // Still held: paste it again somewhere else.
    expect(screen.getByRole("group", { name: "Clipboard" })).toBeInTheDocument();
  });

  it("keeps what it holds across programs, and says whose maxes a cross-athlete paste resolves against", async () => {
    const user = userEvent.setup();
    const first = render(<ProgramEditor programId="p1" />);
    await screen.findByRole("region", { name: "Squat day" });
    await copyFromMenu(user, "Squat day actions", "Copy Squat day");
    first.unmount();

    store.tree = andreas();
    render(<ProgramEditor programId="p2" />);
    const bar = await screen.findByRole("group", { name: "Clipboard" });
    await waitFor(() =>
      expect(bar).toHaveTextContent("Pasting here: percentages resolve against Andrea's own maxes, not Joey's."),
    );
  });

  it("flags pasted lines with no max for the athlete they landed on", async () => {
    const user = userEvent.setup();
    const first = render(<ProgramEditor programId="p1" />);
    await screen.findByRole("region", { name: "Squat day" });
    await copyFromMenu(user, "Squat day actions", "Copy Squat day");
    first.unmount();

    // Andrea has no squat max.
    athleteMaxes.entries = [];
    store.tree = andreas();
    store.send.mockImplementation(async (op) => {
      if (op.op === "copyDay") {
        const t = andreas();
        const day = tree().blocks[0].weeks[0].days[0];
        t.blocks[0].weeks[0].days = [
          { ...day, id: "pasted", programId: "p2", weekId: "aw1", scheduledOn: "2026-11-02", prescriptions: day.prescriptions.map((l) => ({ ...l, dayId: "pasted", weekId: "aw1" })) },
        ];
        store.tree = t;
        return { rowId: "pasted" };
      }
      return { rowId: "new" };
    });
    render(<ProgramEditor programId="p2" />);
    await user.click(await screen.findByRole("button", { name: "Paste Squat day here" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Pasted Squat day from Autumn block. Percentages on it resolve against Andrea's own maxes. 1 line has no max to price off yet: they see the percentage, not kilos.",
    );
    expect(await screen.findByRole("region", { name: "Squat day" })).toBeInTheDocument();
  });

  it("retries a failed paste under the same request id, and starts a new one once it lands", async () => {
    const user = userEvent.setup();
    await ready();
    await copyFromMenu(user, "Squat day actions", "Copy Squat day");
    store.send.mockRejectedValueOnce(new Error("Failed to fetch"));
    await user.click(screen.getByRole("button", { name: "Paste Squat day here" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to fetch");
    await user.click(screen.getByRole("button", { name: "Paste Squat day here" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole("button", { name: "Paste Squat day here" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledTimes(3));
    const ids = store.send.mock.calls.map((c) => c[0].requestId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("pastes a day above another from that day's ⋯", async () => {
    const user = userEvent.setup();
    store.tree = twoDays();
    await ready();
    await copyFromMenu(user, "Squat day actions", "Copy Squat day");
    await copyFromMenu(user, "Bench day actions", "Paste Squat day above Bench day");
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith(expect.objectContaining({ op: "copyDay", dayId: "d1", toWeekId: "w1", position: 1 })),
    );
  });

  it("clears with its ×, taking the paste buttons with it", async () => {
    const user = userEvent.setup();
    await ready();
    await copyFromMenu(user, "Squat day actions", "Copy Squat day");
    await user.click(screen.getByRole("button", { name: "Clear clipboard" }));
    expect(screen.queryByRole("group", { name: "Clipboard" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Paste Squat day here" })).not.toBeInTheDocument();
  });

  /** Autumn block published, week 1 live, week 2 still a draft. */
  const liveTree = () => {
    const live = tree();
    live.status = "published";
    live.blocks[0].weeks[0].status = "published";
    return live;
  };
  const copyDays = () => store.send.mock.calls.filter((c) => c[0].op === "copyDay");

  it("asks before pasting a day into a live week, Cancel focused, and Cancel writes nothing", async () => {
    const user = userEvent.setup();
    store.tree = liveTree();
    await ready();
    await copyFromMenu(user, "Squat day actions", "Copy Squat day");
    await user.click(screen.getByRole("button", { name: "Paste Squat day here" }));
    const dialog = screen.getByRole("dialog", { name: "Paste Squat day into a live week?" });
    expect(dialog).toHaveTextContent("Week 1 is published, so the day goes on Joey's Today straight away.");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(store.send).not.toHaveBeenCalled();
    // Escape is Cancel too.
    await user.click(screen.getByRole("button", { name: "Paste Squat day here" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(store.send).not.toHaveBeenCalled();
  });

  it("pastes into the live week once confirmed, once however many taps", async () => {
    const user = userEvent.setup();
    store.tree = liveTree();
    await ready();
    await copyFromMenu(user, "Squat day actions", "Copy Squat day");
    await copyFromMenu(user, "Squat day actions", "Paste Squat day above Squat day");
    const confirm = within(screen.getByRole("dialog", { name: "Paste Squat day into a live week?" })).getByRole("button", {
      name: "Paste to live week",
    });
    await user.dblClick(confirm);
    await waitFor(() => expect(copyDays()).toHaveLength(1));
    expect(copyDays()[0][0]).toMatchObject({ dayId: "d1", toWeekId: "w1", position: 0 });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("names the athlete the live paste reaches when it crosses athletes", async () => {
    const user = userEvent.setup();
    const first = render(<ProgramEditor programId="p1" />);
    await screen.findByRole("region", { name: "Squat day" });
    await copyFromMenu(user, "Squat day actions", "Copy Squat day");
    first.unmount();
    const hers = andreas();
    hers.status = "published";
    hers.blocks[0].weeks[0].status = "published";
    store.tree = hers;
    render(<ProgramEditor programId="p2" />);
    await screen.findByText(/Andrea's own maxes/);
    await user.click(await screen.findByRole("button", { name: "Paste Squat day here" }));
    expect(screen.getByRole("dialog", { name: "Paste Squat day into a live week?" })).toHaveTextContent(
      "the day goes on Andrea's Today straight away.",
    );
    expect(store.send).not.toHaveBeenCalled();
  });

  it("pastes into a draft week, a week into a live program, and + Day into a live week with no prompt", async () => {
    const user = userEvent.setup();
    store.tree = liveTree();
    await ready();
    // + Day is not a paste: unchanged, no prompt.
    await user.click(screen.getByRole("button", { name: "+ Day" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith(expect.objectContaining({ op: "addDay", weekId: "w1" })));
    // A pasted week is always a draft.
    await copyFromMenu(user, "Week 1 actions", "Copy week 1");
    await user.click(screen.getByRole("button", { name: "Paste Week 1 into Block 1" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith(expect.objectContaining({ op: "copyWeek" })));
    // A day into week 2, still a draft under the live program, double-tapped.
    await copyFromMenu(user, "Squat day actions", "Copy Squat day");
    await user.click(screen.getByRole("button", { name: "Week 2, draft" }));
    // The paste is still on the wire when the second tap lands.
    let answer: (value: { rowId: string }) => void = () => {};
    store.send.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await user.dblClick(screen.getByRole("button", { name: "Paste Squat day here" }));
    answer({ rowId: "pasted" });
    await waitFor(() => expect(copyDays()).toHaveLength(1));
    expect(copyDays()[0][0]).toMatchObject({ toWeekId: "w2" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("copies a week and pastes it after another from the week's ⋯, or at the end of a block from the outline", async () => {
    const user = userEvent.setup();
    await ready();
    await copyFromMenu(user, "Week 1 actions", "Copy week 1");
    expect(screen.getByRole("group", { name: "Clipboard" })).toHaveTextContent("Week copied");
    expect(screen.getByRole("group", { name: "Clipboard" })).toHaveTextContent("Week 1 (1 day) · Autumn block");
    // No day to paste: the week view offers none.
    expect(screen.queryByRole("button", { name: /^Paste .* here$/ })).not.toBeInTheDocument();

    await copyFromMenu(user, "Week 1 actions", "Paste Week 1 after week 1");
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith(
        expect.objectContaining({ op: "copyWeek", weekId: "w1", toBlockId: "b1", position: 1, requestId: expect.any(String) }),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Paste Week 1 into Block 1" }));
    await waitFor(() =>
      expect(store.send.mock.calls.filter((c) => c[0].op === "copyWeek").at(-1)?.[0]).toMatchObject({ toBlockId: "b1", position: undefined }),
    );
  });

  it("slides the weeks after a pasted week on by a week, logged days staying put", async () => {
    const user = userEvent.setup();
    store.send.mockImplementation(async (op) => {
      if (op.op === "copyWeek") {
        // The paste lands first in the block; week 1 is now week 2.
        const t = tree();
        t.blocks[0].weeks.unshift({ ...t.blocks[0].weeks[1], id: "pastedweek", days: [] });
        store.tree = t;
        return { rowId: "pastedweek" };
      }
      return { rowId: "new" };
    });
    await ready();
    await copyFromMenu(user, "Week 1 actions", "Copy week 1");
    // The server put it first (as if pasted at position 0): week 1's Monday follows it into week 2.
    await user.click(screen.getByRole("button", { name: "Paste Week 1 into Block 1" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledWith({ op: "updateDay", dayId: "d1", scheduledOn: "2026-10-12" }));
  });
});

describe("moving days and weeks (F28)", () => {
  const twoDays = (): ProgramTree => {
    const t = tree();
    const first = t.blocks[0].weeks[0].days[0];
    t.blocks[0].weeks[0].days.push({ ...first, id: "d2", position: 1, label: "Bench day", scheduledOn: "2026-10-07", prescriptions: [] });
    return t;
  };

  it("moves a day down its week from the day's ⋯, keeping its date; the top day cannot go up", async () => {
    const user = userEvent.setup();
    store.tree = twoDays();
    await ready();
    await user.click(screen.getByRole("button", { name: "Squat day actions" }));
    expect(screen.getByRole("menuitem", { name: "Move Squat day up" })).toBeDisabled();
    await user.click(screen.getByRole("menuitem", { name: "Move Squat day down" }));
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "reorder", level: "days", parentId: "w1", orderedIds: ["d2", "d1"] }),
    );
    expect(store.send.mock.calls.some((c) => c[0].op === "updateDay")).toBe(false);
  });

  it("moves a day with Alt+Up on its name, as a line moves in the grid", async () => {
    store.tree = twoDays();
    await ready();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Bench day name" }), { key: "ArrowUp", altKey: true });
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "reorder", level: "days", parentId: "w1", orderedIds: ["d2", "d1"] }),
    );
  });

  it("moves a week down its block and takes its days' dates with it", async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Week 1 actions" }));
    expect(screen.getByRole("menuitem", { name: "Move week 1 up" })).toBeDisabled();
    await user.click(screen.getByRole("menuitem", { name: "Move week 1 down" }));
    await waitFor(() => expect(store.send).toHaveBeenCalledTimes(2));
    expect(store.send.mock.calls.map((c) => c[0])).toEqual([
      { op: "reorder", level: "weeks", parentId: "b1", orderedIds: ["w2", "w1"] },
      { op: "updateDay", dayId: "d1", scheduledOn: "2026-10-12" },
    ]);
  });

  it("moves a week with Alt+Down in the outline, and leaves a logged day's date alone", async () => {
    store.logged = new Set(["d1"]);
    await ready();
    const outline = screen.getByRole("navigation", { name: "Program outline" });
    const week1 = within(outline).getByRole("button", { name: "Week 1, logged" });
    week1.focus();
    fireEvent.keyDown(week1, { key: "ArrowDown", altKey: true });
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "reorder", level: "weeks", parentId: "b1", orderedIds: ["w2", "w1"] }),
    );
    expect(store.send.mock.calls.some((c) => c[0].op === "updateDay")).toBe(false);
  });

  it("moves no dates when it could not tell which days were logged, and says so", async () => {
    const user = userEvent.setup();
    store.logged = "fail";
    await ready();
    await user.click(screen.getByRole("button", { name: "Week 1 actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Move week 1 down" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Moved. The other weeks kept their dates: it could not be checked which days were logged.",
    );
    expect(store.send.mock.calls.map((c) => c[0].op)).toEqual(["reorder"]);
  });

  it("offers none of it to a coach who did not write the program", async () => {
    viewer.id = "louis";
    await ready();
    expect(screen.queryByRole("button", { name: "Squat day actions" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Clipboard" })).not.toBeInTheDocument();
  });
});

/**
 * One row per set. The mock server here applies the ops it is sent to the tree
 * it serves, so a split or a merge can be read back off the screen.
 */
describe("one row per set under each exercise", () => {
  const dayLines = () => (store.tree as ProgramTree).blocks[0].weeks[0].days[0].prescriptions;

  const live = (lines: ReturnType<typeof line>[]) => {
    const t = tree();
    t.blocks[0].weeks[0].days[0].prescriptions = lines as never;
    store.tree = t;
    let made = 0;
    store.send.mockImplementation(async (op) => {
      const rows = dayLines() as unknown as Array<Record<string, unknown>>;
      if (op.op === "updatePrescription") {
        const row = rows.find((r) => r.id === op.prescriptionId)!;
        const fields = { ...op } as Record<string, unknown>;
        delete fields.op;
        delete fields.prescriptionId;
        Object.assign(row, fields);
      } else if (op.op === "addPrescription") {
        const fields = { ...op } as Record<string, unknown>;
        delete fields.op;
        delete fields.dayId;
        rows.push({ ...line(`n${++made}`, "squat", rows.length, {}), ...fields } as never);
      } else if (op.op === "removePrescription") {
        rows.splice(rows.findIndex((r) => r.id === op.prescriptionId), 1);
      } else if (op.op === "reorder") {
        const order = op.orderedIds as string[];
        rows.sort((a, b) => order.indexOf(a.id as string) - order.indexOf(b.id as string));
      }
      // A server answers with a fresh tree each time, never the one it served before.
      store.tree = structuredClone(store.tree);
      return { rowId: op.op === "addPrescription" ? `n${made}` : "ok" };
    });
  };
  const squat = (over: Record<string, unknown> = {}) =>
    line("l1", "squat", 0, { setCount: 3, reps: 5, load: "75%", loadKind: "percent", ...over });
  const setRow = (n: number) => screen.getByRole("row", { name: `Squat day line 1: Squat, set ${n}` });
  const loadOf = (n: number) => within(setRow(n)).getByRole("textbox", { name: `Squat set ${n} load` });
  const rpeOf = (n: number) => within(setRow(n)).getByRole("textbox", { name: `Squat set ${n} RPE` });
  const sent = () => store.send.mock.calls.map(([op]) => op);

  const edit = async (user: ReturnType<typeof userEvent.setup>, box: HTMLElement, text: string) => {
    await user.clear(box);
    if (text) await user.type(box, text);
    await user.tab();
  };

  it("shows a 3 x 5 line as the exercise's row over three set rows, each labelled for its set", async () => {
    live([squat()]);
    const day = await ready();
    for (const n of [1, 2, 3]) {
      expect(within(setRow(n)).getByRole("textbox", { name: `Squat set ${n} reps` })).toHaveValue("5");
      expect(loadOf(n)).toHaveValue("75%");
      expect(within(setRow(n)).getByRole("textbox", { name: `Squat set ${n} rest` })).toBeInTheDocument();
      expect(within(setRow(n)).getByRole("textbox", { name: `Squat set ${n} note` })).toBeInTheDocument();
    }
    expect(within(day).queryByRole("row", { name: "Squat day line 1: Squat, set 4" })).not.toBeInTheDocument();
    // Video stays on the exercise's row, not on every set. Each set row has its own warm-up tag, unchecked.
    expect(within(day).getAllByRole("checkbox", { name: /^Video required/ })).toHaveLength(1);
    expect(within(day).getAllByRole("checkbox", { name: /warm-up$/ })).toHaveLength(3);
    for (const n of [1, 2, 3]) expect(within(day).getByRole("checkbox", { name: `Squat set ${n} warm-up` })).not.toBeChecked();
  });

  it("restacks each set row as a card on a phone: reps beside rest, then load and note", async () => {
    live([squat()]);
    await ready();
    expect(setRow(2).className).toContain("max-md:grid");
    expect(setRow(2).className).toContain("max-md:grid-cols-12");
  });

  it("writes nothing for an untouched program, however many cells are visited", async () => {
    live([squat({ load: "@8" }), line("l2", "squat", 1, { setCount: 2, reps: 5, load: "142.5" })]);
    const user = userEvent.setup();
    await ready();
    await user.click(loadOf(1));
    await user.tab();
    await user.tab();
    await user.tab();
    expect(store.send).not.toHaveBeenCalled();
  });

  it("splits a line when one set differs: row 2 at @8 saves as three lines, the first keeping its id", async () => {
    live([squat()]);
    const user = userEvent.setup();
    await ready();
    await edit(user, loadOf(2), "@8");
    await waitFor(() => expect(dayLines().map((l) => [l.setCount, l.load])).toEqual([[1, "75%"], [1, "@8"], [1, "75%"]]));
    expect(dayLines()[0].id).toBe("l1");
    expect(sent()[0]).toEqual({ op: "updatePrescription", prescriptionId: "l1", setCount: 1 });
    // Still one exercise on screen, with its three rows and what each one says.
    // `@8` typed in the load cell is RPE 8: the RPE cell says so and the load cell is empty.
    await waitFor(() => expect(rpeOf(2)).toHaveValue("8"));
    expect(loadOf(2)).toHaveValue("");
    expect(loadOf(1)).toHaveValue("75%");
    expect(loadOf(3)).toHaveValue("75%");
  });

  it("collapses back to the compact line when the rows match again", async () => {
    live([squat()]);
    const user = userEvent.setup();
    await ready();
    await edit(user, loadOf(2), "@8");
    await waitFor(() => expect(dayLines()).toHaveLength(3));
    await waitFor(() => expect(rpeOf(2)).toHaveValue("8"));
    // A load typed into a row keeps the RPE it had (`75% @8`); clearing the RPE puts the row back.
    await edit(user, loadOf(2), "75%");
    await waitFor(() => expect(dayLines().map((l) => l.load)).toEqual(["75%", "75% @8", "75%"]));
    await waitFor(() => expect(rpeOf(2)).toHaveValue("8"));
    await edit(user, rpeOf(2), "");
    await waitFor(() => expect(dayLines().map((l) => [l.setCount, l.load])).toEqual([[3, "75%"]]));
  });

  it("keeps a middle exercise in place when a set splits, reordering the new lines under it", async () => {
    live([squat(), line("l2", "bench", 1, { setCount: 1, reps: 5, load: "70%", loadKind: "percent" })]);
    const user = userEvent.setup();
    await ready();
    await edit(user, loadOf(2), "@8");
    await waitFor(() => expect(sent().some((op) => op.op === "reorder")).toBe(true));
    await waitFor(() => expect(dayLines().map((l) => [l.exerciseId, l.setCount, l.load])).toEqual([
      ["squat", 1, "75%"],
      ["squat", 1, "@8"],
      ["squat", 1, "75%"],
      ["bench", 1, "70%"],
    ]));
  });

  it("gives each set its own reps, rest and note", async () => {
    live([squat()]);
    const user = userEvent.setup();
    await ready();
    await edit(user, within(setRow(3)).getByRole("textbox", { name: "Squat set 3 reps" }), "3");
    await waitFor(() => expect(dayLines()).toHaveLength(2));
    await edit(user, within(setRow(3)).getByRole("textbox", { name: "Squat set 3 rest" }), "3:00");
    await waitFor(() => expect(dayLines().at(-1)?.restSeconds).toBe(180));
    await edit(user, within(setRow(1)).getByRole("textbox", { name: "Squat set 1 note" }), "slow");
    await waitFor(() => expect(dayLines().map((l) => [l.setCount, l.reps, l.restSeconds, l.notes])).toEqual([
      [1, 5, null, "slow"],
      [1, 5, null, null],
      [1, 3, 180, null],
    ]));
  });

  it("+ Set sits under the last set row and adds a row that copies it; × removes from the end, on one compact line", async () => {
    live([squat()]);
    const user = userEvent.setup();
    await ready();
    const add = screen.getByRole("button", { name: "Add set to Squat" });
    expect(add).toHaveTextContent("+ Set");
    expect(add.closest("tr")!.previousElementSibling).toBe(setRow(3));
    await user.click(add);
    await waitFor(() => expect(setRow(4)).toBeInTheDocument());
    expect(loadOf(4)).toHaveValue("75%");
    // The strip follows the last row down.
    expect(screen.getByRole("button", { name: "Add set to Squat" }).closest("tr")!.previousElementSibling).toBe(setRow(4));
    expect(dayLines().map((l) => [l.id, l.setCount])).toEqual([["l1", 4]]);
    await user.click(screen.getByRole("button", { name: "Remove Squat set 4" }));
    await user.click(screen.getByRole("button", { name: "Remove Squat set 3" }));
    await waitFor(() => expect(screen.queryByRole("row", { name: "Squat day line 1: Squat, set 3" })).not.toBeInTheDocument());
    expect(dayLines().map((l) => [l.id, l.setCount])).toEqual([["l1", 2]]);
    expect(sent().every((op) => op.op === "updatePrescription")).toBe(true);
  });

  it("a row added to a split exercise copies the last row's own values", async () => {
    live([squat()]);
    const user = userEvent.setup();
    await ready();
    await edit(user, loadOf(3), "@8");
    await waitFor(() => expect(dayLines()).toHaveLength(2));
    await waitFor(() => expect(rpeOf(3)).toHaveValue("8"));
    await user.click(screen.getByRole("button", { name: "Add set to Squat" }));
    await waitFor(() => expect(rpeOf(4)).toHaveValue("8"));
    expect(dayLines().map((l) => [l.setCount, l.load])).toEqual([[2, "75%"], [2, "@8"]]);
  });

  it("a whole line typed into one set is refused with where to put it, and writes nothing", async () => {
    live([squat()]);
    const user = userEvent.setup();
    await ready();
    await edit(user, loadOf(2), "3x5 @8");
    expect(await screen.findByRole("alert")).toHaveTextContent("One row is one set");
    expect(store.send).not.toHaveBeenCalled();
  });

  it("walks the set rows with the arrow keys, down from the exercise into the first row and out again", async () => {
    live([squat()]);
    const user = userEvent.setup();
    await ready();
    screen.getByRole("button", { name: "Squat" }).focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("textbox", { name: "Squat set 1 reps" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(loadOf(1)).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(loadOf(3)).toHaveFocus();
    await user.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}");
    expect(screen.getByRole("button", { name: "Squat" })).toHaveFocus();
    // Down from the last row passes the "+ Set" strip: it is a button, not a grid cell.
    await user.click(loadOf(3));
    await user.keyboard("{ArrowDown}");
    expect(loadOf(3)).toHaveFocus();
  });

  it("writes the exercise's pause to every line, and its backoff to the last, whatever the rows hold", async () => {
    live([squat({ pauseSeconds: 2, backoff: "3 x 90%" })]);
    const user = userEvent.setup();
    await ready();
    await edit(user, loadOf(1), "@8");
    await waitFor(() => expect(dayLines().map((l) => [l.setCount, l.load, l.pauseSeconds, l.backoff ?? null])).toEqual([
      [1, "@8", 2, null],
      [2, "75%", 2, "3 x 90%"],
    ]));
  });
});

describe("RPE per set, + Set and removing a set", () => {
  const dayLines = () => (store.tree as ProgramTree).blocks[0].weeks[0].days[0].prescriptions;
  const live = (lines: ReturnType<typeof line>[]) => {
    const t = tree();
    t.blocks[0].weeks[0].days[0].prescriptions = lines as never;
    store.tree = t;
    let made = 0;
    store.send.mockImplementation(async (op) => {
      const rows = dayLines() as unknown as Array<Record<string, unknown>>;
      if (op.op === "updatePrescription") {
        const fields = { ...op } as Record<string, unknown>;
        delete fields.op;
        delete fields.prescriptionId;
        Object.assign(rows.find((r) => r.id === op.prescriptionId)!, fields);
      } else if (op.op === "addPrescription") {
        const fields = { ...op } as Record<string, unknown>;
        delete fields.op;
        delete fields.dayId;
        rows.push({ ...line(`n${++made}`, "squat", rows.length, {}), ...fields } as never);
      } else if (op.op === "removePrescription") {
        rows.splice(rows.findIndex((r) => r.id === op.prescriptionId), 1);
      } else if (op.op === "reorder") {
        const order = op.orderedIds as string[];
        rows.sort((a, b) => order.indexOf(a.id as string) - order.indexOf(b.id as string));
      }
      store.tree = structuredClone(store.tree);
      return { rowId: op.op === "addPrescription" ? `n${made}` : "ok" };
    });
  };
  const box = (n: number, cell: string) => screen.getByRole("textbox", { name: `Squat set ${n} ${cell}` });
  const edit = async (user: ReturnType<typeof userEvent.setup>, el: HTMLElement, text: string) => {
    await user.clear(el);
    if (text) await user.type(el, text);
    await user.tab();
  };
  const bare = () => line("l1", "squat", 0, { setCount: 1, reps: 5 });

  it("an exercise is one set row, and + Set adds a row copying the previous one whole", async () => {
    live([line("l1", "squat", 0, { setCount: 1, reps: 3, load: "75% @8", loadKind: "capped", restSeconds: 180, notes: "belt" })]);
    const user = userEvent.setup();
    await ready();
    expect(screen.queryByRole("row", { name: "Squat day line 1: Squat, set 2" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add set to Squat" }));
    await waitFor(() => expect(box(2, "reps")).toBeInTheDocument());
    expect([box(2, "reps"), box(2, "load"), box(2, "RPE"), box(2, "rest"), box(2, "note")].map((b) => (b as HTMLInputElement).value)).toEqual([
      "3", "75%", "8", "3:00", "belt",
    ]);
    // Identical rows are still one compact line.
    expect(dayLines().map((l) => [l.id, l.setCount])).toEqual([["l1", 2]]);
  });

  it("removes a set from its own row, and keeps the last one", async () => {
    live([line("l1", "squat", 0, { setCount: 3, reps: 5, load: "@6" })]);
    const user = userEvent.setup();
    await ready();
    await edit(user, box(2, "RPE"), "7");
    await waitFor(() => expect(dayLines()).toHaveLength(3));
    await waitFor(() => expect(box(2, "RPE")).toHaveValue("7"));
    await user.click(screen.getByRole("button", { name: "Remove Squat set 2" }));
    await waitFor(() => expect(dayLines().map((l) => [l.setCount, l.load])).toEqual([[2, "@6"]]));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Squat set 3 reps" })).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Remove Squat set 2" }));
    await waitFor(() => expect(dayLines().map((l) => l.setCount)).toEqual([1]));
    expect(screen.getByRole("button", { name: "Remove Squat set 1" })).toBeDisabled();
  });

  it("a typed @7 in the load cell reads as RPE 7 in the RPE cell", async () => {
    live([bare()]);
    const user = userEvent.setup();
    await ready();
    await edit(user, box(1, "load"), "@7");
    await waitFor(() => expect(dayLines()[0].load).toBe("@7"));
    await waitFor(() => expect(box(1, "RPE")).toHaveValue("7"));
    expect(box(1, "load")).toHaveValue("");
  });

  it("switches the RPE cell off beside a fixed weight, with the reason, and back on when the load is cleared", async () => {
    live([line("l1", "squat", 0, { setCount: 1, reps: 5, load: "142.5", loadKind: "fixed" })]);
    const user = userEvent.setup();
    await ready();
    expect(box(1, "RPE")).toBeDisabled();
    expect(box(1, "RPE")).toHaveAccessibleDescription("RPE does not apply to a fixed weight");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await edit(user, box(1, "load"), "");
    await waitFor(() => expect(box(1, "RPE")).toBeEnabled());
    await edit(user, box(1, "RPE"), "8");
    await waitFor(() => expect(dayLines()[0].load).toBe("@8"));
    // Typing a weight into a row that has an RPE leaves the weight, and the RPE cell off and empty.
    await edit(user, box(1, "load"), "140 kg");
    await waitFor(() => expect(dayLines()[0].load).toBe("140 kg"));
    await waitFor(() => expect(box(1, "RPE")).toBeDisabled());
    expect(box(1, "RPE")).toHaveValue("");
  });

  it("three rows at RPE 6, 7, 8: saved, reloaded, and read by the logger as three targets", async () => {
    live([bare()]);
    const user = userEvent.setup();
    const first = render(<ProgramEditor programId="p1" />);
    await screen.findByRole("region", { name: "Squat day" });
    await user.click(screen.getByRole("button", { name: "Add set to Squat" }));
    await waitFor(() => expect(box(2, "reps")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Add set to Squat" }));
    await waitFor(() => expect(box(3, "reps")).toBeInTheDocument());
    for (const [n, rpe] of [[1, "6"], [2, "7"], [3, "8"]] as const) {
      await edit(user, box(n, "RPE"), rpe);
      await waitFor(() => expect(box(n, "RPE")).toHaveValue(rpe));
    }
    await waitFor(() => expect(dayLines().map((l) => [l.setCount, l.reps, l.load])).toEqual([[1, 5, "@6"], [1, 5, "@7"], [1, 5, "@8"]]));

    // Reload: a fresh editor on what the server now holds.
    first.unmount();
    render(<ProgramEditor programId="p1" />);
    await screen.findByRole("region", { name: "Squat day" });
    expect([1, 2, 3].map((n) => (box(n, "RPE") as HTMLInputElement).value)).toEqual(["6", "7", "8"]);

    // And the athlete's logger reads the same stored lines as three RPE targets.
    const stored = dayLines() as unknown as Prescription[];
    const targets = targetsFor(planDay(stored)[0], { training: 200 });
    expect(targets.map((t) => [t.setNumber, t.kind, t.rpe])).toEqual([[1, "rpe", 6], [2, "rpe", 7], [3, "rpe", 8]]);
  });
});

describe("warm-ups are a tag on a set row", () => {
  const dayLines = () => (store.tree as ProgramTree).blocks[0].weeks[0].days[0].prescriptions;
  const live = (lines: ReturnType<typeof line>[]) => {
    const t = tree();
    t.blocks[0].weeks[0].days[0].prescriptions = lines as never;
    store.tree = t;
    store.send.mockImplementation(async (op) => {
      const rows = dayLines() as unknown as Array<Record<string, unknown>>;
      if (op.op === "updatePrescription") {
        const fields = { ...op } as Record<string, unknown>;
        delete fields.op;
        delete fields.prescriptionId;
        Object.assign(rows.find((r) => r.id === op.prescriptionId)!, fields);
      } else if (op.op === "removePrescription") {
        rows.splice(rows.findIndex((r) => r.id === op.prescriptionId), 1);
      }
      store.tree = structuredClone(store.tree);
      return { rowId: "ok" };
    });
  };
  const chip = (n: number) => screen.getByRole("checkbox", { name: `Squat set ${n} warm-up` });
  const hint = "Warm-ups sit first; the athlete picks their own weights";
  /** 2 warm-ups, then 3 x 5 at 75%: five rows. */
  const withWarmups = () => live([line("l1", "squat", 0, { setCount: 3, reps: 5, load: "75%", loadKind: "percent", warmupSets: 2 })]);

  it("opens a program with a warm-up count as that many warm-up rows at the top, holding nothing to lose", async () => {
    withWarmups();
    const day = await ready();
    expect(chip(1)).toBeChecked();
    expect(chip(2)).toBeChecked();
    for (const n of [3, 4, 5]) expect(chip(n)).not.toBeChecked();
    // A warm-up row has its tag and nothing else: no reps, load, RPE, rest or note cell.
    for (const n of [1, 2]) {
      for (const cell of ["reps", "load", "RPE", "rest", "note"]) {
        expect(screen.queryByRole("textbox", { name: `Squat set ${n} ${cell}` })).not.toBeInTheDocument();
      }
      expect(within(day).getByRole("row", { name: `Squat day line 1: Squat, set ${n}, warm-up` })).toBeInTheDocument();
    }
    expect(screen.getByRole("textbox", { name: "Squat set 3 reps" })).toHaveValue("5");
    expect(screen.getByRole("textbox", { name: "Squat set 3 load" })).toHaveValue("75%");
    // The hint, once.
    expect(within(day).getAllByText(hint)).toHaveLength(1);
    expect(store.send).not.toHaveBeenCalled();
  });

  it("stores the tag as the first line's warm-up count, which the logger turns into blank warm-up rows ahead of the sets", async () => {
    live([line("l1", "squat", 0, { setCount: 3, reps: 5, load: "75%", loadKind: "percent" })]);
    const user = userEvent.setup();
    await ready();
    await user.click(chip(1));
    await user.click(screen.getByRole("checkbox", { name: "Squat set 2 warm-up" }));
    await waitFor(() => expect(dayLines().map((l) => [l.id, l.setCount, l.warmupSets])).toEqual([["l1", 1, 2]]));
    const stored = dayLines() as unknown as Prescription[];
    const plan = planDay(stored)[0];
    const targets = targetsFor(plan, { training: 200 });
    expect(targets).toHaveLength(1);
    expect(remainingShape(plan, targets, []).map((r) => r.isWarmup)).toEqual([true, true, false]);
  });

  it("checking W moves the row to the top block, clears its cells, and says so", async () => {
    live([line("l1", "squat", 0, { setCount: 3, reps: 5, load: "75%", loadKind: "percent", warmupSets: 1 })]);
    const user = userEvent.setup();
    await ready();
    expect(chip(1)).toBeChecked();
    await user.click(chip(4));
    await waitFor(() => expect(dayLines().map((l) => [l.setCount, l.warmupSets])).toEqual([[2, 2]]));
    await waitFor(() => expect(chip(3)).not.toBeChecked());
    expect(chip(2)).toBeChecked();
    expect(chip(3)).not.toBeChecked();
    expect(screen.queryByRole("textbox", { name: "Squat set 2 reps" })).not.toBeInTheDocument();
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Set 4 is now a warm-up. Its reps, load, RPE, rest and note were cleared.",
    );
    // The hint is still there once, not per warm-up row.
    expect(screen.getAllByText(hint)).toHaveLength(1);
  });

  it("unchecking W puts a working set at the first working position, below the other warm-ups", async () => {
    withWarmups();
    const user = userEvent.setup();
    await ready();
    await user.click(chip(2));
    await waitFor(() => expect(dayLines().map((l) => [l.setCount, l.warmupSets ?? null])).toEqual([[4, 1]]));
    await waitFor(() => expect(chip(2)).not.toBeChecked());
    expect(chip(1)).toBeChecked();
    // The set that came back is a copy of what was the first working set.
    expect(screen.getByRole("textbox", { name: "Squat set 2 reps" })).toHaveValue("5");
    expect(screen.getByRole("textbox", { name: "Squat set 2 load" })).toHaveValue("75%");
    // The last warm-up unchecked leaves no count at all.
    await user.click(chip(1));
    await waitFor(() => expect(dayLines().map((l) => [l.setCount, l.warmupSets ?? null])).toEqual([[5, null]]));
    expect(screen.queryByText(hint)).not.toBeInTheDocument();
  });

  it("an exercise keeps one working set: its W tag is off, with the reason", async () => {
    live([line("l1", "squat", 0, { setCount: 1, reps: 5, load: "75%", loadKind: "percent" })]);
    await ready();
    expect(chip(1)).toBeDisabled();
    expect(chip(1).closest("label")).toHaveAttribute("title", "An exercise keeps one working set");
  });

  it("a warm-up row is removed with its ×, which only lowers the count", async () => {
    withWarmups();
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Remove Squat set 1" }));
    await waitFor(() => expect(dayLines().map((l) => [l.setCount, l.warmupSets ?? null])).toEqual([[3, 1]]));
    await waitFor(() => expect(screen.queryByRole("row", { name: /set 5/ })).not.toBeInTheDocument());
  });

  it("+ Set adds a working row after the last one, copying it whole but not the warm-up tag", async () => {
    live([line("l1", "squat", 0, { setCount: 2, reps: 3, load: "75% @8", loadKind: "capped", restSeconds: 180, notes: "belt", warmupSets: 1 })]);
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "Add set to Squat" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Squat set 4 reps" })).toBeInTheDocument());
    expect(chip(4)).not.toBeChecked();
    expect(chip(1)).toBeChecked();
    expect(["reps", "load", "RPE", "rest", "note"].map((c) => (screen.getByRole("textbox", { name: `Squat set 4 ${c}` }) as HTMLInputElement).value)).toEqual([
      "3", "75%", "8", "3:00", "belt",
    ]);
    expect(dayLines().map((l) => [l.setCount, l.warmupSets ?? null])).toEqual([[3, 1]]);
  });

  it("tabs to the tag and flips it with Space, keeping the keyboard on the moved row", async () => {
    live([line("l1", "squat", 0, { setCount: 2, reps: 5, load: "75%", loadKind: "percent" })]);
    const user = userEvent.setup();
    await ready();
    chip(2).focus();
    await user.keyboard(" ");
    await waitFor(() => expect(chip(1)).toBeChecked());
    await waitFor(() => expect(chip(1)).toHaveFocus());
  });
});

describe("the Add exercise field can always be left", () => {
  const field = (day: HTMLElement) => within(day).getByRole("combobox", { name: "Add exercise to Squat day" });

  it("closes the list and clears the field on Escape, keeping the focus there", async () => {
    const user = userEvent.setup();
    const day = await ready();
    await user.type(field(day), "ben");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(field(day)).toHaveValue("");
    expect(field(day)).toHaveFocus();
    expect(store.send).not.toHaveBeenCalled();
  });

  it("closes on a click outside it, and writes nothing", async () => {
    const user = userEvent.setup();
    const day = await ready();
    await user.click(field(day));
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    await user.click(within(day).getByRole("textbox", { name: "Squat day note" }));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(store.send).not.toHaveBeenCalled();
  });

  it("closes from the x inside the field, labelled for what it does", async () => {
    const user = userEvent.setup();
    const day = await ready();
    expect(within(day).queryByRole("button", { name: "Close exercise search" })).not.toBeInTheDocument();
    await user.type(field(day), "ben");
    await user.click(within(day).getByRole("button", { name: "Close exercise search" }));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(field(day)).toHaveValue("");
    expect(store.send).not.toHaveBeenCalled();
  });

  it("still adds the exercise when an option is clicked", async () => {
    const user = userEvent.setup();
    const day = await ready();
    await user.type(field(day), "bench");
    await user.click(await screen.findByRole("option", { name: "Bench Press" }));
    await waitFor(() =>
      expect(store.send).toHaveBeenCalledWith({ op: "addPrescription", dayId: "d1", exerciseId: "bench", setCount: 1 }),
    );
  });

  it("lets Tab move on and takes the list with it", async () => {
    const user = userEvent.setup();
    const day = await ready();
    await user.click(field(day));
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    await user.tab();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(field(day)).not.toHaveFocus();
  });
});
