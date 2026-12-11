// @vitest-environment node
import { appwrite, jwtFor, resetAppwrite, routeRequest, type Row } from "../route-test-kit";

/**
 * Setting and removing reference maxes. The route and reference-max-admin are
 * real; only node-appwrite is replaced (see route-test-kit.ts). The body names
 * an athlete -- a coach writes for theirs -- so the boundary is the active
 * link between the token's user and that athlete.
 */

vi.mock("node-appwrite", async (actual) =>
  (await import("@/app/api/route-test-kit")).fakeNodeAppwrite(await actual<object>()),
);
vi.mock("@/appwrite/env", async () => (await import("@/app/api/route-test-kit")).fakeEnv);

const { POST, DELETE } = await import("./route");

const ATHLETE = "athlete_joey";
const COACH = "coach_ruairi";
const STRANGER = "user_stranger";

const max = { athleteId: ATHLETE, exerciseId: "squat", kind: "tested", valueKg: 180 };
const maxesOf = (athleteId: string) => (appwrite.tables.reference_maxes ?? []).filter((r) => r.athlete_id === athleteId);
const existing: Row = { $id: "max_1", athlete_id: ATHLETE, exercise_id: "squat", kind: "tested", value_kg: 170 };

beforeEach(() => {
  resetAppwrite();
  vi.spyOn(console, "error").mockImplementation(() => {});
  appwrite.tables.coach_athlete_links = [
    { $id: "link_1", coach_id: COACH, athlete_id: ATHLETE, status: "active" },
    { $id: "link_2", coach_id: STRANGER, athlete_id: ATHLETE, status: "revoked" },
  ];
  appwrite.tables.reference_maxes = [{ ...existing }];
});
afterEach(() => vi.restoreAllMocks());

describe("POST /api/reference-max", () => {
  it("401 with no token, writing nothing", async () => {
    expect((await POST(routeRequest("/api/reference-max", { body: max }))).status).toBe(401);
    expect(appwrite.writes).toEqual([]);
  });

  it("401 with a token Appwrite does not recognise", async () => {
    expect((await POST(routeRequest("/api/reference-max", { jwt: "jwt-forged", body: max }))).status).toBe(401);
    expect(appwrite.writes).toEqual([]);
  });

  it("lets the athlete's active coach set it", async () => {
    const response = await POST(routeRequest("/api/reference-max", { jwt: jwtFor(COACH), body: max }));
    expect(await response.json()).toMatchObject({ status: "created" });
    expect(maxesOf(ATHLETE)).toHaveLength(2);
  });

  it("refuses a caller with no active link to the athlete named", async () => {
    // STRANGER's link was revoked; a revoked coach is a stranger.
    const response = await POST(routeRequest("/api/reference-max", { jwt: jwtFor(STRANGER), body: max }));
    expect(response.status).toBe(403);
    expect(appwrite.writes).toEqual([]);
  });
});

describe("DELETE /api/reference-max", () => {
  const remove = (jwt?: string) =>
    DELETE(routeRequest("/api/reference-max?id=max_1", { method: "DELETE", jwt }));

  it("401 with no token, deleting nothing", async () => {
    expect((await remove()).status).toBe(401);
    expect(maxesOf(ATHLETE)).toHaveLength(1);
  });

  it("refuses a stranger: whose row it is comes from the row, not the caller", async () => {
    expect((await remove(jwtFor(STRANGER))).status).toBe(403);
    expect(maxesOf(ATHLETE)).toHaveLength(1);
  });

  it("refuses the athlete a number a coach set, and the row stays", async () => {
    // `existing` carries no self-reported marker: it is not the athlete's own word.
    expect((await remove(jwtFor(ATHLETE))).status).toBe(403);
    expect(maxesOf(ATHLETE)).toHaveLength(1);
  });

  it("lets the athlete remove their own self-reported row", async () => {
    appwrite.tables.reference_maxes = [{ ...existing, source: "self_reported", recorded_by: ATHLETE }];
    expect(await (await remove(jwtFor(ATHLETE))).json()).toEqual({ status: "removed" });
    expect(maxesOf(ATHLETE)).toEqual([]);
  });

  it("lets a linked coach remove a number they set", async () => {
    expect(await (await remove(jwtFor(COACH))).json()).toEqual({ status: "removed" });
    expect(maxesOf(ATHLETE)).toEqual([]);
  });
});

