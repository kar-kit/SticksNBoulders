import { cleanup, render, screen } from "@testing-library/react";
import { CoachScreen } from "./coach-screen";

const session = vi.hoisted(() => ({
  state: {
    status: "signed-in" as const,
    user: { id: "u1", name: "Joey", email: "joey@example.com" },
    coach: { isCoach: false, athleteIds: [] as string[] },
    prefs: { mode: null as "coach" | "athlete" | null, choseCoach: false },
    offline: false,
  },
}));
vi.mock("@/lib/auth/session-context", () => ({ useSession: () => ({ state: session.state }) }));
vi.mock("@/components/coach/coach-link", () => ({ CoachLink: () => <p>coach link</p> }));
vi.mock("@/components/coach/invite-code", () => ({ InviteCodePanel: () => <p>invite code</p> }));
vi.mock("@/components/profile/suggestion-mode-note", () => ({
  SuggestionModeNote: ({ isCoach }: { isCoach: boolean }) => <p>{`suggestions:${isCoach}`}</p>,
}));

afterEach(cleanup);

describe("Me, Coach", () => {
  it("shows an athlete with no coach the link-a-coach entry and nothing about coaching others", () => {
    session.state = { ...session.state, coach: { isCoach: false, athleteIds: [] }, prefs: { mode: null, choseCoach: false } };
    render(<CoachScreen />);
    expect(screen.getByRole("heading", { level: 1, name: "Coach" })).toBeInTheDocument();
    expect(screen.getByText("coach link")).toBeInTheDocument();
    expect(screen.queryByText("invite code")).toBeNull();
    expect(screen.queryByRole("link", { name: /Roster/ })).toBeNull();
  });

  it("gives a coach the invite code and a way to the roster, with the athlete count", () => {
    session.state = { ...session.state, coach: { isCoach: true, athleteIds: ["a1", "a2"] } };
    render(<CoachScreen />);
    expect(screen.getByText("invite code")).toBeInTheDocument();
    expect(screen.getByText("suggestions:true")).toBeInTheDocument();
    const roster = screen.getByRole("link", { name: /Roster/ });
    expect(roster).toHaveAttribute("href", "/coach/roster");
    expect(roster).toHaveTextContent("2 linked");
  });

  it("treats someone who chose coach with no athletes yet as a coach, so the first invite code is reachable", () => {
    session.state = { ...session.state, coach: { isCoach: false, athleteIds: [] }, prefs: { mode: "coach", choseCoach: true } };
    render(<CoachScreen />);
    expect(screen.getByText("invite code")).toBeInTheDocument();
  });
});
