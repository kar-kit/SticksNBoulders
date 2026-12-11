// @vitest-environment node
import { appwrite, resetAppwrite, routeRequest } from "../route-test-kit";

/**
 * POST /api/signup, the route itself: the flag, the body checks, the rate
 * limits and the wiring. The order of operations and what each failure does
 * are in signup.test.ts, against fakes that apply what they are sent.
 *
 * Here the route and signup.ts are real. What is replaced is everything that
 * would reach Appwrite: the SDK's `Users`, and the two admin modules, which
 * get a small in-memory table so a refused sign-up can be judged on whether
 * the code is still spendable. (route-test-kit's fake SDK has no `Users.create`
 * and no atomic increment, and the admin modules have their own tests.)
 */

const state = vi.hoisted(() => ({
  codes: new Map<string, { uses: number; coachId: string | null; claimedBy: string | null; expired?: boolean }>(),
  created: [] as Array<{ userId: string; email: string; password: string; name: string }>,
  links: [] as Array<{ athleteId: string; coachId: string }>,
  createError: null as unknown,
  /** The account is made and THEN the call fails: a timeout that lands after the write. */
  createThenFail: false,
  /** Makes the user lookup fail, as an outage during the compensating check would. */
  listError: null as unknown,
  /** Every address the route looked up. */
  lookups: [] as string[],
  /** Makes the claim itself throw, as a missing table would. */
  claimError: null as unknown,
  linkStatus: "linked",
  claimCalls: [] as string[],
}));

/**
 * Wraps the real limiter so a test can see how many keys it holds and move its
 * clock. Everything else about it is the real thing.
 */
const limiters = vi.hoisted(() => ({ all: [] as Array<{ size: number }>, skewMs: 0 }));
vi.mock("@/lib/auth/rate-limit", async (actual) => {
  const real = await actual<typeof import("@/lib/auth/rate-limit")>();
  return {
    ...real,
    createRateLimiter: (options: Parameters<typeof real.createRateLimiter>[0]) => {
      const limiter = real.createRateLimiter({ ...options, now: () => Date.now() + limiters.skewMs });
      limiters.all.push(limiter);
      return limiter;
    },
  };
});

vi.mock("node-appwrite", async (actual) => ({
  ...(await actual<object>()),
  // The outbox writes through TablesDB; the kit's fake applies what it is sent.
  TablesDB: (await import("@/app/api/route-test-kit")).fakeNodeAppwrite(await actual<object>()).TablesDB,
  Users: class {
    async create(input: { userId: string; email: string; password: string; name: string }) {
      if (state.createError) {
        if (state.createThenFail) state.created.push(input);
        throw state.createError;
      }
      state.created.push(input);
      return { $id: input.userId };
    }
    async list({ queries }: { queries: string[] }) {
      const equal = queries.map((q) => JSON.parse(q) as { method: string; values: string[] }).find((q) => q.method === "equal");
      const address = equal?.values[0] ?? "";
      state.lookups.push(address);
      if (state.listError) throw state.listError;
      const found = state.created.filter((u) => u.email === address);
      return { total: found.length, users: found.map((u) => ({ $id: u.userId })) };
    }
  },
}));
vi.mock("@/appwrite/env", async () => (await import("@/app/api/route-test-kit")).fakeEnv);
vi.mock("@/appwrite/server-client", () => ({ createServerClient: () => ({ key: "server-key" }) }));
vi.mock("@/appwrite/documents/access-code-admin", () => ({
  adminAccessTables: () => ({}),
  claimAccessCode: async (_t: unknown, _db: string, typed: string) => {
    state.claimCalls.push(typed);
    if (state.claimError) throw state.claimError;
    const row = state.codes.get(typed);
    if (!row || row.uses >= 1 || row.expired) return { status: "invalid-code" };
    row.uses = 1;
    return { status: "claimed", code: typed, coachId: row.coachId };
  },
  releaseAccessCode: async (_t: unknown, _db: string, code: string) => {
    const row = state.codes.get(code);
    if (row) row.uses = 0;
  },
  recordClaimant: async (_t: unknown, _db: string, code: string, userId: string) => {
    const row = state.codes.get(code);
    if (row) row.claimedBy = userId;
  },
}));
vi.mock("@/appwrite/documents/link-admin", () => ({
  adminLinkTables: () => ({}),
  linkAthleteToCoach: async (_t: unknown, _db: string, athleteId: string, coachId: string) => {
    state.links.push({ athleteId, coachId });
    return { status: state.linkStatus };
  },
}));

