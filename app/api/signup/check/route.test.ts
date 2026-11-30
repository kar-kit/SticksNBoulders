// @vitest-environment node
import { routeRequest } from "../../route-test-kit";

/**
 * POST /api/signup/check, the route: the kill switch, the body checks, the rate
 * limit and the uniform answer. The admin module is replaced by an in-memory
 * table that also records every call, so "read-only" is asserted on what was
 * called rather than on what the table ended up holding: the claim, release and
 * record functions are present and must stay unused, and so must Users.create.
 */

type Row = { uses: number; status?: "active" | "revoked"; expired?: boolean };

const state = vi.hoisted(() => ({
  codes: new Map<string, { uses: number; status?: "active" | "revoked"; expired?: boolean }>(),
  checkCalls: [] as string[],
  claimCalls: [] as string[],
  releaseCalls: [] as string[],
  recordCalls: [] as string[],
  created: [] as unknown[],
  failure: null as unknown,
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
  Users: class {
    async create(input: unknown) {
      state.created.push(input);
      return { $id: "never" };
    }
  },
}));
vi.mock("@/appwrite/env", async () => (await import("@/app/api/route-test-kit")).fakeEnv);
vi.mock("@/appwrite/server-client", () => ({ createServerClient: () => ({}) }));
vi.mock("@/appwrite/documents/access-code-admin", () => ({
  adminAccessTables: () => ({}),
  checkAccessCode: async (_t: unknown, _db: string, typed: string) => {
    state.checkCalls.push(typed);
    if (state.failure) throw state.failure;
    const row = state.codes.get(typed);
    return Boolean(row && row.uses < 1 && row.status !== "revoked" && !row.expired);
  },
  claimAccessCode: async (_t: unknown, _db: string, typed: string) => {
    state.claimCalls.push(typed);
    return { status: "invalid-code" };
  },
  releaseAccessCode: async (_t: unknown, _db: string, code: string) => {
    state.releaseCalls.push(code);
  },
  recordClaimant: async (_t: unknown, _db: string, code: string) => {
    state.recordCalls.push(code);
  },
}));

const route = await import("./route");
const { POST } = route;

const CODE = "EA-4F7K2X9M";
const post = (body: unknown, ip?: string) => POST(routeRequest("/api/signup/check", { body, ip }));

let fresh = 0;
/** The limiter lives as long as the module, so each test that counts spends from its own address. */
const freshIp = () => `198.51.100.${++fresh}`;

beforeEach(() => {
  // Unset on purpose: the gate is on by default.
  delete process.env.NEXT_PUBLIC_ACCESS_CODE_GATE;
  state.codes = new Map<string, Row>([[CODE, { uses: 0 }]]);
  state.checkCalls = [];
  state.claimCalls = [];
  state.releaseCalls = [];
  state.recordCalls = [];
  state.created = [];
  state.failure = null;
  limiters.skewMs = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.NEXT_PUBLIC_ACCESS_CODE_GATE;
  vi.restoreAllMocks();
});

/** Nothing here may ever write. */
const noMutation = () => {
  expect(state.claimCalls).toEqual([]);
  expect(state.releaseCalls).toEqual([]);
  expect(state.recordCalls).toEqual([]);
  expect(state.created).toEqual([]);
};

describe("with the kill switch set (NEXT_PUBLIC_ACCESS_CODE_GATE=off)", () => {
  it("answers 404 with no body and looks nothing up", async () => {
    process.env.NEXT_PUBLIC_ACCESS_CODE_GATE = "off";
    const response = await post({ code: CODE }, freshIp());
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(state.checkCalls).toEqual([]);
  });

  it("answers 404 for a malformed body too: the switch is checked before anything is read", async () => {
    process.env.NEXT_PUBLIC_ACCESS_CODE_GATE = "off";
    expect((await post("not json")).status).toBe(404);
  });
});

describe("with the gate on, which is the default", () => {
  it.each([undefined, "", "on", "OFF", " off", "false"])("is open for %j", async (value) => {
    if (value === undefined) delete process.env.NEXT_PUBLIC_ACCESS_CODE_GATE;
    else process.env.NEXT_PUBLIC_ACCESS_CODE_GATE = value;
    expect((await post({ code: CODE }, freshIp())).status).toBe(200);
  });
});

