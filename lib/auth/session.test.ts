import { completeOAuth, signOut, signUpWithAccessCode, startOAuth, verifyAccessCode } from "./session";

const deleteSession = vi.hoisted(() => vi.fn());
const createOAuth2Token = vi.hoisted(() => vi.fn());
const createOAuth2Session = vi.hoisted(() => vi.fn());
const createSession = vi.hoisted(() => vi.fn());
const createEmailPasswordSession = vi.hoisted(() => vi.fn());
const accountCreate = vi.hoisted(() => vi.fn());
vi.mock("@/appwrite/browser-client", () => ({
  browserAppwrite: () => ({
    account: { deleteSession, createOAuth2Token, createOAuth2Session, createSession, createEmailPasswordSession, create: accountCreate },
  }),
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

describe("signing up with an early-access code", () => {
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    createEmailPasswordSession.mockReset();
    accountCreate.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const signUp = () => signUpWithAccessCode("EA-4F7K2X9M", "  Joey@Example.com ", "hunter2222", "Joey Pang");

  it("posts the code, the normalised address, the password and the name to the server, never to account.create", async () => {
    fetchMock.mockResolvedValue(reply(200, { status: "created", linked: false }));
    createEmailPasswordSession.mockResolvedValue({ $id: "s1" });
    await signUp();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/signup");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      code: "EA-4F7K2X9M",
      email: "joey@example.com",
      password: "hunter2222",
      name: "Joey Pang",
    });
    expect(accountCreate).not.toHaveBeenCalled();
  });

  it("then starts the session itself, with the same address and password", async () => {
    fetchMock.mockResolvedValue(reply(200, { status: "created", linked: true }));
    createEmailPasswordSession.mockResolvedValue({ $id: "s1" });
    await expect(signUp()).resolves.toEqual({ ok: true, value: { $id: "s1" } });
    expect(createEmailPasswordSession).toHaveBeenCalledWith({ email: "joey@example.com", password: "hunter2222" });
  });

  it.each([
    ["invalid-code", { status: "invalid-code" }, { kind: "invalid-code" }],
    ["email-taken", { status: "email-taken" }, { kind: "email-taken" }],
    ["weak-password", { status: "weak-password" }, { kind: "weak-password", minimumLength: 8 }],
  ])("maps %s to its failure and never starts a session", async (_name, body, failure) => {
    fetchMock.mockResolvedValue(reply(200, body));
    await expect(signUp()).resolves.toEqual({ ok: false, failure });
    expect(createEmailPasswordSession).not.toHaveBeenCalled();
  });

  it("maps 429 to rate-limited", async () => {
    fetchMock.mockResolvedValue(reply(429, { error: "too many attempts" }));
    await expect(signUp()).resolves.toEqual({ ok: false, failure: { kind: "rate-limited" } });
  });

  it("maps the server's invalid-name 400", async () => {
    fetchMock.mockResolvedValue(reply(400, { error: "invalid-name" }));
    await expect(signUp()).resolves.toEqual({ ok: false, failure: { kind: "invalid-name" } });
  });

  it("maps the server's invalid-email 400", async () => {
    fetchMock.mockResolvedValue(reply(400, { error: "invalid-email" }));
    await expect(signUp()).resolves.toEqual({ ok: false, failure: { kind: "invalid-email" } });
  });

  it.each([[500, { error: "failed" }], [404, null], [400, { error: "bad request" }]])(
    "reports a %s as something unexpected, in words, not as a code problem",
    async (status, body) => {
      fetchMock.mockResolvedValue(reply(status, body));
      const result = await signUp();
      expect(result).toMatchObject({ ok: false, failure: { kind: "unknown" } });
      expect(createEmailPasswordSession).not.toHaveBeenCalled();
    },
  );

  it("treats an unreadable answer as unexpected rather than as success", async () => {
    fetchMock.mockResolvedValue(reply(200, { status: "something-new" }));
    await expect(signUp()).resolves.toMatchObject({ ok: false, failure: { kind: "unknown" } });
    expect(createEmailPasswordSession).not.toHaveBeenCalled();
  });

  it("says offline when the request never leaves the phone", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(signUp()).resolves.toEqual({ ok: false, failure: { kind: "offline" } });
  });

  it("when the account was made but the session was not, says so rather than letting the form retry a spent code", async () => {
    fetchMock.mockResolvedValue(reply(200, { status: "created", linked: false }));
    createEmailPasswordSession.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(signUp()).resolves.toEqual({ ok: false, failure: { kind: "account-created" } });
  });
});

describe("checking an early-access code", () => {
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    createEmailPasswordSession.mockReset();
    accountCreate.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("posts only the normalised code to the check endpoint, and starts no session and no account", async () => {
    fetchMock.mockResolvedValue(reply(200, { valid: true }));
    await expect(verifyAccessCode("ea 4f7k2x9m")).resolves.toEqual({ ok: true, value: true });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/signup/check");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ code: "EA-4F7K2X9M" });
    expect(createEmailPasswordSession).not.toHaveBeenCalled();
    expect(accountCreate).not.toHaveBeenCalled();
  });

  it("reports an invalid code as false", async () => {
    fetchMock.mockResolvedValue(reply(200, { valid: false }));
    await expect(verifyAccessCode("EA-4F7K2X9M")).resolves.toEqual({ ok: true, value: false });
  });

  it.each(["", "nope", "EA-4F7K2X9", "EA-4F7K2X9MM"])("says false for %j without asking the server", async (typed) => {
    await expect(verifyAccessCode(typed)).resolves.toEqual({ ok: true, value: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps 429 to rate-limited, which is not a wrong code", async () => {
    fetchMock.mockResolvedValue(reply(429, { error: "too many attempts" }));
    await expect(verifyAccessCode("EA-4F7K2X9M")).resolves.toEqual({ ok: false, failure: { kind: "rate-limited" } });
  });

  it.each([[500, { error: "failed" }], [404, null], [400, { error: "bad request" }]])(
    "reports a %s as something unexpected, never as an invalid code",
    async (status, body) => {
      fetchMock.mockResolvedValue(reply(status, body));
      await expect(verifyAccessCode("EA-4F7K2X9M")).resolves.toMatchObject({ ok: false, failure: { kind: "unknown" } });
    },
  );

  it("treats an answer without a boolean as unexpected rather than as valid", async () => {
    fetchMock.mockResolvedValue(reply(200, { valid: "yes" }));
    await expect(verifyAccessCode("EA-4F7K2X9M")).resolves.toMatchObject({ ok: false, failure: { kind: "unknown" } });
  });

  it("says offline when the request never leaves the phone", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(verifyAccessCode("EA-4F7K2X9M")).resolves.toEqual({ ok: false, failure: { kind: "offline" } });
  });
});
