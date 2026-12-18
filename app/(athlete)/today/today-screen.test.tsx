import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TodayScreen } from "./today-screen";
import type { SessionRecord } from "@/lib/logging/session";
import type { Prescription } from "@/lib/programming/program";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const training = vi.hoisted(() => ({
  value: {} as ReturnType<typeof import("@/lib/logging/session-context").useTrainingSessions>,
}));
vi.mock("@/lib/logging/session-context", () => ({
  useTrainingSessions: () => training.value,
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
    remember: vi.fn(),
    reload: vi.fn(),
  }),
}));

type Prescribed = ReturnType<typeof import("@/lib/programming/use-prescribed").usePrescribedToday>;
const NONE: Prescribed = { status: "none", day: null, maxes: { entries: [], estimated: new Map() } };
// The athlete's unit. Kilos unless a test says otherwise.
const units = vi.hoisted(() => ({ unit: "kg" as "kg" | "lb" }));
vi.mock("@/lib/profile/units-context", () => ({
  useUnits: () => ({ unit: units.unit, setUnit: vi.fn() }),
}));

const prescribed = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/lib/programming/use-prescribed", () => ({
  usePrescribedToday: () => prescribed.value,
}));

// The stats section, the chip and the sheet have their own tests (components/home, components/shell).
const stats = vi.hoisted(() => ({
  value: {
    maxes: { status: "ready", rows: [] },
    bodyweight: { status: "ready", rows: [] },
    addWeighIn: () => {},
  } as unknown,
}));
vi.mock("@/components/home/use-home-stats", () => ({ useHomeStats: () => stats.value }));
vi.mock("@/components/home/home-stats", () => ({ HomeStats: () => <div data-testid="home-stats" /> }));
vi.mock("@/components/shell/coach-mode-chip", () => ({ CoachModeChip: () => <a href="/coach/roster">Coach mode</a> }));

// The best-lifts card is tested on its own (components/onboarding/stats-card.test.tsx).
vi.mock("@/components/onboarding/stats-card", () => ({ StatsCard: () => null }));

// F31. The call-in row is tested on its own (components/sick/call-in-sick.test.tsx);
// here it is only a hook that answers "nothing".
vi.mock("@/lib/sick/use-my-sick", () => ({
  useMySick: () => ({ spells: [], known: true, pending: false, callIn: vi.fn(), end: vi.fn() }),
}));

const badge = vi.hoisted(() => ({ hasCoach: null as boolean | null, unread: 0 }));
vi.mock("@/lib/review/feedback-context", () => ({
  useFeedbackBadge: () => badge,
}));

const session = (overrides: Partial<SessionRecord> = {}): SessionRecord => ({
  id: "s1",
  clientSessionId: "c1",
  startedAt: new Date("2026-09-14T09:00:00Z"),
  finishedAt: null,
  setCount: 0,
  tonnageKg: 0,
  ...overrides,
});

function setup(overrides: Partial<typeof training.value> = {}) {
  const start = vi.fn(async () => session());
  training.value = {
    state: { status: "ready", sessions: [] },
    active: null,
    lastFinished: null,
    start,
    finish: vi.fn(),
    reload: vi.fn(),
    ...overrides,
  } as typeof training.value;
  render(<TodayScreen />);
  return { start, user: userEvent.setup() };
}

beforeEach(() => {
  vi.clearAllMocks();
  units.unit = "kg";
  prescribed.value = NONE;
  stats.value = { maxes: { status: "ready", rows: [] }, bodyweight: { status: "ready", rows: [] }, addWeighIn: () => {} };
  badge.hasCoach = null;
  badge.unread = 0;
});

