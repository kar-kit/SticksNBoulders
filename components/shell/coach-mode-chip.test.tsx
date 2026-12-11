import { render, screen } from "@testing-library/react";
import { CoachModeChip } from "./coach-mode-chip";
import type { SessionState } from "@/lib/auth/session-context";

const session = vi.hoisted(() => ({ state: { status: "loading" } as SessionState }));
vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({ state: session.state, refresh: vi.fn() }),
}));

function signedIn(isCoach: boolean, choseCoach = false): SessionState {
  return {
    status: "signed-in",
    user: { id: "u1", name: "Joey Pang", email: "joey@example.com" },
    coach: { isCoach, athleteIds: isCoach ? ["a1"] : [] },
    prefs: { mode: "athlete", choseCoach },
    offline: false,
  };
}

describe("CoachModeChip", () => {
  it("links a coach to the roster, with the clipboard icon, at a 44px target", () => {
    session.state = signedIn(true);
    render(<CoachModeChip />);
    const chip = screen.getByRole("link", { name: "Coach mode" });
    expect(chip).toHaveAttribute("href", "/coach/roster");
    expect(chip).toHaveClass("h-11");
    expect(chip.querySelector("svg")).not.toBeNull();
  });

  it("shows for someone who chose coaching but has no athletes yet", () => {
    session.state = signedIn(false, true);
    render(<CoachModeChip />);
    expect(screen.getByRole("link", { name: "Coach mode" })).toBeInTheDocument();
  });

  it("renders nothing for an athlete who has never coached", () => {
    session.state = signedIn(false);
    render(<CoachModeChip />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("renders nothing until the session resolves", () => {
    session.state = { status: "loading" };
    render(<CoachModeChip />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("takes the athlete press", () => {
    session.state = signedIn(true);
    render(<CoachModeChip />);
    expect(screen.getByRole("link", { name: "Coach mode" })).toHaveClass("athlete:tap-tint");
  });
});