const route = await import("./route");
const { POST } = route;

const CODE = "EA-4F7K2X9M";
const COACH = "coach_ruairi";
const BODY = { code: CODE, email: "joey@example.com", password: "hunter2222", name: "Joey Pang" };

let fresh = 0;
/** The limiters live as long as the module, so each test spends from its own address. */
const freshEmail = () => `person${++fresh}@example.com`;

const post = (body: unknown, ip?: string) => POST(routeRequest("/api/signup", { body, ip }));

let errors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetAppwrite();
  delete process.env.EMAIL_OUTBOX_PRODUCERS;
  // Unset on purpose: the gate is on by default (lib/access/flag.ts).
  delete process.env.NEXT_PUBLIC_ACCESS_CODE_GATE;
  state.codes = new Map([[CODE, { uses: 0, coachId: null, claimedBy: null }]]);
  state.created = [];
  state.links = [];
  state.createError = null;
  state.createThenFail = false;
  state.listError = null;
  state.lookups = [];
  state.claimError = null;
  state.linkStatus = "linked";
  state.claimCalls = [];
  limiters.skewMs = 0;
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.NEXT_PUBLIC_ACCESS_CODE_GATE;
  delete process.env.EMAIL_OUTBOX_PRODUCERS;
  vi.restoreAllMocks();
});

describe("with the kill switch set (NEXT_PUBLIC_ACCESS_CODE_GATE=off)", () => {
  it("answers 404 with no body, as it did before it existed, and touches nothing", async () => {
    process.env.NEXT_PUBLIC_ACCESS_CODE_GATE = "off";
    const response = await post({ ...BODY, email: freshEmail() });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(state.claimCalls).toEqual([]);
    expect(state.created).toEqual([]);
  });

  it("answers 404 for a malformed body too: the flag is checked before anything is read", async () => {
    process.env.NEXT_PUBLIC_ACCESS_CODE_GATE = "off";
    expect((await post("not json")).status).toBe(404);
  });
});

describe("with the gate on, which is the default", () => {
  it("is open with nothing set", async () => {
    expect((await post({ ...BODY, email: freshEmail() })).status).toBe(200);
  });

  it.each(["", "on", "OFF", "false", "0", " off"])("stays open for %j: only the exact string off is the kill switch", async (value) => {
    process.env.NEXT_PUBLIC_ACCESS_CODE_GATE = value;
    expect((await post({ ...BODY, email: freshEmail() })).status).toBe(200);
  });
});

describe("every other method answers 404, flag on or off", () => {
  it.each(["GET", "PUT", "PATCH", "DELETE", "OPTIONS"] as const)("%s", async (method) => {
    for (const flag of ["off", undefined]) {
      if (flag) process.env.NEXT_PUBLIC_ACCESS_CODE_GATE = flag;
      else delete process.env.NEXT_PUBLIC_ACCESS_CODE_GATE;
      const response = route[method]();
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("");
    }
  });
});

