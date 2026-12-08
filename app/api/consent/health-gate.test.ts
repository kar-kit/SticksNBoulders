// @vitest-environment node
import { appwrite, jwtFor, readableBy, resetAppwrite, routeRequest } from "../route-test-kit";
import { HEALTH_CONSENT_VERSION } from "@/lib/legal/versions";
import { bodyweightPermissions, setPermissions, sessionPermissions, videoPermissions } from "@/appwrite/documents/policy";

/**
 * The health-consent gate through the real routes, with only node-appwrite
 * replaced. The coach in these tests holds a real-looking JWT and asks
 * Appwrite directly, the way a client that skips the UI would, and the fake
 * answers by the stamped permissions.
 */

vi.mock("node-appwrite", async (actual) =>
  (await import("@/app/api/route-test-kit")).fakeNodeAppwrite(await actual<object>()),
);
vi.mock("@/appwrite/env", async () => (await import("@/app/api/route-test-kit")).fakeEnv);

const consent = await import("./route");
const sync = await import("./sync/route");
const deleteHeld = await import("./delete-held/route");

const ME = "athlete_joey";
const COACH = "coach_ruairi";

const withdraw = (granted: boolean) => ({
  source: "settings",
  consents: [{ kind: "health", version: HEALTH_CONSENT_VERSION, granted }],
});

function seed() {
  appwrite.teams[`circle_${ME}`] = [
    { userId: ME, roles: ["owner"] },
    { userId: COACH, roles: ["coach"] },
  ];
  appwrite.tables.bodyweight_entries = [
    { $id: `${ME}_20261201`, athlete_id: ME, weight_kg: 90, measured_on: "2026-12-01", $permissions: bodyweightPermissions({ athleteId: ME }) },
  ];
  appwrite.tables.sets = [
    { $id: "s1", athlete_id: ME, load_kg: 100, reps: 5, notes: "Left knee twinged", video_file_id: "clip1", video_poster_id: null, video_proxy_id: null, $permissions: setPermissions({ athleteId: ME }) },
  ];
  appwrite.tables.sessions = [
    { $id: "ses1", athlete_id: ME, notes: "Slept badly", $permissions: sessionPermissions({ athleteId: ME }) },
  ];
  appwrite.files.set("set_videos/clip1", { bucketId: "set_videos", $id: "clip1", $permissions: videoPermissions({ athleteId: ME }) });
  jwtFor(ME);
  jwtFor(COACH);
}

/**
 * What the coach gets by asking Appwrite directly with their own session: the
 * rows of `table` whose stamp lets the coach read them. The fake applies the
 * same rule to its own TablesDB reads (route-test-kit `reader`), and a test
 * file may not construct TablesDB (appwrite/documents/guard.test.ts).
 */
async function coachReads(table: string) {
  return (appwrite.tables[table] ?? []).filter((row) => readableBy(row, COACH)).map((row) => ({ ...row })) as Array<Record<string, unknown>>;
}

