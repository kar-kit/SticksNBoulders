import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HEALTH_GATE_COPY } from "@/lib/legal/health-gate-copy";

/**
 * The Home bodyweight quick-log. The write is faked (its own behaviour is
 * lib/bodyweight/store); the consent hook is faked with the flow on, the same
 * way components/sick/call-in-sick-health.test.tsx does it.
 */

const log = vi.hoisted(() => ({ fn: vi.fn() }));
const ui = vi.hoisted(() => ({ current: { status: "open" } as { status: string; reason?: string } }));
vi.mock("@/lib/bodyweight/store", () => ({ logBodyweight: (...args: unknown[]) => log.fn(...args) }));
vi.mock("@/lib/legal/health-gate-client", () => ({
  useHealthConsent: () => ui.current,
  isClosed: (u: { status: string }) => u.status === "closed",
}));

vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
const { BodyweightSheet } = await import("./bodyweight-sheet");

const entry = { id: "w1", day: "2026-12-11", kg: 82.4 };

function setup(over: { lastKg?: number | null; unit?: "kg" | "lb" } = {}) {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const user = userEvent.setup();
  render(
    <BodyweightSheet
      open
      athleteId="joey"
      unit={over.unit ?? "kg"}
      lastKg={over.lastKg === undefined ? 82 : over.lastKg}
      onClose={onClose}
      onSaved={onSaved}
    />,
  );
  return { user, onClose, onSaved, sheet: () => screen.getByRole("dialog", { name: "Log bodyweight" }) };
}

beforeEach(() => {
  ui.current = { status: "open" };
  log.fn = vi.fn(async () => ({ ok: true, entry }));
});
afterEach(cleanup);

describe("the bodyweight quick-log sheet", () => {
  it("opens with an empty numeric field and the last weigh-in as the placeholder", () => {
    const { sheet } = setup();
    const field = within(sheet()).getByLabelText(/Today's bodyweight in kilograms/i);
    expect(field).toHaveValue("");
    expect(field).toHaveAttribute("inputmode", "decimal");
    expect(field).toHaveAttribute("placeholder", "82 last time");
    expect(field).toHaveAttribute("autofocus");
  });

  it("has no placeholder before a first weigh-in", () => {
    const { sheet } = setup({ lastKg: null });
    expect(within(sheet()).getByLabelText(/Today's bodyweight/i)).toHaveAttribute("placeholder", "");
  });

  it("keeps Save off until something is typed, then saves through the Bodyweight write and closes", async () => {
    const { user, sheet, onSaved, onClose } = setup();
    const save = within(sheet()).getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    await user.type(within(sheet()).getByLabelText(/Today's bodyweight/i), "82,4");
    expect(save).toBeEnabled();
    await user.click(save);
    expect(log.fn).toHaveBeenCalledWith("joey", 82.4, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), "kg");
    expect(onSaved).toHaveBeenCalledWith(entry);
    expect(onClose).toHaveBeenCalled();
  });

  it("Cancel closes without saving", async () => {
    const { user, sheet, onClose } = setup();
    await user.click(within(sheet()).getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
    expect(log.fn).not.toHaveBeenCalled();
  });

  it("keeps the number and says so when the save fails", async () => {
    log.fn = vi.fn(async () => ({ ok: false, reason: "failed" }));
    const { user, sheet, onSaved, onClose } = setup();
    const field = within(sheet()).getByLabelText(/Today's bodyweight/i);
    await user.type(field, "82.4");
    await user.click(within(sheet()).getByRole("button", { name: "Save" }));
    expect(within(sheet()).getByText(/didn't save/i)).toBeInTheDocument();
    expect(field).toHaveValue("82.4");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("explains a number out of range, after submit, and stays open", async () => {
    log.fn = vi.fn(async () => ({ ok: false, reason: "out-of-range", min: 20, max: 400 }));
    const { user, sheet, onClose } = setup();
    await user.type(within(sheet()).getByLabelText(/Today's bodyweight/i), "9");
    await user.click(within(sheet()).getByRole("button", { name: "Save" }));
    expect(within(sheet()).getByText(/A weight should be between/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("with health information off, shows the reason in place of the field and saves nothing", () => {
    ui.current = { status: "closed", reason: "withdrawn" };
    const { sheet } = setup();
    expect(within(sheet()).queryByLabelText(/Today's bodyweight/i)).not.toBeInTheDocument();
    expect(within(sheet()).queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    expect(within(sheet()).getByText("Bodyweight is off")).toBeInTheDocument();
    expect(within(sheet()).getByText(HEALTH_GATE_COPY.bodyweight.withdrawn)).toBeInTheDocument();
    expect(within(sheet()).getByRole("link", { name: "Open Me" })).toHaveAttribute("href", "/me");
    expect(log.fn).not.toHaveBeenCalled();
  });
});
