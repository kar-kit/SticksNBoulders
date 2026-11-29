import {
  classifyOAuthError,
  exchangeErrorKind,
  OAUTH_CALLBACK_PATH,
  oauthErrorMessage,
  oauthReturnUrls,
  parseProvider,
  readOAuthReturn,
  settleOAuthReturn,
  signInErrorPath,
  type OAuthErrorKind,
} from "./oauth";

const appwriteError = (type: string, message = "") =>
  JSON.stringify({ message, type, code: 400 });

describe("oauthReturnUrls", () => {
  it("returns to the callback page with the provider named", () => {
    const urls = oauthReturnUrls("https://www.sticksnboulders.co.uk", "google");
    expect(urls.success).toBe(`https://www.sticksnboulders.co.uk${OAUTH_CALLBACK_PATH}?provider=google`);
    expect(urls.failure).toBe("https://www.sticksnboulders.co.uk/sign-in?error=oauth&provider=google");
  });

  it("keeps the host the page is on, which is what Appwrite checks against its platforms", () => {
    const urls = oauthReturnUrls("http://localhost:3000", "apple");
    expect(new URL(urls.success).host).toBe("localhost:3000");
    expect(new URL(urls.failure).host).toBe("localhost:3000");
  });
});

describe("readOAuthReturn", () => {
  it("reads the token Appwrite appends on success", () => {
    expect(readOAuthReturn("?provider=google&userId=6a98abc&secret=eyJ.x.y")).toEqual({
      kind: "token",
      userId: "6a98abc",
      secret: "eyJ.x.y",
    });
  });

  it("is nothing when the query is empty", () => {
    expect(readOAuthReturn("")).toEqual({ kind: "none" });
    expect(readOAuthReturn("?provider=google")).toEqual({ kind: "none" });
  });

  it("ignores a token with half of it missing", () => {
    expect(readOAuthReturn("?userId=abc")).toEqual({ kind: "none" });
    expect(readOAuthReturn("?secret=abc")).toEqual({ kind: "none" });
  });

  it("ignores a user id that is not an Appwrite id", () => {
    expect(readOAuthReturn("?userId=../../x&secret=s")).toEqual({ kind: "none" });
    expect(readOAuthReturn(`?userId=${"a".repeat(37)}&secret=s`)).toEqual({ kind: "none" });
  });

  it("lets an error win over a token", () => {
    expect(readOAuthReturn("?userId=abc&secret=s&error=oauth")).toEqual({ kind: "error", error: "failed" });
  });

  it("accepts URLSearchParams too", () => {
    expect(readOAuthReturn(new URLSearchParams({ error: "expired" }))).toEqual({ kind: "error", error: "expired" });
  });
});

describe("classifyOAuthError", () => {
  it.each<[string, OAuthErrorKind]>([
    [appwriteError("user_oauth2_provider_error", "The Google OAuth2 provider returned an error: access_denied"), "cancelled"],
    [appwriteError("user_oauth2_provider_error", "The Apple OAuth2 provider returned an error: user_cancelled_authorize"), "cancelled"],
    [appwriteError("user_oauth2_provider_error", "Failed to obtain access token"), "failed"],
    [appwriteError("user_already_exists"), "account-exists"],
    [appwriteError("user_unauthorized", "OAuth provider failed to return email."), "no-email"],
    [appwriteError("user_blocked"), "blocked"],
    [appwriteError("project_provider_disabled"), "provider-disabled"],
    [appwriteError("general_bad_request"), "failed"],
  ])("reads Appwrite's failure redirect %s", (raw, kind) => {
    expect(classifyOAuthError(raw)).toBe(kind);
  });

  it("treats the placeholder and anything unreadable as a plain failure", () => {
    expect(classifyOAuthError("oauth")).toBe("failed");
    expect(classifyOAuthError("{not json")).toBe("failed");
    expect(classifyOAuthError("null")).toBe("failed");
    expect(classifyOAuthError("")).toBe("failed");
  });

  it("passes our own kinds straight through", () => {
    expect(classifyOAuthError("no-session")).toBe("no-session");
    expect(classifyOAuthError("expired")).toBe("expired");
  });
});

