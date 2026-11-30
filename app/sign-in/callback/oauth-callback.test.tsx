import { render, waitFor } from "@testing-library/react";
import { OAuthCallback } from "./oauth-callback";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

const session = vi.hoisted(() => ({ completeOAuth: vi.fn() }));
vi.mock("@/lib/auth/session", () => session);

const context = vi.hoisted(() => ({
  state: { status: "signed-out" } as { status: string },
  refresh: vi.fn(),
}));
vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({ state: context.state, refresh: context.refresh }),
}));

function arriveAt(search: string) {
  window.history.replaceState(null, "", `/sign-in/callback${search}`);
  return render(<OAuthCallback />);
}

beforeEach(() => {
  vi.clearAllMocks();
  context.state = { status: "signed-out" };
  context.refresh.mockResolvedValue({ status: "signed-in" });
});

describe("the OAuth callback", () => {
  it("swaps the token for a session, refreshes, and goes to the root", async () => {
    session.completeOAuth.mockResolvedValue({ ok: true });
    arriveAt("?provider=google&userId=u1&secret=jwt");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(session.completeOAuth).toHaveBeenCalledWith("u1", "jwt");
    expect(context.refresh).toHaveBeenCalledTimes(1);
  });

  it("takes the secret off the address bar straight away", async () => {
    session.completeOAuth.mockResolvedValue({ ok: true });
    arriveAt("?provider=google&userId=u1&secret=jwt");
    await waitFor(() => expect(session.completeOAuth).toHaveBeenCalled());
    expect(window.location.search).toBe("");
    expect(window.location.pathname).toBe("/sign-in/callback");
  });

  it("spends the token once, even if rendered again", async () => {
    session.completeOAuth.mockResolvedValue({ ok: true });
    const view = arriveAt("?provider=google&userId=u1&secret=jwt");
    view.rerender(<OAuthCallback />);
    await waitFor(() => expect(replace).toHaveBeenCalled());
    expect(session.completeOAuth).toHaveBeenCalledTimes(1);
  });

  it("waits for the first session lookup before exchanging", async () => {
    context.state = { status: "loading" };
    session.completeOAuth.mockResolvedValue({ ok: true });
    const view = arriveAt("?provider=google&userId=u1&secret=jwt");
    expect(session.completeOAuth).not.toHaveBeenCalled();
    context.state = { status: "signed-out" };
    view.rerender(<OAuthCallback />);
    await waitFor(() => expect(session.completeOAuth).toHaveBeenCalledTimes(1));
  });

  it("sends a refused exchange back to the form with the reason", async () => {
    session.completeOAuth.mockResolvedValue({ ok: false, error: "expired" });
    arriveAt("?provider=apple&userId=u1&secret=jwt");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in?error=expired&provider=apple"));
  });

  it("reports a session that still did not stick instead of bouncing silently", async () => {
    session.completeOAuth.mockResolvedValue({ ok: true });
    context.refresh.mockResolvedValue({ status: "signed-out" });
    arriveAt("?provider=google&userId=u1&secret=jwt");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in?error=no-session&provider=google"));
  });

  it("reports a return with nothing on it", async () => {
    arriveAt("?provider=google");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in?error=no-session&provider=google"));
    expect(session.completeOAuth).not.toHaveBeenCalled();
  });

  it("goes straight to the root when already signed in", async () => {
    context.state = { status: "signed-in" };
    arriveAt("?provider=google&userId=u1&secret=jwt");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(session.completeOAuth).not.toHaveBeenCalled();
  });
});
