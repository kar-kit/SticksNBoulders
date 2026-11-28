// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RootGate } from "./root-gate";
import type { SessionState } from "@/lib/auth/session-context";

/**
 * The root serves a public page to strangers and sends everyone else on. The
 * cases that matter: a visitor in a tab is left alone, the installed app never
 * shows the page, and a returning coach is covered while they are redirected.
 */

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, push: vi.fn() }) }));

let state: SessionState = { status: "loading" };
vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({ state, recordMode: vi.fn() }),
}));

const recall = vi.fn();
vi.mock("@/lib/auth/remembered-user", () => ({ recallUser: () => recall() }));

function setStandalone(on: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: on && query.includes("standalone"),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

const signedIn = (mode: "coach" | "athlete"): SessionState => ({
  status: "signed-in",
  user: { id: "u1", name: "Coach", email: "c@example.com" },
  coach: { isCoach: mode === "coach" } as never,
  prefs: { mode, choseCoach: mode === "coach" },
  offline: false,
});

beforeEach(() => {
  replace.mockReset();
  recall.mockReset().mockReturnValue(null);
  setStandalone(false);
  state = { status: "loading" };
});
afterEach(cleanup);

it("leaves a signed-out visitor in a browser tab on the public page", () => {
  state = { status: "signed-out" };
  const { container } = render(<RootGate />);
  expect(replace).not.toHaveBeenCalled();
  expect(container.firstChild).toBeNull();
});

it("sends a signed-out visitor in the installed app to the sign-in form, covered", () => {
  setStandalone(true);
  state = { status: "signed-out" };
  const { container } = render(<RootGate />);
  expect(replace).toHaveBeenCalledWith("/sign-in");
  expect(container.querySelector("[aria-busy]")).not.toBeNull();
});

it("sends a signed-in coach to their roster", () => {
  state = signedIn("coach");
  render(<RootGate />);
  expect(replace).toHaveBeenCalledWith("/coach/roster");
});

it("covers the page while a remembered user's session is still loading", () => {
  recall.mockReturnValue({ user: { id: "u1" } });
  const { container } = render(<RootGate />);
  expect(container.querySelector("[aria-busy]")).not.toBeNull();
  expect(replace).not.toHaveBeenCalled();
});

it("uncovers the page when a remembered session turns out to be signed out", () => {
  recall.mockReturnValue({ user: { id: "u1" } });
  state = { status: "signed-out" };
  const { container } = render(<RootGate />);
  expect(container.firstChild).toBeNull();
});
