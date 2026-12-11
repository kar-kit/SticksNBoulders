import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MePanel, SignOutButton } from "./me-panel";

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav, usePathname: () => "/me" }));
const offline = vi.hoisted(() => ({ hasUnsynced: vi.fn(() => false) }));
vi.mock("@/lib/offline/client", () => offline);

const session = vi.hoisted(() => ({
  state: {
    status: "signed-in" as const,
    user: { id: "u1", name: "Joey Pang", email: "joey@example.com" },
    coach: { isCoach: false, athleteIds: [] as string[] },
    prefs: { mode: null, choseCoach: false },
    offline: false,
  },
}));
vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({ state: session.state, refresh: async () => {}, recordMode: async () => {} }),
}));
vi.mock("@/lib/auth/session", () => ({ signOut: async () => {} }));

const coachStore = vi.hoisted(() => ({ fetchMyCoach: vi.fn() }));
vi.mock("@/lib/coach/link-store", () => coachStore);
const feedback = vi.hoisted(() => ({ hasCoach: null as boolean | null }));
vi.mock("@/lib/review/feedback-context", () => ({ useFeedbackBadge: () => feedback }));

// Each of these loads its own data and has its own tests.
vi.mock("@/components/profile/training-settings", () => ({
  TrainingSettings: ({ children }: { children?: React.ReactNode }) => <section aria-label="Training">{children}</section>,
}));
vi.mock("@/components/profile/photo-settings", () => ({
  PhotoSettings: (props: { variant?: string; email?: string }) => (
    <p data-testid="photo">{`${props.variant}:${props.email}`}</p>
  ),
}));
vi.mock("@/components/profile/connections-link", () => ({ ConnectionsLink: () => null }));
const callInSick = vi.hoisted(() => vi.fn());
vi.mock("@/components/sick/call-in-sick", () => ({
  CallInSick: (props: { athleteId: string | null; hasCoach: boolean | null; variant?: string }) => {
    callInSick(props);
    return <p data-testid="sick" />;
  },
}));

function setHash(hash: string) {
  window.history.replaceState(null, "", `/me${hash}`);
}

beforeEach(() => {
  nav.push.mockReset();
  nav.replace.mockReset();
  coachStore.fetchMyCoach.mockReset().mockResolvedValue(null);
  callInSick.mockReset();
  feedback.hasCoach = null;
  session.state = { ...session.state, coach: { isCoach: false, athleteIds: [] }, prefs: { mode: null, choseCoach: false } };
  setHash("");
});
afterEach(cleanup);

describe("the Me page", () => {
  it("is a short list of doors: photo, training, coach, settings, mark days, sign out", async () => {
    render(<MePanel />);
    expect(screen.getByRole("heading", { level: 1, name: "Me" })).toBeInTheDocument();
    expect(screen.getByTestId("photo")).toHaveTextContent("hero:joey@example.com");
    expect(screen.getByRole("link", { name: /My exercises/ })).toHaveAttribute("href", "/me/exercises");
    expect(screen.getByRole("link", { name: /Notification settings/ })).toHaveAttribute("href", "/me/notifications");
    expect(screen.getByRole("link", { name: /Privacy and data/ })).toHaveAttribute("href", "/me/privacy");
    expect(screen.getByTestId("sick")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    await waitFor(() => expect(coachStore.fetchMyCoach).toHaveBeenCalled());
  });

  it("no longer carries Best lifts or Bodyweight rows, or the settings it moved out", () => {
    render(<MePanel />);
    expect(screen.queryByRole("link", { name: /Best lifts/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Bodyweight/ })).toBeNull();
    expect(screen.queryByText("Invite an athlete")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("shows one Coach row to /me/coach, with the coach's name once known", async () => {
    coachStore.fetchMyCoach.mockResolvedValue({ coachId: "c1", coachName: "Ruairi Mullan", linkedAt: new Date() });
    render(<MePanel />);
    const row = screen.getByRole("link", { name: /Coach/ });
    expect(row).toHaveAttribute("href", "/me/coach");
    expect(await screen.findByText("Ruairi Mullan")).toBeInTheDocument();
  });

  it("offers to link a coach to an athlete who has none", async () => {
    render(<MePanel />);
    expect(await screen.findByRole("link", { name: /Link a coach/ })).toHaveAttribute("href", "/me/coach");
  });

  it("moves Mark days as not training here, as a row, on the same coach signal Home used", () => {
    feedback.hasCoach = true;
    render(<MePanel />);
    expect(callInSick).toHaveBeenLastCalledWith({ athleteId: "u1", hasCoach: true, variant: "row" });
  });
});

describe("the Coach mode chip", () => {
  it("sits in the header row, and only for someone who coaches (the chip gates itself)", () => {
    const { unmount } = render(<MePanel />);
    expect(screen.queryByRole("link", { name: "Coach mode" })).toBeNull();
    unmount();

    session.state = { ...session.state, coach: { isCoach: true, athleteIds: ["a1"] } };
    render(<MePanel />);
    const chip = screen.getByRole("link", { name: "Coach mode" });
    expect(chip).toHaveAttribute("href", "/coach/roster");
    expect(chip.closest("header")).toContainElement(screen.getByRole("heading", { level: 1, name: "Me" }));
  });
});

describe("old anchors on /me", () => {
  it("sends #email to the Email section of Notifications", () => {
    setHash("#email");
    render(<MePanel />);
    expect(nav.replace).toHaveBeenCalledWith("/me/notifications#email");
  });

  it("sends #best-lifts to /me/stats", () => {
    setHash("#best-lifts");
    render(<MePanel />);
    expect(nav.replace).toHaveBeenCalledWith("/me/stats");
  });

  it("follows a hash change after load, not only the one it arrived with", () => {
    render(<MePanel />);
    expect(nav.replace).not.toHaveBeenCalled();
    act(() => {
      setHash("#email");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(nav.replace).toHaveBeenCalledWith("/me/notifications#email");
  });

  it("stays put with no hash", () => {
    render(<MePanel />);
    expect(nav.replace).not.toHaveBeenCalled();
  });
});

describe("signing out with training still on the phone", () => {
  beforeEach(() => offline.hasUnsynced.mockReturnValue(false));

  it("signs straight out when everything has synced", async () => {
    const onSignOut = vi.fn(async () => {});
    render(<SignOutButton onSignOut={onSignOut} />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it("says so first, and stays signed in if asked", async () => {
    offline.hasUnsynced.mockReturnValue(true);
    const onSignOut = vi.fn(async () => {});
    render(<SignOutButton onSignOut={onSignOut} />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(onSignOut).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/hasn.t synced yet/);
    await userEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    expect(onSignOut).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  });

  it("signs out anyway when the athlete confirms", async () => {
    offline.hasUnsynced.mockReturnValue(true);
    const onSignOut = vi.fn(async () => {});
    render(<SignOutButton onSignOut={onSignOut} />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await userEvent.click(screen.getByRole("button", { name: "Sign out anyway" }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });
});