describe("a body it cannot use", () => {
  it.each([
    ["not JSON", "not json"],
    ["JSON null", "null"],
    ["a number", "7"],
    ["no code", { email: "a@example.com", password: "hunter2222" }],
    ["no email", { code: CODE, password: "hunter2222" }],
    ["no password", { code: CODE, email: "a@example.com" }],
    ["a code that is not a string", { ...BODY, code: 7 }],
    ["a name that is not a string", { ...BODY, name: ["x"] }],
    ["no name", { code: CODE, email: "a@example.com", password: "hunter2222" }],
    ["a blank name", { ...BODY, name: "   " }],
    ["a name that is an address", { ...BODY, name: "joey@example.com" }],
    ["a name with an @ in it", { ...BODY, name: "Joey @ home" }],
    ["a name with a full-width at-sign", { ...BODY, name: "joey\uFF20example.com" }],
    ["a name with a small commercial at", { ...BODY, name: "joey\uFE6Bexample.com" }],
    ["a password over Appwrite's limit", { ...BODY, password: "x".repeat(257) }],
  ])("400 for %s, spending no code", async (_label, body) => {
    const response = await post(body);
    expect(response.status).toBe(400);
    expect(state.claimCalls).toEqual([]);
    expect(state.created).toEqual([]);
  });

  it("400 invalid-email for something that is not an address, before any code is spent", async () => {
    const response = await post({ ...BODY, email: "joey" });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid-email" });
    expect(state.claimCalls).toEqual([]);
  });

  it("400 invalid-email for an address over 254 characters, before any code is spent or budget counted", async () => {
    const tooLong = `${"a".repeat(243)}@example.com`;
    expect(tooLong).toHaveLength(255);
    for (let n = 0; n < 30; n++) {
      const response = await post({ ...BODY, email: tooLong }, "203.0.113.55");
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid-email" });
    }
    expect(state.claimCalls).toEqual([]);
    expect((await post({ ...BODY, email: freshEmail() }, "203.0.113.55")).status).toBe(200);
  });

  it("accepts an address of exactly 254 characters", async () => {
    const longest = `${"a".repeat(242)}@example.com`;
    expect(longest).toHaveLength(254);
    expect((await post({ ...BODY, email: longest })).status).toBe(200);
  });
});

describe("creating an account", () => {
  it("stores the name in NFKC form, so what was checked for an @ is what is kept", async () => {
    await post({ ...BODY, email: freshEmail(), name: "\uFF2Aoey Pang" });
    expect(state.created.at(-1)?.name).toBe("Joey Pang");
  });

  it("claims the code, creates the user with what was sent, and says so", async () => {
    const response = await post({ ...BODY, email: freshEmail() });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "created", linked: false });
    expect(state.created).toHaveLength(1);
    expect(state.created[0]).toMatchObject({ password: "hunter2222", name: "Joey Pang" });
    expect(state.created[0].userId).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/);
    expect(state.codes.get(CODE)).toMatchObject({ uses: 1, claimedBy: state.created[0].userId });
  });

  it("is never cached", async () => {
    const response = await post({ ...BODY, email: freshEmail() });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("normalises the address: case and padding are not a different account", async () => {
    const email = freshEmail();
    await post({ ...BODY, email: `  ${email.toUpperCase()}  ` });
    expect(state.created[0].email).toBe(email);
  });

  it("normalises the code: spaces, case and a missing hyphen are the same code", async () => {
    const response = await post({ ...BODY, email: freshEmail(), code: "ea 4f7k2x9m" });
    expect(await response.json()).toMatchObject({ status: "created" });
    expect(state.claimCalls).toEqual([CODE]);
  });

  it("answers invalid-name for a missing, blank or address-shaped name, and never makes the local-part fallback", async () => {
    for (const name of [undefined, "", "   ", "sam.tierney@example.com", "@sam"]) {
      const response = await post({ code: CODE, email: "sam.tierney@example.com", password: "hunter2222", name });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid-name" });
    }
    expect(state.created).toEqual([]);
    expect(state.claimCalls).toEqual([]);
    expect(state.codes.get(CODE)?.uses).toBe(0);
  });

  it("trims the name it creates the account with", async () => {
    await post({ ...BODY, email: freshEmail(), name: "  Joey Pang \n" });
    expect(state.created[0].name).toBe("Joey Pang");
  });

  it("caps an oversize name rather than letting the SDK refuse it", async () => {
    await post({ ...BODY, email: freshEmail(), name: "N".repeat(500) });
    expect(state.created[0].name).toHaveLength(128);
  });

  it("links the athlete to the coach the code names", async () => {
    state.codes.get(CODE)!.coachId = COACH;
    const response = await post({ ...BODY, email: freshEmail() });
    expect(await response.json()).toEqual({ status: "created", linked: true });
    expect(state.links).toEqual([{ athleteId: state.created[0].userId, coachId: COACH }]);
  });

  it("says so when the link was recorded but the coach cannot see the athlete yet", async () => {
    state.codes.get(CODE)!.coachId = COACH;
    state.linkStatus = "linked-not-visible";
    const response = await post({ ...BODY, email: freshEmail() });
    expect(await response.json()).toEqual({ status: "created", linked: true, linkStatus: "linked-not-visible" });
  });
});

