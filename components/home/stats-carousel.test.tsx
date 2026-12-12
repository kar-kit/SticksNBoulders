import { act, fireEvent, render, screen } from "@testing-library/react";
import { ROTATE_MS, StatsCarousel, type CarouselSlide } from "./stats-carousel";

const reduced = vi.hoisted(() => ({ value: false }));

beforeEach(() => {
  vi.useFakeTimers();
  reduced.value = false;
  window.matchMedia = ((query: string) => ({
    matches: query.includes("reduced-motion") ? reduced.value : false,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => vi.useRealTimers());

const animated: boolean[][] = [];
const slides: CarouselSlide[] = [
  { key: "a", label: "best lifts", render: (animate) => (animated.push([animate]), <p>Slide A</p>) },
  { key: "b", label: "bodyweight", render: () => <p>Slide B</p> },
];

const activeDot = () => screen.getAllByRole("button").find((b) => b.getAttribute("aria-current") === "true");

describe("the stats carousel", () => {
  it("has a labelled pagination dot per slide", () => {
    render(<StatsCarousel slides={slides} />);
    expect(screen.getByRole("button", { name: "Show best lifts" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("button", { name: "Show bodyweight" })).toBeInTheDocument();
  });

  it("rotates every six seconds until the first touch, then stays put", () => {
    render(<StatsCarousel slides={slides} />);
    act(() => void vi.advanceTimersByTime(ROTATE_MS));
    expect(activeDot()).toHaveAccessibleName("Show bodyweight");
    act(() => void vi.advanceTimersByTime(ROTATE_MS));
    expect(activeDot()).toHaveAccessibleName("Show best lifts");

    fireEvent.click(screen.getByRole("button", { name: "Show best lifts" }));
    act(() => void vi.advanceTimersByTime(ROTATE_MS * 3));
    expect(activeDot()).toHaveAccessibleName("Show best lifts");
  });

  it("never rotates under reduced motion", () => {
    reduced.value = true;
    render(<StatsCarousel slides={slides} />);
    act(() => void vi.advanceTimersByTime(ROTATE_MS * 3));
    expect(activeDot()).toHaveAccessibleName("Show best lifts");
  });

  it("takes a tap on a dot to the slide, and hides the other slide from assistive technology", () => {
    render(<StatsCarousel slides={slides} />);
    expect(screen.getByText("Slide B").parentElement).toHaveAttribute("aria-hidden", "true");
    fireEvent.click(screen.getByRole("button", { name: "Show bodyweight" }));
    expect(screen.getByText("Slide B").parentElement).toHaveAttribute("aria-hidden", "false");
    expect(screen.getByText("Slide A").parentElement).toHaveAttribute("aria-hidden", "true");
  });

  it("draws a slide only once it has been seen", () => {
    const seen: Record<string, boolean> = {};
    const tracked: CarouselSlide[] = ["a", "b"].map((key) => ({
      key,
      label: key,
      render: (animate) => ((seen[key] = animate), <p>{key}</p>),
    }));
    render(<StatsCarousel slides={tracked} />);
    expect(seen).toEqual({ a: true, b: false });
    act(() => void vi.advanceTimersByTime(ROTATE_MS));
    expect(seen.b).toBe(true);
  });

  it("with a single slide has no dots and does not rotate", () => {
    render(<StatsCarousel slides={slides.slice(0, 1)} />);
    expect(screen.queryByRole("group", { name: "Stats slides" })).not.toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(ROTATE_MS * 2));
    expect(screen.getByText("Slide A")).toBeInTheDocument();
  });
});
