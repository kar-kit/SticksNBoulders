import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ExerciseBlock, type LoggedSet, type PlannedSet } from "./exercise-block";
import { RpeSheet } from "./rpe-sheet";
import { SetRow } from "./set-row";

/**
 * The logger's set rows carry the prescription (Order 22): the RPE as a dashed
 * target in an otherwise empty cell, and the prescribed percentage as a small
 * label under the set number. Presentational checks; the screen's own tests
 * cover what a tick logs.
 */

const planned = (id: string, over: Partial<PlannedSet> = {}): PlannedSet => ({
  clientSetId: id,
  loadKg: 95,
  reps: 1,
  rpe: null,
  isWarmup: false,
  ...over,
});

const joeys = (rpe: boolean): PlannedSet[] => [
  planned("r1", { loadKg: 95, videoRequired: true, prescribedPercent: { percent: 60, basis: "training max" }, ...(rpe ? { targetRpe: 6 } : {}) }),
  planned("r2", { loadKg: 127.5, videoRequired: true, prescribedPercent: { percent: 80, basis: "training max" }, ...(rpe ? { targetRpe: 8 } : {}) }),
  planned("r3", { loadKg: 150, videoRequired: true, prescribedPercent: { percent: 95, basis: "training max" }, ...(rpe ? { targetRpe: 9.5 } : {}) }),
];

const rpeCell = (n: number) => screen.getByRole("button", { name: `Set ${n} RPE` });

describe("a block of three 1-rep sets at 60%, 80% and 95% with RPE 6, 8 and 9.5", () => {
  beforeEach(() => {
    render(<ExerciseBlock name="Squat" sets={[]} planned={joeys(true)} target={null} />);
  });

  it("shows each load, one rep, and the RPE as a dashed target", () => {
    const expected = [
      ["95", "6"],
      ["127.5", "8"],
      ["150", "9.5"],
    ];
    expected.forEach(([kg, rpe], at) => {
      const n = at + 1;
      expect(screen.getByRole("button", { name: `Set ${n} weight in kilograms` })).toHaveTextContent(kg);
      expect(screen.getByRole("button", { name: `Set ${n} reps` })).toHaveTextContent("1");
      expect(rpeCell(n)).toHaveTextContent(rpe);
      expect(rpeCell(n)).toHaveAttribute("data-target");
      expect(rpeCell(n).className).toContain("border-dashed");
      expect(rpeCell(n).className).toContain("text-accent-fill");
    });
  });

  it("describes the target as prescribed and not logged, without renaming the cell", () => {
    // The name stays "Set 1 RPE" so the cell is found the same way as before.
    expect(rpeCell(1)).toHaveAccessibleDescription("Prescribed 6, not logged");
    expect(rpeCell(3)).toHaveAccessibleDescription("Prescribed 9.5, not logged");
  });

  it("labels each row with its percentage under the set number, in words for a screen reader", () => {
    const first = screen.getByRole("group", { name: "Set 1" });
    expect(within(first).getByText("60%")).toBeInTheDocument();
    expect(within(first).getByText("60 percent of training max")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Set 2" })).getByText("80%")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Set 3" })).getByText("95 percent of training max")).toBeInTheDocument();
  });

  it("keeps the label out of the tab order and the tap: it is information, not a control", () => {
    const first = screen.getByRole("group", { name: "Set 1" });
    const label = within(first).getByText("60%").parentElement!;
    // Not pointer-events-none any more: that sent a tap through to the set-number button under it.
    expect(label.className).not.toContain("pointer-events-none");
    expect(label.querySelector("button, a, input, [tabindex]")).toBeNull();
    expect(within(first).queryByRole("button", { name: /60/ })).toBeNull();
    // The visible text is hidden from a screen reader, which hears the sentence instead.
    expect(within(first).getByText("60%")).toHaveAttribute("aria-hidden", "true");
  });

  it("keeps the camera badge on each row", () => {
    expect(screen.getAllByRole("img", { name: /your coach asked for a video/ })).toHaveLength(3);
  });

  it("has no text block above the rows", () => {
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("holds the gutter at 30px and leaves the weight a column that can show 127.5 in full", () => {
    const style = screen.getByRole("group", { name: "Set 2" }).getAttribute("style") ?? "";
    expect(style).toContain("grid-template-columns: 30px 1fr 58px 58px");
    expect(screen.getByRole("button", { name: "Set 2 weight in kilograms" })).toHaveTextContent("127.5");
  });
});

describe("the same block with no RPEs", () => {
  it("leaves the RPE cells empty and still shows the percentages", () => {
    render(<ExerciseBlock name="Squat" sets={[]} planned={joeys(false)} />);
    for (const n of [1, 2, 3]) {
      expect(rpeCell(n)).toHaveTextContent("RPE");
      expect(rpeCell(n)).not.toHaveAttribute("data-target");
      expect(rpeCell(n)).not.toHaveAccessibleDescription(/Prescribed/);
    }
    expect(screen.getByText("60%")).toBeInTheDocument();
    expect(screen.getByText("80%")).toBeInTheDocument();
    expect(screen.getByText("95%")).toBeInTheDocument();
  });
});

