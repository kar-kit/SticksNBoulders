import { render, screen } from "@testing-library/react";
import type { Exercise } from "@/lib/exercises/match";
import type { EstimatedWeek, ReferenceMaxEntry } from "@/lib/strength/reference-max";
import { HomeStats } from "./home-stats";
import type { HomeStats as HomeStatsData } from "./use-home-stats";

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("reduced-motion"),
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});

const exercise = (id: string, normalisedName: string): Exercise =>
  ({ id, name: normalisedName, normalisedName, isGlobal: true }) as Exercise;
const library = [exercise("sq", "squat"), exercise("bp", "bench press"), exercise("dl", "deadlift")];

const weeks = (...values: number[]): EstimatedWeek[] =>
  values.map((valueKg, i) => ({ exerciseId: "sq", weekStart: `2026-0${1 + i}-05T00:00:00.000Z`, valueKg }));

const tested: ReferenceMaxEntry = {
  id: "t1",
  exerciseId: "sq",
  kind: "tested",
  valueKg: 180,
  effectiveFrom: "2026-02-01T00:00:00Z",
  recordedBy: "joey",
};

const stats = (over: Partial<HomeStatsData> = {}): HomeStatsData => ({
  maxes: { status: "ready", rows: [] },
  estimates: { status: "ready", rows: [] },
  bodyweight: { status: "ready", rows: [] },
  addWeighIn: () => {},
  ...over,
});

const show = (data: HomeStatsData, unit: "kg" | "lb" = "kg") =>
  render(<HomeStats stats={data} exercises={library} libraryLoading={false} unit={unit} />);

describe("the Home best-lifts card", () => {
  it("draws the e1RM history for an athlete with logged sets and no tested max", () => {
    show(stats({ estimates: { status: "ready", rows: weeks(150, 160, 175) } }));
    expect(screen.queryByText(/No best lifts yet/)).toBeNull();
    expect(screen.queryByText(/Nothing to graph yet/)).toBeNull();
    expect(screen.getByRole("img", { name: /Best squat, bench and deadlift over time\. .*Squat e1RM 175 kilograms/ })).toBeInTheDocument();
    expect(screen.getByText("e1RM 175 kg")).toBeInTheDocument();
  });

  it("shows the proven max as its own figure beside the e1RM", () => {
    show(stats({ maxes: { status: "ready", rows: [tested] }, estimates: { status: "ready", rows: weeks(150, 160, 175) } }));
    expect(screen.getByText("e1RM 175 kg")).toBeInTheDocument();
    expect(screen.getByText("Tested 180 kg")).toBeInTheDocument();
  });

  it("still shows a tested-only athlete the card it showed before", () => {
    show(stats({ maxes: { status: "ready", rows: [tested] } }));
    expect(screen.queryByText(/No best lifts yet/)).toBeNull();
    expect(screen.getByText("Tested 180 kg")).toBeInTheDocument();
    expect(screen.queryByText(/e1RM \d/)).toBeNull();
  });

  it("reads in pounds for a pound athlete", () => {
    show(stats({ estimates: { status: "ready", rows: weeks(100) } }), "lb");
    expect(screen.getByText("e1RM 220.5 lb")).toBeInTheDocument();
  });

  it("says there is nothing yet only when there is no e1RM history and no tested entry on any lift", () => {
    show(stats());
    expect(screen.getByText(/Nothing to graph yet/)).toBeInTheDocument();
  });

  it("keeps the slide's own empty message when only the weigh-ins have data", () => {
    const entry = { id: "b", athleteId: "joey", weightKg: 82, measuredOn: "2026-12-10", recordedAt: "" };
    show(stats({ bodyweight: { status: "ready", rows: [entry] } }));
    expect(screen.getByText(/No best lifts yet/)).toBeInTheDocument();
  });

  it("waits for the rollup read before choosing between the graph and the empty state", () => {
    const { container } = show(stats({ estimates: { status: "loading" } }));
    expect(container.querySelector("[aria-busy]")).not.toBeNull();
    expect(screen.queryByText(/Nothing to graph yet/)).toBeNull();
  });

  it("says a failed rollup read failed instead of claiming there are no best lifts", () => {
    show(stats({ estimates: { status: "failed" } }));
    expect(screen.queryByText(/No best lifts yet/)).toBeNull();
    expect(screen.queryByText(/Nothing to graph yet/)).toBeNull();
    expect(screen.getByText(/Couldn.t load this just now/)).toBeInTheDocument();
  });

  it("still draws the tested maxes when only the rollup read failed", () => {
    show(stats({ maxes: { status: "ready", rows: [tested] }, estimates: { status: "failed" } }));
    expect(screen.getByText("Tested 180 kg")).toBeInTheDocument();
  });
});
