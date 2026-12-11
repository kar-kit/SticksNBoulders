import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Switch } from "./switch";

function Harness({ initial = false, disabled = false }: { initial?: boolean; disabled?: boolean }) {
  const [on, setOn] = useState(initial);
  return <Switch aria-label="Weekly summary" checked={on} disabled={disabled} onChange={() => setOn((v) => !v)} />;
}

describe("the switch", () => {
  it("is a real switch with its state exposed", async () => {
    render(<Harness />);
    const toggle = screen.getByRole("switch", { name: "Weekly summary" });
    expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  it("toggles from the keyboard", async () => {
    render(<Harness />);
    await userEvent.tab();
    expect(screen.getByRole("switch")).toHaveFocus();
    await userEvent.keyboard(" ");
    expect(screen.getByRole("switch")).toBeChecked();
  });

  it("does nothing when disabled", async () => {
    render(<Harness disabled />);
    await userEvent.click(screen.getByRole("switch"));
    expect(screen.getByRole("switch")).not.toBeChecked();
  });

  it("has a 44px-high, 60px-wide hit area and moves its knob by translate, behind the athlete gate", () => {
    const { container } = render(<Harness initial />);
    const area = container.firstElementChild as HTMLElement;
    expect(area).toHaveClass("h-11", "w-[60px]");
    const knob = container.querySelector("span[aria-hidden] > span") as HTMLElement;
    expect(knob.className).toContain("translate-x-[18px]");
    expect(knob.className).toContain("athlete:transition-[translate,scale,background-color]");
    expect(knob.className).toContain("athlete:duration-150");
  });
});
