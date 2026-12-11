// @vitest-environment node
import { emailPrefsPermissions } from "@/appwrite/documents/policy";
import { appwrite, jwtFor, resetAppwrite, routeRequest } from "../route-test-kit";

/**
 * /api/email-prefs (schema v34). The route, the admin module and the write
 * helper are real; only node-appwrite is replaced. Whose switches change must
 * come from the token alone: a row here decides who is emailed.
 */

vi.mock("node-appwrite", async (actual) =>
  (await import("@/app/api/route-test-kit")).fakeNodeAppwrite(await actual<object>()),
);
vi.mock("@/appwrite/env", async () => (await import("@/app/api/route-test-kit")).fakeEnv);

const { GET, PUT } = await import("./route");
const { TablesDB } = await import("node-appwrite");

const ATHLETE = "athlete_sam";
const OTHER = "athlete_alex";

const get = (user?: string) => GET(routeRequest("/api/email-prefs", { method: "GET", ...(user ? { jwt: jwtFor(user) } : {}) }));
const put = (user: string | undefined, body: unknown) =>
  PUT(routeRequest("/api/email-prefs", { method: "PUT", body, ...(user ? { jwt: jwtFor(user) } : {}) }));
const rows = () => appwrite.tables.email_prefs ?? [];

beforeEach(() => {
  resetAppwrite();
  appwrite.tables.email_prefs = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/email-prefs", () => {
  it("401 with no token", async () => {
    expect((await get()).status).toBe(401);
  });

  it("answers every switch on when the user never changed one, and writes nothing", async () => {
    const response = await get(ATHLETE);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.stored).toBe(true);
    expect(body.prefs.on).toBe(true);
    expect(Object.values(body.prefs.kinds)).toEqual(Array(7).fill(true));
    // The weekly summary is on by default (design G4).
    expect(body.prefs.kinds.weekly_summary).toBe(true);
    expect(appwrite.writes).toEqual([]);
  });

  it("reads the caller's own row and never somebody else's", async () => {
    await put(OTHER, { on: false });
    await put(ATHLETE, { kinds: { weekly_summary: false } });
    const mine = await (await get(ATHLETE)).json();
    expect(mine.prefs.on).toBe(true);
    expect(mine.prefs.kinds.weekly_summary).toBe(false);
    const theirs = await (await get(OTHER)).json();
    expect(theirs.prefs.on).toBe(false);
    expect(theirs.prefs.kinds.weekly_summary).toBe(true);
  });

  it("reads with the API key only, never a session client of the caller", async () => {
    await get(ATHLETE);
    expect(appwrite.keylessCalls).toEqual([]);
    expect(appwrite.adminReads).toContain("email_prefs");
  });

  it("answers the defaults, flagged as not stored, while schema v34 is not applied", async () => {
    vi.spyOn(TablesDB.prototype, "listRows").mockRejectedValueOnce(
      Object.assign(new Error("Table with the requested ID could not be found."), { code: 404, type: "table_not_found" }),
    );
    const body = await (await get(ATHLETE)).json();
    expect(body.stored).toBe(false);
    expect(body.prefs.on).toBe(true);
  });
});

