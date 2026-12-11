import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CallInSick } from "./call-in-sick";

/**
 * Me's version of the call-in row (UI build brief 2026-12-11): the same
 * component moved from Home, drawn as an icon-led settings row. What it does
 * is covered in call-in-sick.test.tsx and the health gate on its note in
 * call-in-sick-health.test.tsx; this pins the row's own shape.
 */

const mine = vi.hoisted(() => ({
  value: { spells: [] as unknown[], known: true, pending: false, callIn: vi.fn(), end: vi.fn() },
}));
vi.mock("@/lib/sick/use-my-sick", () => ({ useMySick: () => mine.value }));

beforeEach(() => {
  mine.value = { spells: [], known: true, pending: false, callIn: vi.fn(async () => {}), end: vi.fn(async () => {}) };
});

describe("the call-in row on Me", () => {
  it("is a 52px icon row that opens the same sheet", async () => {
    render(<CallInSick athleteId="joey" hasCoach variant="row" />);
    const row = screen.getByRole("button", { name: /Mark days as not training/ });
    expect(row).toHaveClass("min-h-[52px]");
    expect(within(row).getByText("Tell your coach")).toBeInTheDocument();

    await userEvent.click(row);
    expect(screen.getByLabelText(/Note for your coach/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark as not training" })).toBeEnabled();
  });

  it("is absent, not greyed out, with no coach", () => {
    render(<CallInSick athleteId="joey" hasCoach={false} variant="row" />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the original 44px row when no variant is asked for", () => {
    render(<CallInSick athleteId="joey" hasCoach />);
    expect(screen.getByRole("button", { name: /Mark days as not training/ })).toHaveClass("min-h-[44px]");
  });
});