describe("Today, with no program", () => {
  it("says what day it is and that nothing is prescribed", () => {
    setup();
    expect(screen.getByText("Nothing prescribed today.")).toBeInTheDocument();
  });

  it("offers to start on an entirely empty account", () => {
    // Ruairi's first morning. An empty screen that looks broken makes the beta
    // look broken.
    setup();
    expect(screen.getByText("No sessions logged yet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start a session" })).toBeInTheDocument();
  });

  it("names the last session once there is one", () => {
    setup({ lastFinished: session({ startedAt: new Date("2026-09-10T09:00:00Z"), finishedAt: new Date() }) });
    expect(screen.getByText("Last session: Thu")).toBeInTheDocument();
  });

  it("carries no streaks, badges or encouragement", () => {
    // The audience is competitive powerlifters with a coach. The coach supplies
    // the motivation.
    setup({ lastFinished: session({ finishedAt: new Date() }) });
    expect(screen.queryByText(/streak|keep it up|well done|nice work|day in a row/i)).not.toBeInTheDocument();
  });
});

describe("the My program entry", () => {
  it("is absent without a coach, and not shown while that is still unknown", () => {
    badge.hasCoach = false;
    setup();
    expect(screen.queryByRole("link", { name: /My program/ })).not.toBeInTheDocument();
  });

  it("links to the program when a coach is linked", () => {
    badge.hasCoach = true;
    setup();
    expect(screen.getByRole("link", { name: /My program/ })).toHaveAttribute("href", "/today/program");
  });
});

