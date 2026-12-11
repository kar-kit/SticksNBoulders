import { cleanup, render, screen } from "@testing-library/react";
import { NotificationsScreen } from "./notifications-screen";

const session = vi.hoisted(() => ({
  state: {
    status: "signed-in" as const,
    user: { id: "u1", name: "Joey", email: "joey@example.com" },
    coach: { isCoach: false, athleteIds: [] as string[] },
    prefs: { mode: null, choseCoach: false },
    offline: false,
  },
}));
vi.mock("@/lib/auth/session-context", () => ({ useSession: () => ({ state: session.state }) }));
vi.mock("@/components/profile/notification-settings", () => ({
  NotificationSettings: () => <section aria-label="Push" />,
}));
vi.mock("@/components/profile/email-settings", () => ({
  EmailSettings: ({ isCoach }: { isCoach: boolean }) => (
    <section id="email" aria-label="Email">{`coach:${isCoach}`}</section>
  ),
}));

const scrollIntoView = vi.fn();
beforeEach(() => {
  scrollIntoView.mockReset();
  Element.prototype.scrollIntoView = scrollIntoView;
  window.history.replaceState(null, "", "/me/notifications");
  session.state = { ...session.state, coach: { isCoach: false, athleteIds: [] }, prefs: { mode: null, choseCoach: false } };
});
afterEach(cleanup);

describe("Me, Notifications", () => {
  it("shows email for an athlete and no push block", () => {
    render(<NotificationsScreen />);
    expect(screen.getByRole("heading", { level: 1, name: "Notifications" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Me" })).toHaveAttribute("href", "/me");
    expect(screen.getByRole("region", { name: "Email" })).toHaveTextContent("coach:false");
    expect(screen.queryByRole("region", { name: "Push" })).toBeNull();
  });

  it("shows push and the coach email switches for a coach", () => {
    session.state = { ...session.state, coach: { isCoach: true, athleteIds: ["a1"] } };
    render(<NotificationsScreen />);
    expect(screen.getByRole("region", { name: "Push" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Email" })).toHaveTextContent("coach:true");
  });

  it("scrolls the Email section into view when the address ends in #email, as it does from an email footer", () => {
    window.history.replaceState(null, "", "/me/notifications#email");
    render(<NotificationsScreen />);
    expect(scrollIntoView).toHaveBeenCalled();
    expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById("email"));
  });

  it("does not scroll with no fragment", () => {
    render(<NotificationsScreen />);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});
