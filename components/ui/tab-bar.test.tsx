import { render, screen } from "@testing-library/react";
import { TabBar } from "./tab-bar";

const pathname = vi.hoisted(() => ({ current: "/today" }));
vi.mock("next/navigation", () => ({ usePathname: () => pathname.current }));

const session = vi.hoisted(() => ({
  state: {
    status: "signed-in",
    user: { id: "u1", name: "Joey Pang", email: "joey@example.com" },
  } as { status: string; user?: { id: string; name: string; email: string } },
}));
vi.mock("@/lib/auth/session-context", () => ({ useSession: () => ({ state: session.state }) }));

const avatar = vi.hoisted(() => ({ src: null as string | null }));
vi.mock("@/lib/profile/avatar-cache", () => ({
  useAvatarFile: (id: string | null) => (id && avatar.src ? "file1" : null),
  useAvatarUrl: (file: string | null) => (file ? avatar.src : null),
}));

const badge = vi.hoisted(() => ({ unread: 0 }));
vi.mock("@/lib/review/feedback-context", () => ({
  useFeedbackBadge: () => ({ unread: badge.unread }),
}));

beforeEach(() => {
  badge.unread = 0;
  avatar.src = null;
  session.state = { status: "signed-in", user: { id: "u1", name: "Joey Pang", email: "joey@example.com" } };
});

describe("TabBar", () => {
  it("offers exactly four tabs", () => {
    // Four, no more. A fifth means something else is wrong.
    pathname.current = "/today";
    render(<TabBar />);
    expect(screen.getAllByRole("link")).toHaveLength(4);
    for (const label of ["Home", "Log", "History", "Me"]) {
      expect(screen.getByRole("link", { name: label })).toBeInTheDocument();
    }
  });

  it("marks the current tab", () => {
    pathname.current = "/log";
    render(<TabBar />);
    expect(screen.getByRole("link", { name: "Log" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Home" })).not.toHaveAttribute("aria-current");
  });

  it("keeps the parent tab lit on a sub-route", () => {
    // /history/abc123 is still History.
    pathname.current = "/history/abc123";
    render(<TabBar />);
    expect(screen.getByRole("link", { name: "History" })).toHaveAttribute("aria-current", "page");
  });

  it("does not light a tab whose href is only a prefix of the path", () => {
    // /logbook must not light /log.
    pathname.current = "/logbook";
    render(<TabBar />);
    expect(screen.getByRole("link", { name: "Log" })).not.toHaveAttribute("aria-current");
  });

  it("dots Home when the coach has said something new, since Coach Feedback lives under it", () => {
    pathname.current = "/log";
    badge.unread = 2;
    render(<TabBar />);
    expect(screen.getAllByTestId("feedback-dot")).toHaveLength(1);
    expect(screen.getByRole("link", { name: /Home.*new coach feedback/ })).toHaveAttribute("href", "/today");
  });

  it("shows no dot when there is nothing new", () => {
    render(<TabBar />);
    expect(screen.queryByTestId("feedback-dot")).not.toBeInTheDocument();
  });

  it("calls the first tab Home and keeps its route at /today", () => {
    render(<TabBar />);
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/today");
    expect(screen.queryByRole("link", { name: "Today" })).not.toBeInTheDocument();
  });

  it("sets labels at 11px (text-meta) and gives every tab a 28px icon slot, 6px above the label", () => {
    render(<TabBar />);
    for (const link of screen.getAllByRole("link")) {
      expect(link).toHaveClass("gap-1.5");
      expect(link.firstElementChild).toHaveClass("size-7");
      expect(link.children[1]).toHaveClass("text-meta");
    }
  });

  it("gives every tab the athlete press and a 62px target", () => {
    render(<TabBar />);
    for (const link of screen.getAllByRole("link")) {
      expect(link).toHaveClass("athlete:tap-tint");
      expect(link).toHaveClass("h-[62px]");
    }
  });

  it("shows initials in a 28px circle on Me when there is no picture, and keeps the tab named Me", () => {
    render(<TabBar />);
    const me = screen.getByRole("link", { name: "Me" });
    expect(me).toHaveTextContent("JP");
    const circle = me.querySelector(".rounded-full");
    expect(circle).toHaveStyle({ width: "28px", height: "28px" });
    expect(me.querySelector("img")).toBeNull();
  });

  it("shows the account's own picture on Me, hidden from the tab's accessible name", () => {
    avatar.src = "blob:photo";
    render(<TabBar />);
    const me = screen.getByRole("link", { name: "Me" });
    expect(me.querySelector("img")).toHaveAttribute("src", "blob:photo");
  });

  it("rings the Me picture in the accent only while Me is the current tab", () => {
    pathname.current = "/me";
    const { unmount } = render(<TabBar />);
    expect(screen.getByRole("link", { name: "Me" }).querySelector(".rounded-full")).toHaveClass("ring-2");
    unmount();
    pathname.current = "/today";
    render(<TabBar />);
    expect(screen.getByRole("link", { name: "Me" }).querySelector(".rounded-full")).not.toHaveClass("ring-2");
  });

  it("falls back to initials of 'Me' before the session resolves", () => {
    session.state = { status: "loading" };
    render(<TabBar />);
    expect(screen.getByRole("link", { name: "Me" })).toBeInTheDocument();
  });
});