describe("starting and resuming", () => {
  it("starts a session and goes to the logger", async () => {
    const { user, start } = setup();
    await user.click(screen.getByRole("button", { name: "Start a session" }));

    expect(start).toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith("/log");
  });

  it("offers Resume when one is already running", () => {
    setup({ active: session() });
    expect(screen.getByRole("button", { name: "Resume session" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start a session" })).not.toBeInTheDocument();
  });

  it("shows how long the running session has been going", () => {
    setup({ active: session({ startedAt: new Date(Date.now() - 47 * 60_000 - 12_000) }) });
    expect(screen.getByText(/Session running · 0:47:1\d/)).toBeInTheDocument();
  });

  it("says nothing was lost when a start fails, and leaves the button ready", async () => {
    const start = vi.fn(async () => {
      throw new Error("no signal");
    });
    const { user } = setup({ start: start as never });
    await user.click(screen.getByRole("button", { name: "Start a session" }));

    expect(await screen.findByText(/Nothing was lost/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start a session" })).toBeEnabled();
    expect(push).not.toHaveBeenCalled();
  });
});

describe("Today, with a prescribed day", () => {
  const line = (over: Partial<Prescription>): Prescription => ({
    id: "l",
    exerciseId: "squat",
    position: 0,
    setCount: 1,
    load: null,
    loadKind: null,
    programId: "p1",
    weekId: "w1",
    dayId: "d1",
    reps: 5,
    repMax: null,
    restSeconds: null,
    notes: null,
    updatedAt: "2026-09-20T00:00:00Z",
    ...over,
  });

  const ready = (): Prescribed => ({
    status: "ready",
    day: {
      program: {
        id: "p1",
        coachId: "ruairi",
        athleteId: "joey",
        name: "Block 1",
        status: "published",
        startOn: null,
        notes: null,
        templateId: null,
        createdAt: "",
        updatedAt: "",
      },
      week: { id: "w1", programId: "p1", blockId: "b1", position: 0, label: null, status: "published", notes: null },
      day: {
        id: "d1",
        programId: "p1",
        blockId: "b1",
        weekId: "w1",
        position: 0,
        label: "Week 1 · Day 1",
        scheduledOn: "2026-09-27",
        notes: "Keep the top set honest.",
      },
      prescriptions: [
        line({ id: "l1", exerciseId: "squat", position: 0, setCount: 1, load: "@8", loadKind: "rpe" }),
        line({ id: "l2", exerciseId: "bench", position: 1, setCount: 4, reps: 6, load: "72.5% @8", loadKind: "capped" }),
      ],
    },
    maxes: {
      entries: [
        {
          id: "m1",
          exerciseId: "bench",
          kind: "training",
          valueKg: 120,
          effectiveFrom: "2026-09-01T00:00:00Z",
          recordedBy: "ruairi",
        },
      ],
      estimated: new Map(),
    },
  });

  it("names the day and previews every exercise with its lines", () => {
    prescribed.value = ready();
    setup();
    expect(screen.getByText("Week 1 · Day 1")).toBeInTheDocument();
    expect(screen.queryByText("Nothing prescribed today.")).not.toBeInTheDocument();
    expect(screen.getByText("Squat")).toBeInTheDocument();
    expect(screen.getByText("1 × 5 · RPE 8")).toBeInTheDocument();
  });

  it("turns a percentage into kilos against the training max, rounded down", () => {
    // 72.5% of 120 is 87 -- rounded down to 85, never up to 87.5.
    prescribed.value = ready();
    setup();
    expect(screen.getByText("4 × 6 · 85 kg (72.5%), stop at RPE 8")).toBeInTheDocument();
  });

  it("turns it into pounds on pound plates for an athlete who reads them", () => {
    // 72.5% of 120 kg is 87 kg, or 191.8 lb: 190 on pound plates.
    units.unit = "lb";
    prescribed.value = ready();
    setup();
    expect(screen.getByText("4 × 6 · 190 lb (72.5%), stop at RPE 8")).toBeInTheDocument();
  });

  it("shows kilos for a bare percentage when the athlete has only an e1RM, and says it is the e1RM", () => {
    // Joey, 18 Dec 2026: no max rows at all, so "75%" showed no kilos. 75% of
    // the best e1RM, 161 kg, is 120.75, floored to 120.
    const state = ready() as Extract<Prescribed, { status: "ready" }>;
    state.day.prescriptions.push(line({ id: "l4", exerciseId: "squat", position: 2, setCount: 3, load: "75%", loadKind: "percent" }));
    state.maxes = {
      entries: [],
      estimated: new Map([["squat", { valueKg: 161, asOf: "2026-12-01T00:00:00Z" }]]),
    };
    prescribed.value = state;
    setup();
    expect(screen.getByText("3 × 5 · 120 kg (75%, e1RM 161)")).toBeInTheDocument();
  });

  it("still shows the percentage alone when there is no max of any kind", () => {
    const state = ready() as Extract<Prescribed, { status: "ready" }>;
    state.day.prescriptions.push(line({ id: "l4", exerciseId: "squat", position: 2, setCount: 3, load: "75%", loadKind: "percent" }));
    state.maxes = { entries: [], estimated: new Map() };
    prescribed.value = state;
    setup();
    expect(screen.getByText("3 × 5 · 75%")).toBeInTheDocument();
  });

  it("prices a line referencing another lift off that lift's max, and names it", () => {
    // docs/reference-lift.md: 70% of the bench's 120 is 84, rounded down to
    // 82.5 -- on a squat line here only because the fixture library is small.
    const state = ready() as Extract<Prescribed, { status: "ready" }>;
    state.day.prescriptions.push(
      line({ id: "l3", exerciseId: "squat", position: 2, setCount: 3, load: "70%", loadKind: "percent", referenceExerciseId: "bench" }),
    );
    prescribed.value = state;
    setup();
    expect(screen.getByText("3 × 5 · 82.5 kg (70% of Bench Press)")).toBeInTheDocument();
  });

  it("shows the coach's note for the day under the card", () => {
    prescribed.value = ready();
    setup();
    expect(screen.getByLabelText("Coach's note")).toHaveTextContent("Keep the top set honest.");
  });

  it("starts the prescribed session linked to its day", async () => {
    prescribed.value = ready();
    const { user, start } = setup();
    await user.click(screen.getByRole("button", { name: "Start today's session" }));
    expect(start).toHaveBeenCalledWith({ programDayId: "d1" });
    expect(push).toHaveBeenCalledWith("/log");
  });

  it("keeps free logging one tap away", async () => {
    prescribed.value = ready();
    const { user, start } = setup();
    await user.click(screen.getByRole("button", { name: "Log something else" }));
    expect(start).toHaveBeenCalledWith(undefined);
  });

  it("offers Resume over the prescribed day when a session is already running", () => {
    prescribed.value = ready();
    setup({ active: session() });
    expect(screen.getByRole("button", { name: "Resume session" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start today's session" })).not.toBeInTheDocument();
  });
});

describe("Today, the way into Coach Feedback", () => {
  it("is absent for an athlete training solo", () => {
    badge.hasCoach = false;
    setup();
    expect(screen.queryByRole("link", { name: /Coach feedback/ })).not.toBeInTheDocument();
  });

  it("waits rather than flickering in before the link is known", () => {
    setup();
    expect(screen.queryByRole("link", { name: /Coach feedback/ })).not.toBeInTheDocument();
  });

  it("is there once they have a coach, quiet when nothing is new", () => {
    badge.hasCoach = true;
    setup();
    const link = screen.getByRole("link", { name: /Coach feedback/ });
    expect(link).toHaveAttribute("href", "/today/feedback");
    expect(link).toHaveTextContent("Nothing new");
  });

  it("says how much is new", () => {
    badge.hasCoach = true;
    badge.unread = 3;
    setup();
    expect(screen.getByRole("link", { name: /Coach feedback/ })).toHaveTextContent("3 new");
  });
});

describe("Home layout", () => {
  it("no longer offers Mark days as not training; it lives on Me", () => {
    badge.hasCoach = true;
    setup();
    expect(screen.queryByRole("button", { name: /not training/i })).not.toBeInTheDocument();
  });

  it("puts the date and the Coach mode chip in one header row, then the stats", () => {
    setup();
    const heading = screen.getByRole("heading", { level: 1 });
    const chip = screen.getByRole("link", { name: "Coach mode" });
    expect(heading.parentElement).toBe(chip.parentElement);
    expect(heading.compareDocumentPosition(screen.getByTestId("home-stats")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps Start in a sticky bar after the content, so nothing hides behind it", () => {
    prescribed.value = NONE;
    setup();
    const start = screen.getByRole("button", { name: "Start a session" });
    const bar = start.parentElement as HTMLElement;
    expect(bar.className).toMatch(/sticky/);
    expect(bar.className).toMatch(/bg-background/);
    expect(screen.getByText("Nothing prescribed today.").compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows skeletons, not a spinner, while the session and stats load", () => {
    prescribed.value = { status: "loading", day: null, maxes: { entries: [], estimated: new Map() } };
    stats.value = { ...(stats.value as object), bodyweight: { status: "loading" } };
    setup();
    expect(document.querySelectorAll("[aria-busy]").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("Nothing prescribed today.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start a session" })).toBeDisabled();
  });
});

describe("the tile row", () => {
  const tiles = () => screen.getByRole("button", { name: /Bodyweight/ }).parentElement as HTMLElement;

  it("is the Bodyweight tile alone for an athlete training solo", () => {
    badge.hasCoach = false;
    setup();
    expect(tiles().children).toHaveLength(1);
    expect(tiles().style.gridTemplateColumns).toBe("repeat(1, minmax(0, 1fr))");
  });

  it("is three equal tiles with a coach, in order", () => {
    badge.hasCoach = true;
    setup();
    expect(tiles().children).toHaveLength(3);
    expect(tiles().style.gridTemplateColumns).toBe("repeat(3, minmax(0, 1fr))");
    expect(tiles().children[0]).toHaveTextContent("My program");
    expect(tiles().children[1]).toHaveTextContent("Coach feedback");
  });

  it("keeps Coach feedback for unread from a coach who has since been unlinked, without My program", () => {
    badge.hasCoach = false;
    badge.unread = 2;
    setup();
    expect(screen.getByRole("link", { name: /Coach feedback/ })).toHaveTextContent("2 new");
    expect(screen.queryByRole("link", { name: /My program/ })).not.toBeInTheDocument();
  });

  it("shows the last weigh-in on the Bodyweight tile, or asks for one", () => {
    setup();
    expect(screen.getByRole("button", { name: /Bodyweight/ })).toHaveTextContent("Log today");
  });
});