describe("every other method answers 404, kill switch set or not", () => {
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

describe("a live code", () => {
  it("is valid, and never cached", async () => {
    const response = await post({ code: CODE }, freshIp());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ valid: true });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("is read as it was typed, and handed to the core normalised", async () => {
    const response = await post({ code: "  ea 4f7k2x9m " }, freshIp());
    expect(await response.json()).toEqual({ valid: true });
    expect(state.checkCalls).toEqual([CODE]);
  });

  it("is not spent by being checked, however often", async () => {
    const ip = freshIp();
    for (let n = 0; n < 5; n++) expect(await (await post({ code: CODE }, ip)).json()).toEqual({ valid: true });
    expect(state.codes.get(CODE)?.uses).toBe(0);
    noMutation();
  });
});

describe("every refusal is the same answer", () => {
  it("answers one thing for an unknown, a malformed, an expired, a revoked and a used code", async () => {
    state.codes.set("EA-3XPR3D2K", { uses: 0, expired: true });
    state.codes.set("EA-7EV0K3D2", { uses: 0, status: "revoked" });
    state.codes.set("EA-5SED5ED4", { uses: 1 });
    const answers: Array<{ status: number; body: unknown; cache: string | null }> = [];
    for (const code of ["EA-ZZZZZZZZ", "junk", "", "EA-3XPR3D2K", "EA-7EV0K3D2", "EA-5SED5ED4"]) {
      const response = await post({ code }, freshIp());
      answers.push({ status: response.status, body: await response.json(), cache: response.headers.get("Cache-Control") });
    }
    expect(answers).toEqual(Array(6).fill({ status: 200, body: { valid: false }, cache: "no-store" }));
    expect(Object.keys(answers[0].body as object)).toEqual(["valid"]);
    noMutation();
  });

  it("does not look a malformed code up at all", async () => {
    for (const code of ["junk", "", "EA-4F7K2X9", "EA-4F7K2X9MM", "EA-4F7K2X9I"]) await post({ code }, freshIp());
    expect(state.checkCalls).toEqual([]);
  });
});

describe("a body it cannot use", () => {
  it.each([
    ["not JSON", "not json"],
    ["JSON null", "null"],
    ["a number", "7"],
    ["no code", {}],
    ["a code that is not a string", { code: 7 }],
    ["a code that is an array", { code: [CODE] }],
    ["a code far longer than any code", { code: "x".repeat(65) }],
  ])("400 for %s, with nothing looked up and nothing mutated", async (_label, body) => {
    const response = await post(body, freshIp());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "bad request" });
    expect(state.checkCalls).toEqual([]);
    noMutation();
  });
});

describe("rate limit", () => {
  it("refuses the 21st lookup from one address with a 429 and a Retry-After, and looks nothing up for it", async () => {
    const ip = freshIp();
    for (let n = 0; n < 20; n++) expect((await post({ code: "EA-ZZZZZZZZ" }, ip)).status).toBe(200);
    expect(state.checkCalls).toHaveLength(20);

    const blocked = await post({ code: CODE }, ip);
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({ error: "too many attempts" });
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(blocked.headers.get("Cache-Control")).toBe("no-store");
    expect(state.checkCalls).toHaveLength(20);
    noMutation();
  });

  it("sweeps expired entries once the limiter holds many addresses, so the map stays bounded", async () => {
    // A distinct caller address per request, as an attacker rotating them would
    // send. Without a sweep the map keeps every one for the life of the process.
    for (let n = 0; n < 1100; n++) await post({ code: "EA-ZZZZZZZZ" }, `10.8.${n >> 8}.${n & 255}`);
    expect(Math.max(...limiters.all.map((l) => l.size))).toBeGreaterThan(1000);

    limiters.skewMs = 11 * 60_000; // past the ten minute window
    await post({ code: "EA-ZZZZZZZZ" }, "10.8.200.1");
    expect(Math.max(...limiters.all.map((l) => l.size))).toBeLessThan(10);
  });

  it("counts each address on its own", async () => {
    const busy = freshIp();
    for (let n = 0; n < 21; n++) await post({ code: "EA-ZZZZZZZZ" }, busy);
    expect((await post({ code: CODE }, freshIp())).status).toBe(200);
  });

  it("spends no budget on a body it refuses outright, or on something that cannot be a code", async () => {
    const ip = freshIp();
    for (let n = 0; n < 30; n++) await post("not json", ip);
    for (let n = 0; n < 30; n++) await post({ code: "junk" }, ip);
    for (let n = 0; n < 30; n++) await post({ code: 7 }, ip);
    const response = await post({ code: CODE }, ip);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ valid: true });
  });
});

describe("when the database is down", () => {
  it("is a 500, never valid: false, when the table is missing: a 404 that is not row_not_found is a fault", async () => {
    state.failure = Object.assign(new Error("Table with the requested ID could not be found."), {
      code: 404,
      type: "table_not_found",
    });
    const response = await post({ code: CODE }, freshIp());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "failed" });
    noMutation();
  });

  it("is a 500, never valid: false, so an outage is not shown as a wrong code, and logs no code", async () => {
    state.failure = Object.assign(new Error("Appwrite is down"), { code: 503 });
    const response = await post({ code: CODE }, freshIp());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "failed" });
    const logged = JSON.stringify((console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => c.map(String)));
    expect(logged).not.toContain(CODE);
    noMutation();
  });
});