describe("refusals", () => {
  it("answers one thing for an unknown, a malformed, an expired and a used code", async () => {
    state.codes.set("EA-3XPR3D2K", { uses: 0, coachId: null, claimedBy: null, expired: true });
    state.codes.set("EA-5SED5ED4", { uses: 1, coachId: null, claimedBy: "someone" });
    const bodies = [];
    for (const code of ["EA-ZZZZZZZZ", "junk", "", "EA-3XPR3D2K", "EA-5SED5ED4"]) {
      const response = await post({ ...BODY, email: freshEmail(), code });
      expect(response.status).toBe(200);
      bodies.push(await response.json());
    }
    expect(bodies).toEqual(Array(5).fill({ status: "invalid-code" }));
    expect(state.created).toEqual([]);
  });

  it("does not look a malformed code up at all", async () => {
    await post({ ...BODY, email: freshEmail(), code: "junk" });
    expect(state.claimCalls).toEqual([]);
  });

  it("weak-password for one under eight characters, before a code is touched", async () => {
    const response = await post({ ...BODY, email: freshEmail(), password: "short" });
    expect(await response.json()).toEqual({ status: "weak-password" });
    expect(state.claimCalls).toEqual([]);
    expect(state.codes.get(CODE)?.uses).toBe(0);
  });

  it("weak-password from Appwrite itself releases the code", async () => {
    state.createError = Object.assign(new Error("Password must not contain personal data"), {
      code: 400,
      type: "password_personal_data",
    });
    const response = await post({ ...BODY, email: freshEmail() });
    expect(await response.json()).toEqual({ status: "weak-password" });
    expect(state.codes.get(CODE)?.uses).toBe(0);
  });

  it("weak-password from a general_argument_invalid that names the password", async () => {
    state.createError = Object.assign(new Error("Invalid `password` param: Password must be between 8 and 256 characters long."), {
      code: 400,
      type: "general_argument_invalid",
    });
    const response = await post({ ...BODY, email: freshEmail() });
    expect(await response.json()).toEqual({ status: "weak-password" });
    expect(state.codes.get(CODE)?.uses).toBe(0);
  });

  it("an address Appwrite refuses is a 400 invalid-email, never weak-password, and the code is released", async () => {
    state.createError = Object.assign(new Error("Invalid `email` param: Value must be a valid email address"), {
      code: 400,
      type: "general_argument_invalid",
    });
    const response = await post({ ...BODY, email: freshEmail() });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid-email" });
    expect(state.codes.get(CODE)?.uses).toBe(0);
  });

  it("email-taken releases the code so the next try can use it", async () => {
    state.createError = Object.assign(new Error("exists"), { code: 409, type: "user_already_exists" });
    const response = await post({ ...BODY, email: freshEmail() });
    expect(await response.json()).toEqual({ status: "email-taken" });
    expect(state.codes.get(CODE)?.uses).toBe(0);

    state.createError = null;
    expect(await (await post({ ...BODY, email: freshEmail() })).json()).toMatchObject({ status: "created" });
  });

  it("500 for anything unexpected, with the code released and nothing sensitive in the response or the log", async () => {
    state.createError = Object.assign(new Error("Appwrite is down"), { code: 503, type: "general_server_error" });
    const email = freshEmail();
    const response = await post({ ...BODY, email });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "failed" });
    expect(state.codes.get(CODE)?.uses).toBe(0);

    const logged = JSON.stringify(errors.mock.calls.map((call: unknown[]) => call.map(String)));
    expect(logged).not.toContain("hunter2222");
    expect(logged).not.toContain(CODE);
    expect(logged).not.toContain(email);
  });

  it("500 and no release when Users.create timed out AFTER making the account", async () => {
    state.createError = Object.assign(new Error("request timed out"), { code: 504, type: "general_server_error" });
    state.createThenFail = true;
    const email = freshEmail();
    const response = await post({ ...BODY, email });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "failed" });
    // The lookup used the normalised address, and found the account.
    expect(state.lookups).toEqual([email]);
    expect(state.created).toHaveLength(1);
    expect(state.codes.get(CODE)?.uses).toBe(1);

    const logged = JSON.stringify(errors.mock.calls.map((call: unknown[]) => call.map(String)));
    expect(logged).toContain("not released");
    expect(logged).not.toContain("hunter2222");
    expect(logged).not.toContain(CODE);
    expect(logged).not.toContain(email);
  });

  it("500 and the code left burned when the lookup after a timeout fails too", async () => {
    state.createError = Object.assign(new Error("request timed out"), { code: 504 });
    state.listError = new Error("users down");
    const response = await post({ ...BODY, email: freshEmail() });
    expect(response.status).toBe(500);
    expect(state.codes.get(CODE)?.uses).toBe(1);
  });

  it("500, never invalid-code, when the claim cannot read its table, and no account is made", async () => {
    state.claimError = Object.assign(new Error("Table with the requested ID could not be found."), {
      code: 404,
      type: "table_not_found",
    });
    const response = await post({ ...BODY, email: freshEmail() });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "failed" });
    expect(state.created).toEqual([]);
    expect(errors).toHaveBeenCalled();
  });
});

