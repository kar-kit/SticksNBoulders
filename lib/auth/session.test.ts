import { completeOAuth, signOut, startOAuth } from "./session";

const deleteSession = vi.hoisted(() => vi.fn());
const createOAuth2Token = vi.hoisted(() => vi.fn());
const createOAuth2Session = vi.hoisted(() => vi.fn());
const createSession = vi.hoisted(() => vi.fn());
vi.mock("@/appwrite/browser-client", () => ({
  browserAppwrite: () => ({ account: { deleteSession, createOAuth2Token, createOAuth2Session, createSession } }),
}));
vi.mock("./circle", () => ({ forgetCircle: vi.fn() }));
vi.mock("@/lib/profile/profile-store", () => ({ forgetProfile: vi.fn() }));
vi.mock("@/lib/profile/avatar-cache", () => ({ forgetAvatars: vi.fn() }));
const detachQueue = vi.hoisted(() => vi.fn());
vi.mock("@/lib/offline/client", () => ({ detachQueue }));

describe("signing out", () => {
  it("stops the offline queue sending as this athlete", async () => {
    // A shared phone: whatever this athlete left queued must not go out under
    // the next person's session. See client.test.ts › "a shared phone".
    deleteSession.mockResolvedValue({});
    await signOut();
    expect(detachQueue).toHaveBeenCalledTimes(1);
  });

  it("stops it even when the session cannot be deleted, as with no signal", async () => {
    deleteSession.mockRejectedValue(new TypeError("Failed to fetch"));
    detachQueue.mockClear();
    await signOut();
    expect(detachQueue).toHaveBeenCalledTimes(1);
  });
});

describe("signing in with Google or Apple", () => {
  beforeEach(() => {
    createOAuth2Token.mockReset();
    createOAuth2Session.mockReset();
    createSession.mockReset();
  });

  it.each([["google"], ["apple"]] as const)("starts the token flow for %s, never the cookie-only session flow", (provider) => {
    startOAuth(provider, "https://www.sticksnboulders.co.uk");
    expect(createOAuth2Session).not.toHaveBeenCalled();
    expect(createOAuth2Token).toHaveBeenCalledWith({
      provider,
      success: `https://www.sticksnboulders.co.uk/sign-in/callback?provider=${provider}`,
      failure: `https://www.sticksnboulders.co.uk/sign-in?error=oauth&provider=${provider}`,
    });
  });

  it("swaps the returned token for a session", async () => {
    createSession.mockResolvedValue({ $id: "s1" });
    await expect(completeOAuth("u1", "jwt")).resolves.toEqual({ ok: true });
    expect(createSession).toHaveBeenCalledWith({ userId: "u1", secret: "jwt" });
  });

  it("reports an expired token rather than throwing", async () => {
    createSession.mockRejectedValue({ code: 401, type: "user_invalid_token" });
    await expect(completeOAuth("u1", "jwt")).resolves.toEqual({ ok: false, error: "expired" });
  });

  it("reports a session that already exists as signed in", async () => {
    createSession.mockRejectedValue({ code: 401, type: "user_session_already_exists" });
    await expect(completeOAuth("u1", "jwt")).resolves.toEqual({ ok: false, error: "signed-in" });
  });
});
