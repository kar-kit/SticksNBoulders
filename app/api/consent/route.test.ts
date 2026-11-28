// @vitest-environment node
import { appwrite, jwtFor, resetAppwrite, routeRequest } from "../route-test-kit";
import { HEALTH_CONSENT_VERSION, PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal/versions";

/**
 * Recording consent. The route, consent-admin and the write helper are real;
 * only node-appwrite is replaced (route-test-kit.ts), and the fake applies
 * the queries it is sent, so "latest row per kind" is judged on real rows.
 */

vi.mock("node-appwrite", async (actual) =>
  (await import("@/app/api/route-test-kit")).fakeNodeAppwrite(await actual<object>()),
);
vi.mock("@/appwrite/env", async () => (await import("@/app/api/route-test-kit")).fakeEnv);

const { POST, GET, OPTIONS } = await import("./route");

const ME = "athlete_joey";
const OTHER = "athlete_sam";

const ACCEPT = {
  source: "welcome",
  consents: [
    { kind: "age18", version: TERMS_VERSION, granted: true },
    { kind: "terms", version: TERMS_VERSION, granted: true },
    { kind: "privacy", version: PRIVACY_VERSION, granted: true },
  ],
};
const health = (granted: boolean, source = "settings") => ({
  source,
  consents: [{ kind: "health", version: HEALTH_CONSENT_VERSION, granted }],
});

const rowsOf = (userId: string) => (appwrite.tables.consents ?? []).filter((r) => r.user_id === userId);
const post = (body: unknown, jwt?: string, ip?: string) => POST(routeRequest("/api/consent", { jwt, body, ip }));

beforeEach(() => {
  resetAppwrite();
  process.env.NEXT_PUBLIC_CONSENT_FLOW = "on";
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.NEXT_PUBLIC_CONSENT_FLOW;
  vi.restoreAllMocks();
});

describe("POST /api/consent", () => {
  it("answers 404 with the flag off, as it did before it existed, and writes nothing", async () => {
    delete process.env.NEXT_PUBLIC_CONSENT_FLOW;
    const response = await post(ACCEPT, jwtFor(ME));
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(appwrite.writes).toEqual([]);
  });

  it("answers every other method 404, flag on or off, so the path looks absent", async () => {
    for (const flag of ["on", undefined]) {
      if (flag) process.env.NEXT_PUBLIC_CONSENT_FLOW = flag;
      else delete process.env.NEXT_PUBLIC_CONSENT_FLOW;
      expect((await GET()).status).toBe(404);
      expect((await OPTIONS()).status).toBe(404);
    }
  });

  it("401 with no token, and with one Appwrite does not recognise", async () => {
    expect((await post(ACCEPT)).status).toBe(401);
    expect((await post(ACCEPT, "jwt-forged")).status).toBe(401);
    expect(appwrite.writes).toEqual([]);
  });

  it("records each kind for the JWT's user, stamped readable by them alone, at the server's time", async () => {
    const before = Date.now();
    const response = await post({ ...ACCEPT, user_id: OTHER, accepted_at: "2001-01-01T00:00:00.000Z" }, jwtFor(ME));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ status: "saved", written: 3 });
    expect(body.state.terms).toMatchObject({ kind: "terms", version: TERMS_VERSION, granted: true, source: "welcome" });

    const rows = rowsOf(ME);
    expect(rows.map((r) => r.kind).sort()).toEqual(["age18", "privacy", "terms"]);
    expect(rowsOf(OTHER)).toEqual([]);
    for (const row of rows) {
      expect(row.$permissions).toEqual([`read("user:${ME}")`]);
      expect(Date.parse(String(row.accepted_at))).toBeGreaterThanOrEqual(before);
      expect(row.source).toBe("welcome");
    }
    // Age first, so a request that dies halfway never leaves terms without it.
    expect(appwrite.writes.map((w) => w.data?.kind)).toEqual(["age18", "terms", "privacy"]);
    expect(appwrite.keylessCalls).toEqual([]);
  });

  it("refuses a terms or privacy acceptance without 18+, writing nothing", async () => {
    for (const kind of ["terms", "privacy"] as const) {
      const response = await post(
        { source: "welcome", consents: [{ kind, version: kind === "terms" ? TERMS_VERSION : PRIVACY_VERSION, granted: true }] },
        jwtFor(ME),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid", reason: "age-required" });
    }
    expect(appwrite.writes).toEqual([]);
  });

  it("refuses a version that is not today's, an unknown kind, a duplicate kind and an unknown source", async () => {
    const cases: Array<[unknown, string]> = [
      [{ source: "welcome", consents: [{ kind: "health", version: "2020-01-01", granted: true }] }, "stale-version"],
      [{ source: "welcome", consents: [{ kind: "marketing", version: TERMS_VERSION, granted: true }] }, "malformed"],
      [{ source: "welcome", consents: [...health(true).consents, ...health(true).consents] }, "duplicate-kind"],
      [{ ...health(true), source: "admin" }, "malformed"],
      [{ source: "welcome", consents: [] }, "malformed"],
    ];
    for (const [body, reason] of cases) {
      const response = await post(body, jwtFor(ME));
      expect(response.status, reason).toBe(400);
      expect((await response.json()).reason).toBe(reason);
    }
    expect(appwrite.writes).toEqual([]);
  });

  it("lets health be withdrawn and nothing else: terms end by closing the account", async () => {
    const response = await post({ source: "settings", consents: [{ kind: "terms", version: TERMS_VERSION, granted: false }] }, jwtFor(ME));
    expect(response.status).toBe(400);
    expect((await response.json()).reason).toBe("not-withdrawable");
  });

  it("writes nothing for a repeated identical grant, and says so", async () => {
    await post(ACCEPT, jwtFor(ME));
    const again = await (await post(ACCEPT, jwtFor(ME))).json();
    expect(again).toMatchObject({ status: "saved", written: 0 });
    expect(again.state.terms.granted).toBe(true);
    expect(rowsOf(ME)).toHaveLength(3);
  });

  it("appends a withdrawal as a new row and never edits or deletes the grant", async () => {
    await post(health(true, "welcome"), jwtFor(ME));
    const withdrawn = await (await post(health(false), jwtFor(ME))).json();
    expect(withdrawn.written).toBe(1);
    expect(withdrawn.state.health).toMatchObject({ granted: false, source: "settings" });
    expect(rowsOf(ME).map((r) => r.granted)).toEqual([true, false]);
    expect(appwrite.writes.every((w) => w.op === "create")).toBe(true);

    // And back on again is a third row, because it says something new.
    const regranted = await (await post(health(true), jwtFor(ME))).json();
    expect(regranted.written).toBe(1);
    expect(regranted.state.health.granted).toBe(true);
    expect(rowsOf(ME)).toHaveLength(3);
  });

  it("answers 400 for a body that is not JSON", async () => {
    expect((await post("{not json", jwtFor(ME))).status).toBe(400);
  });

  it("limits one user to 20 requests in ten minutes, whatever address they come from", async () => {
    const jwt = jwtFor("athlete_busy");
    for (let n = 0; n < 20; n += 1) expect((await post(health(n % 2 === 0), jwt)).status).toBe(200);
    const limited = await post(health(true), jwt);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  it("answers 500 and logs when Appwrite fails, rather than pretending it recorded", async () => {
    // The table itself throws on read, as an unreachable instance would.
    Object.defineProperty(appwrite.tables, "consents", {
      configurable: true,
      get() {
        throw new Error("appwrite down");
      },
    });
    const response = await post(ACCEPT, jwtFor(ME));
    expect(response.status).toBe(500);
    expect(console.error).toHaveBeenCalled();
  });
});