describe("flag on", () => {
  beforeEach(() => {
    resetAppwrite();
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    seed();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("withdrawing hides bodyweight, notes and the clip from a coach who asks Appwrite directly, and deletes nothing", async () => {
    // Before: the coach reads all of it.
    expect(await coachReads("bodyweight_entries")).toHaveLength(1);
    expect((await coachReads("sets"))[0].notes).toBe("Left knee twinged");

    const res = await consent.POST(routeRequest("/api/consent", { jwt: `jwt-${ME}`, body: withdraw(false) }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.sync).toEqual({ direction: "withhold", complete: true });

    expect(await coachReads("bodyweight_entries")).toEqual([]);
    const [set] = await coachReads("sets");
    expect(set).toMatchObject({ load_kg: 100, reps: 5 });
    expect(set.notes ?? null).toBeNull();
    expect(set.video_file_id ?? null).toBeNull();
    expect((await coachReads("sessions"))[0].notes ?? null).toBeNull();
    expect(await coachReads("health_holds")).toEqual([]);
    expect(readableBy({ $permissions: appwrite.files.get("set_videos/clip1")!.$permissions } as never, COACH)).toBe(false);

    // Nothing deleted: the athlete has all of it, and no row was deleted.
    expect(appwrite.tables.bodyweight_entries).toHaveLength(1);
    expect(appwrite.tables.health_holds.map((h) => h.$id).sort()).toEqual(["s1", "ses1"]);
    expect(appwrite.writes.some((w) => w.op === "delete")).toBe(false);
    // The consent row is the evidence, written first.
    expect(appwrite.tables.consents).toHaveLength(1);
  });

  it("granting again restores everything", async () => {
    await consent.POST(routeRequest("/api/consent", { jwt: `jwt-${ME}`, body: withdraw(false) }));
    const res = await consent.POST(routeRequest("/api/consent", { jwt: `jwt-${ME}`, body: withdraw(true) }));
    expect((await res.json()).sync).toEqual({ direction: "restore", complete: true });
    expect(await coachReads("bodyweight_entries")).toHaveLength(1);
    expect((await coachReads("sets"))[0]).toMatchObject({ notes: "Left knee twinged", video_file_id: "clip1" });
    expect(readableBy({ $permissions: appwrite.files.get("set_videos/clip1")!.$permissions } as never, COACH)).toBe(true);
    expect(appwrite.tables.health_holds).toEqual([]);
  });

  it("a repeated identical change writes no consent row and runs no sync", async () => {
    await consent.POST(routeRequest("/api/consent", { jwt: `jwt-${ME}`, body: withdraw(false) }));
    const writes = appwrite.writes.length;
    const res = await consent.POST(routeRequest("/api/consent", { jwt: `jwt-${ME}`, body: withdraw(false) }));
    expect((await res.json()).written).toBe(0);
    expect(appwrite.writes.length).toBe(writes);
  });

  it("a change to anything but health runs no sync", async () => {
    const res = await consent.POST(
      routeRequest("/api/consent", {
        jwt: `jwt-${ME}`,
        body: { source: "welcome", consents: [{ kind: "age18", version: (await import("@/lib/legal/versions")).TERMS_VERSION, granted: true }] },
      }),
    );
    expect((await res.json()).sync).toBeUndefined();
    expect((await coachReads("bodyweight_entries"))).toHaveLength(1);
  });

  it("the sync route hides an account that never agreed (rows stored before the gate), and only hides", async () => {
    const res = await sync.POST(routeRequest("/api/consent/sync", { jwt: `jwt-${ME}` }));
    expect(await res.json()).toEqual({ status: "ok", sync: { direction: "withhold", complete: true } });
    expect(await coachReads("bodyweight_entries")).toEqual([]);
  });

  it("the sync route takes the user from the JWT and cannot be pointed at somebody else", async () => {
    appwrite.tables.bodyweight_entries.push({ $id: "athlete_sam_20261201", athlete_id: "athlete_sam", weight_kg: 70, $permissions: bodyweightPermissions({ athleteId: "athlete_sam" }) });
    jwtFor("athlete_sam");
    await sync.POST(routeRequest("/api/consent/sync", { jwt: "jwt-athlete_sam", body: { user_id: ME } }));
    const mine = appwrite.tables.bodyweight_entries.find((r) => r.athlete_id === ME)!;
    expect(mine.$permissions).toEqual(bodyweightPermissions({ athleteId: ME }));
  });

  it("is refused without a session", async () => {
    expect((await sync.POST(routeRequest("/api/consent/sync"))).status).toBe(401);
    expect(appwrite.writes).toEqual([]);
  });

  it("answers every other method on the sync route with a bare 404", async () => {
    for (const method of ["GET", "PUT", "PATCH", "DELETE", "OPTIONS"] as const) {
      const res = await (sync as unknown as Record<string, (r: Request) => Promise<Response>>)[method](routeRequest("/api/consent/sync", { method, jwt: `jwt-${ME}` }));
      expect(res.status).toBe(404);
    }
  });
});

describe("delete what's held now (B1)", () => {
  beforeEach(() => {
    resetAppwrite();
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    seed();
  });
  afterEach(() => vi.unstubAllEnvs());

  const post = (jwt = `jwt-${ME}`) => deleteHeld.POST(routeRequest("/api/consent/delete-held", { jwt }));

  it("refuses while the consent is held, and deletes nothing", async () => {
    await consent.POST(routeRequest("/api/consent", { jwt: `jwt-${ME}`, body: withdraw(true) }));
    const writes = appwrite.writes.length;
    const res = await post();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "consent-held" });
    expect(appwrite.writes.length).toBe(writes);
    expect(appwrite.files.has("set_videos/clip1")).toBe(true);
  });

  it("after a withdrawal, deletes the holds, the weigh-ins and the clip, and keeps the consent history and the sets", async () => {
    await consent.POST(routeRequest("/api/consent", { jwt: `jwt-${ME}`, body: withdraw(false) }));
    expect(appwrite.tables.health_holds).toHaveLength(2);
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", complete: true, removed: true });
    expect(appwrite.tables.health_holds).toEqual([]);
    expect(appwrite.tables.bodyweight_entries).toEqual([]);
    expect(appwrite.files.has("set_videos/clip1")).toBe(false);
    expect(appwrite.tables.sets).toHaveLength(1);
    expect(appwrite.tables.sessions).toHaveLength(1);
    // The consent rows are the evidence and are never deleted.
    expect(appwrite.tables.consents).toHaveLength(1);
    expect(await coachReads("health_holds")).toEqual([]);
    expect(await coachReads("bodyweight_entries")).toEqual([]);
  });

  it("a second call finds nothing and says so", async () => {
    await consent.POST(routeRequest("/api/consent", { jwt: `jwt-${ME}`, body: withdraw(false) }));
    await post();
    expect(await (await post()).json()).toEqual({ status: "ok", complete: true, removed: false });
  });

  it("takes the user from the JWT: somebody else's session cannot delete mine", async () => {
    await consent.POST(routeRequest("/api/consent", { jwt: `jwt-${ME}`, body: withdraw(false) }));
    jwtFor("athlete_sam");
    await deleteHeld.POST(routeRequest("/api/consent/delete-held", { jwt: "jwt-athlete_sam", body: { user_id: ME } }));
    expect(appwrite.tables.health_holds).toHaveLength(2);
    expect(appwrite.tables.bodyweight_entries).toHaveLength(1);
  });

  it("withholds first, for an account that never agreed and was never synced, then deletes: the coach cannot read anything in between or after", async () => {
    // Nothing is withheld yet: the coach reads the lot.
    expect(await coachReads("bodyweight_entries")).toHaveLength(1);
    const res = await post();
    expect(await res.json()).toMatchObject({ status: "ok", complete: true, removed: true });
    expect(appwrite.tables.bodyweight_entries).toHaveLength(0);
    expect(appwrite.files.has("set_videos/clip1")).toBe(false);
    expect((await coachReads("sets"))[0].notes ?? null).toBeNull();
    expect((await coachReads("sessions"))[0].notes ?? null).toBeNull();
    expect(appwrite.tables.health_holds ?? []).toHaveLength(0);
  });

  it("answers incomplete and deletes nothing while the withhold pass has not finished", async () => {
    const clip = appwrite.files.get("set_videos/clip1")!;
    const stamp = clip.$permissions;
    // The re-stamp of the clip fails, so the coach could still read it.
    Object.defineProperty(clip, "$permissions", {
      get: () => stamp,
      set: () => {
        throw new Error("storage down");
      },
      enumerable: true,
    });
    const res = await post();
    expect(await res.json()).toEqual({ status: "ok", complete: false, removed: false });
    expect(appwrite.tables.bodyweight_entries).toHaveLength(1);
    expect(appwrite.files.has("set_videos/clip1")).toBe(true);
    expect(stamp).toEqual(videoPermissions({ athleteId: ME }));
  });

  it("is refused without a session, and answers every other method with a bare 404", async () => {
    expect((await deleteHeld.POST(routeRequest("/api/consent/delete-held"))).status).toBe(401);
    for (const method of ["GET", "PUT", "PATCH", "DELETE", "OPTIONS"] as const) {
      const res = await (deleteHeld as unknown as Record<string, (r: Request) => Promise<Response>>)[method](routeRequest("/api/consent/delete-held", { method, jwt: `jwt-${ME}` }));
      expect(res.status).toBe(404);
    }
    expect(appwrite.writes).toEqual([]);
  });
});

describe("flag off (production)", () => {
  beforeEach(() => {
    resetAppwrite();
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "");
    seed();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("both routes answer 404 and nothing is read or written", async () => {
    const a = await consent.POST(routeRequest("/api/consent", { jwt: `jwt-${ME}`, body: withdraw(false) }));
    const b = await sync.POST(routeRequest("/api/consent/sync", { jwt: `jwt-${ME}` }));
    const c = await deleteHeld.POST(routeRequest("/api/consent/delete-held", { jwt: `jwt-${ME}` }));
    expect([a.status, b.status, c.status]).toEqual([404, 404, 404]);
    expect(appwrite.writes).toEqual([]);
    expect(appwrite.adminReads).toEqual([]);
  });

  it("the coach still sees exactly what they saw before B1", async () => {
    expect(await coachReads("bodyweight_entries")).toHaveLength(1);
    expect((await coachReads("sets"))[0]).toMatchObject({ notes: "Left knee twinged", video_file_id: "clip1" });
    expect((await coachReads("sessions"))[0].notes).toBe("Slept badly");
  });
});

describe("the file scan ceiling through the routes (round-4 N1)", () => {
  beforeEach(() => {
    resetAppwrite();
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    seed();
    // Other athletes' files sort first and fill the per-request ceiling.
    for (let i = 0; i < 3_100; i += 1) {
      const id = `a${String(i).padStart(6, "0")}`;
      appwrite.files.set(`set_videos/${id}`, { bucketId: "set_videos", $id: id, $permissions: videoPermissions({ athleteId: "someone_else" }) });
    }
    appwrite.files.set("set_videos/zz_orphan", { bucketId: "set_videos", $id: "zz_orphan", $permissions: videoPermissions({ athleteId: ME }) });
  });
  afterEach(() => vi.unstubAllEnvs());

  const orphanReadable = () => readableBy(appwrite.files.get("set_videos/zz_orphan") as never, COACH);
  const syncPost = (body?: unknown) => sync.POST(routeRequest("/api/consent/sync", { jwt: `jwt-${ME}`, ...(body === undefined ? {} : { body }) }));

  it("the sync route answers incomplete, with a cursor, while the orphan clip is still coach-readable", async () => {
    const answer = await (await syncPost()).json();
    expect(answer.status).toBe("ok");
    expect(answer.sync).toMatchObject({ direction: "withhold", complete: false, filesLimited: true });
    expect(answer.sync.cursor).toMatchObject({ direction: "withhold" });
    expect(orphanReadable()).toBe(true);
  });

  it("the cursor it returned carries the next request past the ceiling, and that one is complete", async () => {
    const first = await (await syncPost()).json();
    const second = await (await syncPost({ cursor: first.sync.cursor })).json();
    expect(second.sync).toEqual({ direction: "withhold", complete: true });
    expect(orphanReadable()).toBe(false);
  });

  it("a malformed cursor is ignored, not an error", async () => {
    const answer = await (await syncPost({ cursor: { direction: "withhold", buckets: { set_videos: "../x" } } })).json();
    expect(answer.sync.complete).toBe(false);
  });

  it("the consent change's own sync answers incomplete too, and never as complete", async () => {
    const res = await consent.POST(routeRequest("/api/consent", { jwt: `jwt-${ME}`, body: withdraw(false) }));
    const body = await res.json();
    expect(body.sync).toMatchObject({ direction: "withhold", complete: false, filesLimited: true });
  });

  it("delete-held does not say it is done while a withheld clip past the ceiling is still there", async () => {
    const post = (cursor?: unknown) =>
      deleteHeld.POST(routeRequest("/api/consent/delete-held", { jwt: `jwt-${ME}`, ...(cursor === undefined ? {} : { body: { cursor } }) }));
    let answer = await (await post()).json();
    expect(answer.complete).toBe(false);
    expect(appwrite.files.has("set_videos/zz_orphan")).toBe(true);
    let passes = 0;
    while (!answer.complete && passes < 6) {
      answer = await (await post(answer.cursor)).json();
      passes += 1;
    }
    expect(answer).toMatchObject({ status: "ok", complete: true });
    expect(appwrite.files.has("set_videos/zz_orphan")).toBe(false);
    expect(appwrite.tables.bodyweight_entries).toHaveLength(0);
  });
});