describe("PUT /api/email-prefs", () => {
  it("401 with no token, storing nothing", async () => {
    expect((await put(undefined, { on: false })).status).toBe(401);
    expect(rows()).toEqual([]);
  });

  it("creates the user's row at their own id, every switch written, stamped readable by them alone", async () => {
    const response = await put(ATHLETE, { kinds: { weekly_summary: false } });
    expect(response.status).toBe(200);
    expect(rows()).toHaveLength(1);
    const row = rows()[0];
    expect(row.$id).toBe(ATHLETE);
    expect(row).toMatchObject({
      user_id: ATHLETE,
      email_on: true,
      em_weekly_summary: false,
      em_access_redeemed: true,
      em_workout_completed: true,
      em_clips_ready: true,
      em_program_updated: true,
      em_comment: true,
      em_thread_reply: true,
      updated_via: "settings",
    });
    expect(typeof row.updated_at).toBe("string");
    expect(row.$permissions).toEqual(emailPrefsPermissions({ userId: ATHLETE }));
    expect(row.$permissions).toEqual([`read("user:${ATHLETE}")`]);
  });

  it("merges a later change over the stored row, so one switch never resets another", async () => {
    await put(ATHLETE, { kinds: { weekly_summary: false } });
    await put(ATHLETE, { kinds: { comment: false } });
    const row = rows()[0];
    expect(rows()).toHaveLength(1);
    expect(row).toMatchObject({ em_weekly_summary: false, em_comment: false, email_on: true });
    const body = await (await put(ATHLETE, { on: false })).json();
    expect(body.prefs).toMatchObject({ on: false });
    expect(body.prefs.kinds).toMatchObject({ weekly_summary: false, comment: false, thread_reply: true });
  });

  it("takes the user from the token: a user_id in the body is refused, and nobody else's row changes", async () => {
    await put(OTHER, { on: true });
    const response = await put(ATHLETE, { user_id: OTHER, on: false });
    expect(response.status).toBe(400);
    const other = rows().find((r) => r.$id === OTHER)!;
    expect(other.email_on).toBe(true);
    expect(rows().find((r) => r.$id === ATHLETE)).toBeUndefined();
  });

  it.each([
    ["an empty body", {}],
    ["an empty kinds object", { kinds: {} }],
    ["an unknown switch", { kinds: { everything: false } }],
    ["a non-boolean", { on: "no" }],
    ["a non-boolean kind", { kinds: { comment: 0 } }],
    ["an extra top-level key", { on: false, extra: 1 }],
    ["an array", [true]],
  ])("400 for %s, writing nothing", async (_name, body) => {
    expect((await put(ATHLETE, body)).status).toBe(400);
    expect(rows()).toEqual([]);
  });

  it("400 for a body that is not JSON", async () => {
    expect((await put(ATHLETE, "not json")).status).toBe(400);
  });

  it("resolves two requests racing to create the first row: the loser merges over the winner, neither change is lost", async () => {
    const real = TablesDB.prototype.createRow as unknown as (this: unknown, params: { data: Record<string, unknown> }) => Promise<unknown>;
    vi.spyOn(TablesDB.prototype, "createRow").mockImplementationOnce((async function (this: unknown, params: { data: Record<string, unknown> }) {
      // The other request's create lands between our read and our create.
      await real.call(this, { ...params, data: { ...params.data, em_comment: false } });
      return real.call(this, params);
    }) as never);
    const response = await put(ATHLETE, { kinds: { weekly_summary: false } });
    expect(response.status).toBe(200);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ em_weekly_summary: false, em_comment: false });
  });

  it("503 while schema v34 is not applied, so Me says it could not save instead of pretending", async () => {
    vi.spyOn(TablesDB.prototype, "listRows").mockRejectedValueOnce(
      Object.assign(new Error("Table with the requested ID could not be found."), { code: 404, type: "table_not_found" }),
    );
    expect((await put(ATHLETE, { on: false })).status).toBe(503);
  });

  it("500 on any other failure, logging a fixed line with no address, id or body in it", async () => {
    vi.spyOn(TablesDB.prototype, "listRows").mockRejectedValueOnce(new Error(`boom for ${ATHLETE} sam@example.com`));
    const response = await put(ATHLETE, { on: false });
    expect(response.status).toBe(500);
    const logged = JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls);
    expect(logged).not.toContain(ATHLETE);
    expect(logged).not.toContain("example.com");
  });

  it("429 once a user has made too many changes in the window", async () => {
    let last = 200;
    for (let i = 0; i < 61; i += 1) last = (await put(ATHLETE, { on: i % 2 === 0 })).status;
    expect(last).toBe(429);
  });
});