describe("rate limits", () => {
  it("sweeps expired entries once a limiter holds many keys, so the maps stay bounded", async () => {
    // Every one of these is a distinct caller and a distinct address, which is
    // what an attacker rotating both would send. Without a sweep the maps hold
    // all of them for as long as the process lives.
    for (let n = 0; n < 1100; n++) {
      await post({ ...BODY, email: freshEmail(), code: "EA-ZZZZZZZZ" }, `10.9.${n >> 8}.${n & 255}`);
    }
    expect(Math.max(...limiters.all.map((l) => l.size))).toBeGreaterThan(1000);

    limiters.skewMs = 11 * 60_000; // past the ten minute window
    await post({ ...BODY, email: freshEmail(), code: "EA-ZZZZZZZZ" }, "10.9.200.1");
    expect(Math.max(...limiters.all.map((l) => l.size))).toBeLessThan(10);
  });

  it("refuses the 21st attempt from one address, whoever it is for", async () => {
    for (let n = 0; n < 20; n++) {
      const response = await post({ ...BODY, email: freshEmail(), code: "EA-ZZZZZZZZ" }, "203.0.113.9");
      expect(response.status).toBe(200);
    }
    const blocked = await post({ ...BODY, email: freshEmail() }, "203.0.113.9");
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({ error: "too many attempts" });
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    // Not even the real code gets through once the budget is spent.
    expect(state.created).toEqual([]);
    expect(state.codes.get(CODE)?.uses).toBe(0);
  });

  it("refuses the sixth attempt at one address, from any caller, and treats case as the same address", async () => {
    const email = freshEmail();
    for (let n = 0; n < 5; n++) {
      const response = await post({ ...BODY, email: n % 2 ? email.toUpperCase() : email, code: "EA-ZZZZZZZZ" });
      expect(response.status).toBe(200);
    }
    const blocked = await post({ ...BODY, email });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(state.created).toEqual([]);
  });

  it("does not spend budget on a body it refuses outright", async () => {
    for (let n = 0; n < 30; n++) await post({ ...BODY, email: "not-an-address" }, "203.0.113.77");
    for (let n = 0; n < 30; n++) await post({ ...BODY, name: "a@b.co" }, "203.0.113.77");
    expect((await post({ ...BODY, email: freshEmail() }, "203.0.113.77")).status).toBe(200);
  });
});