describe("POST /api/reference-max, self-reported (v33)", () => {
  const squat: Row = { $id: "squat", name: "Squat", normalised_name: "squat", is_global: true };
  const bench: Row = { $id: "bench", name: "Bench Press", normalised_name: "bench press", is_global: true };
  const report = { athleteId: ATHLETE, exerciseId: "bench", kind: "tested", valueKg: 150, source: "self_reported" };

  beforeEach(() => {
    appwrite.tables.exercises = [squat, bench];
  });

  it("stores the athlete's own word with the marker, as a tested row they recorded", async () => {
    const response = await POST(routeRequest("/api/reference-max", { jwt: jwtFor(ATHLETE), body: report }));
    expect(await response.json()).toMatchObject({ status: "created" });
    expect(maxesOf(ATHLETE).find((r) => r.exercise_id === "bench")).toMatchObject({
      kind: "tested",
      value_kg: 150,
      source: "self_reported",
      recorded_by: ATHLETE,
    });
  });

  it("refuses a coach reporting on an athlete's behalf, writing nothing", async () => {
    const response = await POST(routeRequest("/api/reference-max", { jwt: jwtFor(COACH), body: report }));
    expect(response.status).toBe(403);
    expect(maxesOf(ATHLETE)).toHaveLength(1);
  });

  it("answers 409 and writes nothing when the lift already has a row from anyone", async () => {
    // `existing` is a coach-era tested squat row: the squat is taken.
    const response = await POST(
      routeRequest("/api/reference-max", { jwt: jwtFor(ATHLETE), body: { ...report, exerciseId: "squat" } }),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "exists" });
    expect(maxesOf(ATHLETE)).toHaveLength(1);
  });

  it("refuses a second report of the same lift, so a double tap or a replay writes one row", async () => {
    const first = await POST(routeRequest("/api/reference-max", { jwt: jwtFor(ATHLETE), body: report }));
    const second = await POST(routeRequest("/api/reference-max", { jwt: jwtFor(ATHLETE), body: report }));
    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    expect(maxesOf(ATHLETE).filter((r) => r.exercise_id === "bench")).toHaveLength(1);
  });

  it("refuses over 600 kg with the server's reason", async () => {
    const response = await POST(
      routeRequest("/api/reference-max", { jwt: jwtFor(ATHLETE), body: { ...report, valueKg: 601 } }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid", reason: expect.stringContaining("600") });
  });

  it("refuses a marker it does not know, and a marker on a training max", async () => {
    for (const body of [
      { ...report, source: "coach_verified" },
      { ...report, kind: "training" },
    ]) {
      const response = await POST(routeRequest("/api/reference-max", { jwt: jwtFor(ATHLETE), body }));
      expect(response.status).toBe(400);
    }
    expect(maxesOf(ATHLETE)).toHaveLength(1);
  });

  it("lets a linked coach delete the athlete's reported row", async () => {
    await POST(routeRequest("/api/reference-max", { jwt: jwtFor(ATHLETE), body: report }));
    const rowId = maxesOf(ATHLETE).find((r) => r.exercise_id === "bench")!.$id;
    expect((await DELETE(routeRequest(`/api/reference-max?id=${rowId}`, { method: "DELETE", jwt: jwtFor(COACH) }))).status).toBe(200);
    expect(maxesOf(ATHLETE).find((r) => r.exercise_id === "bench")).toBeUndefined();
  });

  it("lets the athlete delete their own reported row to fix a typo, and the lift is open again", async () => {
    await POST(routeRequest("/api/reference-max", { jwt: jwtFor(ATHLETE), body: report }));
    const rowId = maxesOf(ATHLETE).find((r) => r.exercise_id === "bench")!.$id;
    expect((await DELETE(routeRequest(`/api/reference-max?id=${rowId}`, { method: "DELETE", jwt: jwtFor(ATHLETE) }))).status).toBe(200);
    const again = await POST(routeRequest("/api/reference-max", { jwt: jwtFor(ATHLETE), body: report }));
    expect(again.status).toBe(200);
  });
});