describe("rows the target does not apply to", () => {
  it("shows no percentage label on a row whose load is not a percentage", () => {
    render(<ExerciseBlock name="Squat" sets={[]} planned={[planned("r1", { loadKg: 100 })]} />);
    const row = screen.getByRole("group", { name: "Set 1" });
    expect(within(row).queryByText(/%/)).toBeNull();
    expect(within(row).queryByText(/percent/)).toBeNull();
  });

  it("shows an RPE target with no percentage on an RPE-only row", () => {
    render(<ExerciseBlock name="Squat" sets={[]} planned={[planned("r1", { loadKg: null, targetRpe: 8 })]} />);
    expect(rpeCell(1)).toHaveTextContent("8");
    expect(rpeCell(1)).toHaveAttribute("data-target");
    expect(within(screen.getByRole("group", { name: "Set 1" })).queryByText(/%/)).toBeNull();
  });

  it("shows neither on a warm-up, which is never asked for an RPE", () => {
    render(
      <ExerciseBlock
        name="Squat"
        sets={[]}
        planned={[planned("w", { isWarmup: true, targetRpe: 8, prescribedPercent: { percent: 60, basis: "training max" } })]}
      />,
    );
    const row = screen.getByRole("group", { name: "Warm-up set" });
    expect(within(row).queryByText(/%/)).toBeNull();
    // The cell is inert on a warm-up: a dash, not a target and not a button.
    const cell = within(row).getByLabelText("Warm-up set RPE");
    expect(cell).toHaveTextContent("—");
    expect(cell).not.toHaveAttribute("data-target");
  });

  it("shows the target as a plain value once an RPE is logged on the row", () => {
    render(<ExerciseBlock name="Squat" sets={[]} planned={[planned("r1", { rpe: 7, targetRpe: 6 })]} />);
    expect(rpeCell(1)).toHaveTextContent("7");
    expect(rpeCell(1)).not.toHaveAttribute("data-target");
    expect(rpeCell(1).className).not.toContain("border-dashed");
    expect(rpeCell(1).className).toContain("text-foreground");
  });

  it("keeps a logged set's percentage under its number, and never shows a target on it", () => {
    const logged: LoggedSet = {
      clientSetId: "l1",
      loadKg: 95,
      reps: 1,
      rpe: null,
      isWarmup: false,
      prescribedPercent: { percent: 60, basis: "training max" },
    };
    render(<ExerciseBlock name="Squat" sets={[logged]} planned={[]} />);
    const row = screen.getByRole("group", { name: "Set 1" });
    expect(within(row).getByText("60%")).toBeInTheDocument();
    expect(row).not.toHaveTextContent("RPE");
    expect(row.querySelector("[data-target]")).toBeNull();
  });
});

describe("a target cell on its own", () => {
  it("is still the cell the athlete taps to open the sheet", async () => {
    const onPressRpe = vi.fn();
    render(<SetRow index={1} set={planned("r1")} state="active" targetRpe={6} onPressRpe={onPressRpe} />);
    await userEvent.click(rpeCell(1));
    expect(onPressRpe).toHaveBeenCalledTimes(1);
  });

  it("never reads as a logged number to the confirm: the row's own rpe is still null", () => {
    // Confirm is enabled without an RPE, and nothing here changed that.
    render(<SetRow index={1} set={planned("r1")} state="active" targetRpe={6} />);
    expect(screen.getByRole("button", { name: "Log Set 1" })).toBeEnabled();
  });
});

describe("the RPE sheet with a prescribed value", () => {
  it("marks the prescribed chip and says so in the header, without selecting it", () => {
    render(<RpeSheet setIndex={1} value={null} prescribed={6} onSelect={vi.fn()} />);
    expect(screen.getByText("PRESCRIBED 6 · OPTIONAL")).toBeInTheDocument();
    const chip = screen.getByRole("button", { name: "6" });
    expect(chip).toHaveAccessibleDescription("Prescribed by your coach");
    expect(chip.className).toContain("border-dashed");
    expect(chip).toHaveAttribute("aria-pressed", "false");
    // No other chip is marked.
    expect(screen.getByRole("button", { name: "8" })).not.toHaveAccessibleDescription();
  });

  it("marks a half point and a last-row chip too", () => {
    const { rerender } = render(<RpeSheet setIndex={1} value={null} prescribed={9.5} onSelect={vi.fn()} />);
    expect(screen.getByRole("button", { name: "9.5" })).toHaveAccessibleDescription("Prescribed by your coach");
    rerender(<RpeSheet setIndex={1} value={null} prescribed={7.5} onSelect={vi.fn()} />);
    expect(screen.getByRole("button", { name: "7.5" })).toHaveAccessibleDescription("Prescribed by your coach");
  });

  it("commits on a single tap of any chip, the prescribed one included, exactly as before", async () => {
    const onSelect = vi.fn();
    render(<RpeSheet setIndex={1} value={null} prescribed={6} onSelect={onSelect} />);
    await userEvent.click(screen.getByRole("button", { name: "6" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(6);
    await userEvent.click(screen.getByRole("button", { name: "8" }));
    expect(onSelect).toHaveBeenLastCalledWith(8);
  });

  it("looks as it always did when nothing is prescribed", () => {
    render(<RpeSheet setIndex={1} value={null} onSelect={vi.fn()} />);
    expect(screen.getByText("OPTIONAL")).toBeInTheDocument();
    expect(screen.queryByText(/PRESCRIBED/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "6" }).className).not.toContain("border-dashed");
  });

  it("lets a chosen prescribed chip look chosen rather than dashed", () => {
    render(<RpeSheet setIndex={1} value={6} prescribed={6} onSelect={vi.fn()} />);
    const chip = screen.getByRole("button", { name: "6" });
    expect(chip).toHaveAttribute("aria-pressed", "true");
    expect(chip.className).toContain("bg-accent-fill");
    expect(chip.className).not.toContain("border-dashed");
  });
});
