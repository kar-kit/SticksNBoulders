import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SetRow } from "./set-row";
import type { LoggableSet } from "@/lib/logging/set";

/**
 * Follow-ups to Kenny's review of PR #195 (logger-rows-fixes), at the row.
 */

const set = (over: Partial<LoggableSet> = {}): LoggableSet =>
  ({ clientSetId: "s1", loadKg: 142.5, reps: 5, rpe: null, isWarmup: false, ...over }) as LoggableSet;

describe("a tap on the percentage under the set number", () => {
  const setup = (state: "active" | "planned" | "logged" = "planned", extra: Record<string, unknown> = {}) => {
    const onToggleWarmup = vi.fn();
    const onSelect = vi.fn();
    render(
      <SetRow
        index={2}
        set={set()}
        state={state}
        onToggleWarmup={onToggleWarmup}
        onSelect={onSelect}
        percent={{ percent: 75, basis: "training max" }}
        {...extra}
      />,
    );
    const row = screen.getByRole("group", { name: "Set 2" });
    return { row, onToggleWarmup, onSelect, label: within(row).getByText("75%") };
  };

  it("does not flip the set to a warm-up", async () => {
    const user = userEvent.setup();
    const { label, onToggleWarmup } = setup();
    await user.click(label);
    expect(onToggleWarmup).not.toHaveBeenCalled();
  });

  it("does not let the tap reach the set-number button by being click-through", () => {
    // In a browser pointer-events-none sends the tap to whatever is under the
    // label, which is the set-number button. jsdom has no hit-testing, so the
    // class is what this holds: the label must take the tap itself.
    const { label } = setup();
    expect(label.parentElement!.className).not.toContain("pointer-events-none");
  });

  it("still flips it when the tap is on the set number", async () => {
    const user = userEvent.setup();
    const { row, onToggleWarmup } = setup();
    await user.click(within(row).getByRole("button", { name: "Set 2: mark as warm-up" }));
    expect(onToggleWarmup).toHaveBeenCalledTimes(1);
  });

  it("does not open a logged row's actions either, and the number still does its own job", async () => {
    const user = userEvent.setup();
    const { row, label, onSelect, onToggleWarmup } = setup("logged");
    await user.click(label);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onToggleWarmup).not.toHaveBeenCalled();
    await user.click(within(row).getByRole("button", { name: "Set 2: mark as warm-up" }));
    expect(onToggleWarmup).toHaveBeenCalledTimes(1);
  });

  it("adds nothing to the row: still one number button, no button for the label", () => {
    const { row } = setup();
    const buttons = within(row).getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    expect(buttons.filter((name) => /warm-up/.test(name ?? ""))).toHaveLength(1);
    expect(buttons.filter((name) => /75/.test(name ?? ""))).toHaveLength(0);
  });
});

describe("the weight cell on a row still to do, at the smallest widths", () => {
  // Measured in Chromium at 360px with the real fonts (see the PR): the 1fr
  // column is 74px, "142.5" at 24px semibold is 62.8px, so the cell's 2 x 10px
  // padding made the track grow and pushed the confirm square 1.8px through
  // the row's border. jsdom cannot measure, so this holds the rule that fixed it.
  it("drops its right padding under 370px so a 5-character load fits the column", () => {
    render(<SetRow index={1} set={set()} state="active" />);
    const cell = screen.getByRole("button", { name: "Set 1 weight in kilograms" });
    expect(cell.className).toContain("max-[370px]:pl-2");
    expect(cell.className).toContain("max-[370px]:pr-0");
    expect(cell).toHaveTextContent("142.5");
  });

  it("shows a pounds value in full", () => {
    render(<SetRow index={1} set={set({ loadKg: 144 })} state="planned" unit="lb" />);
    expect(screen.getByRole("button", { name: "Set 1 weight in pounds" })).toHaveTextContent("317.5");
  });

  it("leaves a logged row's cell alone: it has room, and it is not the one that overflowed", () => {
    render(<SetRow index={1} set={set()} state="logged" />);
    expect(screen.getByLabelText("Set 1 weight in kilograms").className).not.toContain("max-[370px]");
  });
});