describe("exchangeErrorKind", () => {
  it("reads an expired or spent token", () => {
    expect(exchangeErrorKind({ code: 401, type: "user_invalid_token" })).toBe("expired");
  });

  it("treats an existing session as signed in, not a failure", () => {
    expect(exchangeErrorKind({ code: 401, type: "user_session_already_exists" })).toBe("signed-in");
  });

  it("calls a fetch that never arrived offline", () => {
    expect(exchangeErrorKind(new TypeError("Failed to fetch"))).toBe("offline");
    expect(exchangeErrorKind({}, false)).toBe("offline");
  });

  it("falls back to a plain failure", () => {
    expect(exchangeErrorKind({ code: 500 })).toBe("failed");
    expect(exchangeErrorKind(undefined)).toBe("failed");
  });
});

describe("settleOAuthReturn", () => {
  const ok = vi.fn(async () => ({ ok: true as const }));

  beforeEach(() => ok.mockClear());

  it("swaps a token for a session and goes home", async () => {
    await expect(settleOAuthReturn({ kind: "token", userId: "u1", secret: "s" }, false, ok)).resolves.toEqual({ to: "home" });
    expect(ok).toHaveBeenCalledWith("u1", "s");
  });

  it("does not spend the token when already signed in", async () => {
    await expect(settleOAuthReturn({ kind: "token", userId: "u1", secret: "s" }, true, ok)).resolves.toEqual({ to: "home" });
    expect(ok).not.toHaveBeenCalled();
  });

  it("reports an error even when a session exists", async () => {
    await expect(settleOAuthReturn({ kind: "error", error: "cancelled" }, true, ok)).resolves.toEqual({
      to: "sign-in",
      error: "cancelled",
    });
  });

  it("never stays silent about a return with nothing on it", async () => {
    await expect(settleOAuthReturn({ kind: "none" }, false, ok)).resolves.toEqual({ to: "sign-in", error: "no-session" });
  });

  it("goes home on a return with nothing on it if a session exists anyway", async () => {
    await expect(settleOAuthReturn({ kind: "none" }, true, ok)).resolves.toEqual({ to: "home" });
  });

  it("reports a refused exchange", async () => {
    const refused = vi.fn(async () => ({ ok: false as const, error: "expired" as const }));
    await expect(settleOAuthReturn({ kind: "token", userId: "u1", secret: "s" }, false, refused)).resolves.toEqual({
      to: "sign-in",
      error: "expired",
    });
  });

  it("treats an exchange that finds a session already there as success", async () => {
    const already = vi.fn(async () => ({ ok: false as const, error: "signed-in" as const }));
    await expect(settleOAuthReturn({ kind: "token", userId: "u1", secret: "s" }, false, already)).resolves.toEqual({ to: "home" });
  });
});

describe("signInErrorPath and parseProvider", () => {
  it("round-trips through readOAuthReturn", () => {
    const path = signInErrorPath("no-session", "apple");
    const search = new URL(path, "https://x.test").searchParams;
    expect(readOAuthReturn(search)).toEqual({ kind: "error", error: "no-session" });
    expect(parseProvider(search.get("provider"))).toBe("apple");
  });

  it("leaves the provider off when unknown", () => {
    expect(signInErrorPath("failed", null)).toBe("/sign-in?error=failed");
    expect(parseProvider("github")).toBeNull();
    expect(parseProvider(null)).toBeNull();
  });
});

describe("oauthErrorMessage", () => {
  const kinds: OAuthErrorKind[] = [
    "cancelled",
    "account-exists",
    "no-email",
    "blocked",
    "provider-disabled",
    "expired",
    "no-session",
    "offline",
    "failed",
  ];

  it.each(kinds)("says something for %s, with or without a provider", (kind) => {
    expect(oauthErrorMessage(kind, "google").length).toBeGreaterThan(10);
    expect(oauthErrorMessage(kind, null).length).toBeGreaterThan(10);
  });

  it("names the provider where it helps", () => {
    expect(oauthErrorMessage("no-session", "google")).toContain("Google");
    expect(oauthErrorMessage("no-email", "apple")).toContain("Apple");
  });

  it("never uses an em dash", () => {
    for (const kind of kinds) expect(oauthErrorMessage(kind, "apple")).not.toContain("—");
  });
});
