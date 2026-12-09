import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HEALTH_GATE_COPY } from "@/lib/legal/health-gate-copy";

/**
 * The call-in with health information off (Joey, 8 Dec 2026): the call-in is
 * not health data and goes through; its free-text note is, so there is no
 * field and no note is sent. The hook is faked; its own behaviour is
 * lib/legal/health-gate-client.test.tsx.
 */

const mine = vi.hoisted(() => ({
  value: { spells: [] as unknown[], known: true, pending: false, callIn: vi.fn(), end: vi.fn() },
}));
const ui = vi.hoisted(() => ({ current: { status: "open" } as { status: string; reason?: string } }));
vi.mock("@/lib/sick/use-my-sick", () => ({ useMySick: () => mine.value }));
vi.mock("@/lib/legal/health-gate-client", () => ({
  useHealthConsent: () => ui.current,
  isClosed: (u: { status: string }) => u.status === "closed",
}));

vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
const { CallInSick } = await import("./call-in-sick");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-27T12:00:00"));
  mine.value = { spells: [], known: true, pending: false, callIn: vi.fn(async () => {}), end: vi.fn(async () => {}) };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function open() {
  render(<CallInSick athleteId="joey" hasCoach />);
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await user.click(screen.getByRole("button", { name: /Mark days as not training/ }));
  return { user, sheet: screen.getByRole("dialog", { name: "Mark days as not training" }) };
}

describe("the call-in sheet and the consent", () => {
  it("open: the note field is the field it always was, and the note is sent", async () => {
    ui.current = { status: "open" };
    const { user, sheet } = await open();
    // The note's line says who sees it, and neither the line nor the placeholder suggests an illness.
    expect(within(sheet).getByText(/Your coach sees this note only while you share health information with them/)).toBeInTheDocument();
    expect(within(sheet).getByLabelText(/Note for your coach/)).toHaveAttribute("placeholder", "Back Thursday");
    expect(sheet.textContent).not.toMatch(/\bsick|\bflu\b|\bill(ness)?\b/i);
    await user.type(within(sheet).getByLabelText(/Note for your coach/), "Away");
    await user.click(within(sheet).getByRole("button", { name: "Mark as not training" }));
    expect(mine.value.callIn).toHaveBeenCalledWith(expect.objectContaining({ note: "Away" }));
    expect(document.querySelector("[data-health-gate]")).toBeNull();
  });

  it.each(["withdrawn", "never", "outdated"] as const)("closed (%s): no note field, the reason in plain words, and the call-in still goes with no note", async (reason) => {
    ui.current = { status: "closed", reason };
    const { user, sheet } = await open();
    expect(within(sheet).queryByLabelText(/Note for your coach/)).not.toBeInTheDocument();
    expect(within(sheet).getByRole("status")).toHaveTextContent(HEALTH_GATE_COPY.sickNote[reason]);
    await user.click(within(sheet).getByRole("button", { name: "Mark as not training" }));
    expect(mine.value.callIn).toHaveBeenCalledWith(expect.objectContaining({ note: "" }));
  });
});