describe("notification emails (design 1a and 1b)", () => {
  const rows = () => appwrite.tables.email_outbox ?? [];

  it("queues nothing, and touches no table, while EMAIL_OUTBOX_PRODUCERS is not on", async () => {
    state.codes.set(CODE, { uses: 0, coachId: COACH, claimedBy: null });
    expect((await post({ ...BODY, email: freshEmail() })).status).toBe(200);
    expect(appwrite.writes).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it("with it on, a coach's code queues the thank-you and the coach's email, as ids only", async () => {
    process.env.EMAIL_OUTBOX_PRODUCERS = "on";
    state.codes.set(CODE, { uses: 0, coachId: COACH, claimedBy: null });
    const email = freshEmail();
    const response = await post({ ...BODY, email });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "created", linked: true });
    expect(rows().map((r) => [r.kind, r.recipient_id, r.status])).toEqual([
      ["welcome", state.created[0].userId, "pending"],
      ["access_redeemed", COACH, "pending"],
    ]);
    // No address, name or code anywhere in what was stored.
    const stored = JSON.stringify(appwrite.writes);
    expect(stored).not.toContain(email);
    expect(stored).not.toContain("Joey");
    expect(stored).not.toContain("4F7K2X9M");
    // Server-only rows: no permissions for any session.
    expect(appwrite.writes.every((w) => (w.permissions ?? []).length === 0)).toBe(true);
  });

  it("the response body is unchanged: no user id and no coach id leak to the client", async () => {
    process.env.EMAIL_OUTBOX_PRODUCERS = "on";
    state.codes.set(CODE, { uses: 0, coachId: COACH, claimedBy: null });
    const body = await (await post({ ...BODY, email: freshEmail() })).json();
    expect(Object.keys(body).sort()).toEqual(["linked", "status"]);
  });

  it("a code that names no coach queues only the thank-you", async () => {
    process.env.EMAIL_OUTBOX_PRODUCERS = "on";
    await post({ ...BODY, email: freshEmail() });
    expect(rows().map((r) => r.kind)).toEqual(["welcome"]);
  });

  it("linked:false (the link failed) queues the thank-you only", async () => {
    process.env.EMAIL_OUTBOX_PRODUCERS = "on";
    state.codes.set(CODE, { uses: 0, coachId: COACH, claimedBy: null });
    state.linkStatus = "self";
    const body = await (await post({ ...BODY, email: freshEmail() })).json();
    expect(body).toEqual({ status: "created", linked: false });
    expect(rows().map((r) => r.kind)).toEqual(["welcome"]);
  });

  it("linked-not-visible queues the thank-you only: the coach cannot see the athlete yet", async () => {
    process.env.EMAIL_OUTBOX_PRODUCERS = "on";
    state.codes.set(CODE, { uses: 0, coachId: COACH, claimedBy: null });
    state.linkStatus = "linked-not-visible";
    await post({ ...BODY, email: freshEmail() });
    expect(rows().map((r) => r.kind)).toEqual(["welcome"]);
  });

  it("an outbox that fails (v34 not applied) never fails the signup, and logs it", async () => {
    process.env.EMAIL_OUTBOX_PRODUCERS = "on";
    state.codes.set(CODE, { uses: 0, coachId: COACH, claimedBy: null });
    const original = appwrite.tables;
    // The kit's fake has no table to refuse a create on, so make the write throw.
    const { TablesDB } = (await import("node-appwrite")) as unknown as { TablesDB: { prototype: { createRow: () => Promise<never> } } };
    const spy = vi.spyOn(TablesDB.prototype, "createRow").mockRejectedValue(Object.assign(new Error("table not found"), { code: 404 }));
    const response = await post({ ...BODY, email: freshEmail() });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "created", linked: true });
    expect(state.created).toHaveLength(1);
    expect(state.codes.get(CODE)?.claimedBy).toBe(state.created[0].userId);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(errors.mock.calls.flat().filter((m: unknown) => typeof m === "string" && m.includes("could not queue"))).toHaveLength(2);
    expect(appwrite.tables).toBe(original);
  });

  it("a refused signup queues nothing", async () => {
    process.env.EMAIL_OUTBOX_PRODUCERS = "on";
    expect((await post({ ...BODY, email: freshEmail(), code: "EA-ZZZZZZZZ" })).status).toBe(200);
    expect(rows()).toEqual([]);
  });
});
