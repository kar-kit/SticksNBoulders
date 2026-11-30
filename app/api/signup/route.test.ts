// @vitest-environment node
import { routeRequest } from "../route-test-kit";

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
  linkStatus: "linked",
  claimCalls: [] as string[],
}));

vi.mock("node-appwrite", async (actual) => ({
  ...(await actual<object>()),
  Users: class {
    async create(input: { userId: string; email: string; password: string; name: string }) {
      if (state.createError) throw state.createError;
      state.created.push(input);
      return { $id: input.userId };
    }
  },
}));
vi.mock("@/appwrite/env", async () => (await import("@/app/api/route-test-kit")).fakeEnv);
vi.mock("@/appwrite/server-client", () => ({ createServerClient: () => ({}) }));
vi.mock("@/appwrite/documents/access-code-admin", () => ({
  adminAccessTables: () => ({}),
  claimAccessCode: async (_t: unknown, _db: string, typed: string) => {
    state.claimCalls.push(typed);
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
  // Unset on purpose: the gate is on by default (lib/access/flag.ts).
  delete process.env.NEXT_PUBLIC_ACCESS_CODE_GATE;
  state.codes = new Map([[CODE, { uses: 0, coachId: null, claimedBy: null }]]);
  state.created = [];
  state.links = [];
  state.createError = null;
  state.linkStatus = "linked";
  state.claimCalls = [];
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.NEXT_PUBLIC_ACCESS_CODE_GATE;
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
});

describe("creating an account", () => {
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
});

describe("rate limits", () => {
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
