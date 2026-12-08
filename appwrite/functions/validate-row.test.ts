import { Query } from "node-appwrite";
import main, { cascadeQuery, isRowNotFound } from "../../functions/validate-row/src/main";
import { POLICIES } from "../documents/policy";
import { HEALTH_CONSENT_VERSION } from "@/lib/legal/versions";
import { FUNCTIONS, buildFunctions } from "./index";

/**
 * The delete call, which no live check caught for a week: validate-row logged
 * "deleted" for every forgery while calling a route 1.9.6 does not have, and
 * took the route-not-found 404 as "already gone".
 */

const A = "athlete_a";
const B = "athlete_b";

/** A set B forged under A's id: readable by everyone, stamped by nobody. */
const forged = {
  $id: "forged-set",
  $databaseId: "sticksnboulders",
  $tableId: "sets",
  athlete_id: A,
  $permissions: ['read("users")', `update("user:${B}")`],
};

/** A's own set, stamped the way the app stamps it. */
const honest = { ...forged, $id: "honest-set", $permissions: POLICIES.sets({ athleteId: A }) };

const EVENT_HEADERS: Record<string, string> = { "x-appwrite-trigger": "event", "x-appwrite-key": "k", "x-appwrite-event": "e" };

function run(fetchResponse: Response, body: unknown = forged, headers: Record<string, string> = EVENT_HEADERS) {
  const fetchMock = vi.fn(async () => fetchResponse);
  vi.stubGlobal("fetch", fetchMock);
  const logs: string[] = [];
  const errors: string[] = [];
  let result: { body: unknown; status?: number } | undefined;
  const ctx = {
    req: { headers, body },
    res: { json: (body: unknown, status?: number) => (result = { body, status }) },
    log: (m: string) => logs.push(m),
    error: (m: string) => errors.push(m),
  };
  return { fetchMock, logs, errors, ctx, result: () => result };
}

describe("validate-row's delete", () => {
  beforeEach(() => {
    vi.stubEnv("APPWRITE_FUNCTION_API_ENDPOINT", "http://appwrite/v1");
    vi.stubEnv("APPWRITE_FUNCTION_PROJECT_ID", "p");
    vi.stubEnv("VALIDATOR_DRY_RUN", "false");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("calls the TablesDB route", async () => {
    const t = run(new Response(null, { status: 204 }));
    await main(t.ctx);
    expect(t.fetchMock).toHaveBeenCalledWith(
      "http://appwrite/v1/tablesdb/sticksnboulders/tables/sets/rows/forged-set",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(t.result()?.body).toMatchObject({ deleted: true });
  });

  it("takes the row's own 404 as already deleted", async () => {
    const t = run(new Response(JSON.stringify({ code: 404, type: "row_not_found" }), { status: 404 }));
    await main(t.ctx);
    expect(t.result()?.body).toMatchObject({ deleted: true });
    expect(t.errors).toEqual([]);
  });

  it("fails loudly on any other 404, such as a route that does not exist", async () => {
    const t = run(new Response("<html>general_route_not_found</html>", { status: 404 }));
    await main(t.ctx);
    expect(t.result()).toMatchObject({ body: { deleted: false }, status: 500 });
    expect(t.logs.some((l) => l.startsWith("deleted"))).toBe(false);
    expect(t.errors[0]).toMatch(/delete failed 404/);
  });
});

/**
 * What keeps the deleter from being a mass delete. Every test above feeds it a
 * forgery, so a validator that deleted every row it saw would pass them all.
 */
describe("validate-row's restraint", () => {
  beforeEach(() => {
    vi.stubEnv("APPWRITE_FUNCTION_API_ENDPOINT", "http://appwrite/v1");
    vi.stubEnv("APPWRITE_FUNCTION_PROJECT_ID", "p");
    vi.stubEnv("VALIDATOR_DRY_RUN", "false");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("keeps a row its owner stamped, without a delete call", async () => {
    const t = run(new Response(null, { status: 204 }), honest);
    await main(t.ctx);
    expect(t.fetchMock).not.toHaveBeenCalled();
    expect(t.result()?.body).toMatchObject({ action: "keep", rowId: "honest-set" });
  });

  it("leaves a server-only table alone even when the row is unstamped", async () => {
    const rollup = { ...forged, $id: "r", $tableId: "stats_rollups" };
    const t = run(new Response(null, { status: 204 }), rollup);
    await main(t.ctx);
    expect(t.fetchMock).not.toHaveBeenCalled();
    expect(t.result()?.body).toMatchObject({ action: "skip" });
  });

  it("only logs under VALIDATOR_DRY_RUN=true", async () => {
    vi.stubEnv("VALIDATOR_DRY_RUN", "true");
    const t = run(new Response(null, { status: 204 }));
    await main(t.ctx);
    expect(t.fetchMock).not.toHaveBeenCalled();
    expect(t.result()?.body).toMatchObject({ action: "delete", dryRun: true });
    expect(t.logs[0]).toMatch(/^DRY RUN, would delete/);
  });

  it.each([
    ["an HTTP call", { ...EVENT_HEADERS, "x-appwrite-trigger": "http" }],
    ["a schedule", { ...EVENT_HEADERS, "x-appwrite-trigger": "schedule" }],
    ["no trigger header", { "x-appwrite-key": "k" }],
  ])("skips %s: only a database event names a row to judge", async (_name, headers) => {
    // A forged body, so a missing trigger check would go on to delete it.
    const t = run(new Response(null, { status: 204 }), forged, headers);
    await main(t.ctx);
    expect(t.fetchMock).not.toHaveBeenCalled();
    expect(t.result()?.body).toMatchObject({ action: "skip" });
  });

  it.each([
    ["the endpoint", () => (vi.stubEnv("APPWRITE_FUNCTION_API_ENDPOINT", ""), vi.stubEnv("APPWRITE_ENDPOINT", ""))],
    ["the project", () => vi.stubEnv("APPWRITE_FUNCTION_PROJECT_ID", "")],
  ])("fails with a 500 naming what is missing when %s is unset", async (_name, unset) => {
    unset();
    const t = run(new Response(null, { status: 204 }));
    await main(t.ctx);
    expect(t.fetchMock).not.toHaveBeenCalled();
    expect(t.result()).toMatchObject({ body: { deleted: false }, status: 500 });
    expect(t.errors[0]).toMatch(/missing endpoint\/project\/key/);
  });

  it("fails with a 500 when the event carries no execution key", async () => {
    const noKey = { ...EVENT_HEADERS, "x-appwrite-key": "" };
    const t = run(new Response(null, { status: 204 }), forged, noKey);
    await main(t.ctx);
    expect(t.fetchMock).not.toHaveBeenCalled();
    expect(t.result()).toMatchObject({ body: { deleted: false }, status: 500 });
  });
});

describe("isRowNotFound", () => {
  it.each([
    ['{"type":"row_not_found"}', true],
    ['{"type":"document_not_found"}', true],
    ['{"type":"general_route_not_found"}', false],
    ["<html>not json</html>", false],
  ])("%s -> %s", (body, expected) => {
    expect(isRowNotFound(body)).toBe(expected);
  });
});

/**
 * F25: a comment's delete takes its reactions. The reactor stamped them, so
 * the comment's author cannot; the Function's key can.
 */
describe("validate-row's cascade on a comment's delete", () => {
  const comment = {
    $id: "c1",
    $databaseId: "sticksnboulders",
    $tableId: "set_comments",
    set_id: "s1",
    athlete_id: A,
    author_id: "coach_c",
    $permissions: POLICIES.set_comments({ athleteId: A, authorId: "coach_c" }),
  };
  const DELETE_HEADERS = { ...EVENT_HEADERS, "x-appwrite-event": "databases.sticksnboulders.tables.set_comments.rows.c1.delete" };
  const listed = (rows: Record<string, unknown>[]) => new Response(JSON.stringify({ total: rows.length, rows }), { status: 200 });

  function cascadeRun(listResponse: Response, deleteResponse: () => Response = () => new Response(null, { status: 204 }), body: unknown = comment, headers = DELETE_HEADERS) {
    const fetchMock = vi.fn(async (_url: string, init?: { method?: string }) => (init?.method === "GET" ? listResponse : deleteResponse()));
    vi.stubGlobal("fetch", fetchMock);
    const logs: string[] = [];
    const errors: string[] = [];
    let result: { body: unknown; status?: number } | undefined;
    const ctx = {
      req: { headers, body },
      res: { json: (b: unknown, status?: number) => (result = { body: b, status }) },
      log: (m: string) => logs.push(m),
      error: (m: string) => errors.push(m),
    };
    return { fetchMock, logs, errors, ctx, result: () => result };
  }

  beforeEach(() => {
    vi.stubEnv("APPWRITE_FUNCTION_API_ENDPOINT", "http://appwrite/v1");
    vi.stubEnv("APPWRITE_FUNCTION_PROJECT_ID", "p");
    vi.stubEnv("VALIDATOR_DRY_RUN", "false");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("lists the comment's reactions with the query the SDK itself would send", () => {
    const params = new URLSearchParams(cascadeQuery({ tableId: "comment_reactions", column: "comment_id", value: "c1" }));
    expect(params.get("queries[0]")).toBe(Query.equal("comment_id", ["c1"]));
    expect(params.get("queries[1]")).toBe(Query.limit(100));
  });

  it("deletes each reaction on the TablesDB route, and nothing else", async () => {
    const t = cascadeRun(
      listed([
        { $id: "r1", comment_id: "c1" },
        { $id: "r2", comment_id: "c1" },
        // A row the query should never have returned. Not touched.
        { $id: "stray", comment_id: "c2" },
      ]),
    );
    await main(t.ctx);
    const [listUrl] = t.fetchMock.mock.calls[0];
    expect(listUrl).toMatch(/^http:\/\/appwrite\/v1\/tablesdb\/sticksnboulders\/tables\/comment_reactions\/rows\?/);
    const deletes = t.fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE").map(([url]) => url);
    expect(deletes).toEqual([
      "http://appwrite/v1/tablesdb/sticksnboulders/tables/comment_reactions/rows/r1",
      "http://appwrite/v1/tablesdb/sticksnboulders/tables/comment_reactions/rows/r2",
    ]);
    expect(t.result()).toMatchObject({ body: { action: "cascade", deleted: 2 }, status: 200 });
  });

  it("never judges the deleted comment itself: no verdict, no delete of the comment", async () => {
    const t = cascadeRun(listed([]));
    await main(t.ctx);
    expect(t.fetchMock.mock.calls.every(([url]) => !String(url).includes("/tables/set_comments/"))).toBe(true);
    expect(t.result()?.body).toMatchObject({ action: "cascade", deleted: 0 });
  });

  it("counts a reaction already gone as removed, and fails loudly on anything else", async () => {
    let call = 0;
    const t = cascadeRun(listed([{ $id: "r1", comment_id: "c1" }, { $id: "r2", comment_id: "c1" }]), () =>
      call++ === 0
        ? new Response(JSON.stringify({ type: "row_not_found" }), { status: 404 })
        : new Response("boom", { status: 500 }),
    );
    await main(t.ctx);
    expect(t.result()).toMatchObject({ body: { deleted: 1 }, status: 500 });
    expect(t.errors[0]).toMatch(/cascade delete failed 500/);
  });

  it("does nothing for the delete of any other table", async () => {
    const t = cascadeRun(listed([]), undefined, { ...honest, $tableId: "sets" }, { ...EVENT_HEADERS, "x-appwrite-event": "databases.x.tables.sets.rows.honest-set.delete" });
    await main(t.ctx);
    expect(t.fetchMock).not.toHaveBeenCalled();
    expect(t.result()?.body).toMatchObject({ action: "skip" });
  });

  it("only logs under VALIDATOR_DRY_RUN=true", async () => {
    vi.stubEnv("VALIDATOR_DRY_RUN", "true");
    const t = cascadeRun(listed([{ $id: "r1", comment_id: "c1" }]));
    await main(t.ctx);
    expect(t.fetchMock).not.toHaveBeenCalled();
    expect(t.logs[0]).toMatch(/^DRY RUN, would delete comment_reactions where comment_id = c1/);
  });

  it("fails with a 500 when the list is refused, deleting nothing", async () => {
    const t = cascadeRun(new Response("nope", { status: 401 }));
    await main(t.ctx);
    expect(t.fetchMock).toHaveBeenCalledTimes(1);
    expect(t.result()).toMatchObject({ status: 500 });
  });

  it("is subscribed to comment deletes only, never to every delete in the database", () => {
    const deletes = FUNCTIONS.find((f) => f.id === "validate-row")!.events.filter((e) => e.endsWith(".delete"));
    expect(deletes).toEqual([
      "databases.sticksnboulders.collections.set_comments.documents.*.delete",
      "databases.sticksnboulders.tables.set_comments.rows.*.delete",
    ]);
  });
});

describe("validate-row and the health-consent gate (B1)", () => {
  const SET_WITH_NOTE = {
    $id: "set-note",
    $databaseId: "sticksnboulders",
    $tableId: "sets",
    athlete_id: A,
    notes: "Left knee twinged",
    video_file_id: null,
    $permissions: POLICIES.sets({ athleteId: A }),
  };
  const WEIGH_IN = {
    $id: `${A}_20261202`,
    $databaseId: "sticksnboulders",
    $tableId: "bodyweight_entries",
    athlete_id: A,
    weight_kg: 90,
    $permissions: POLICIES.bodyweight_entries({ athleteId: A }),
  };
  const headers = (event: string) => ({ "x-appwrite-trigger": "event", "x-appwrite-key": "k", "x-appwrite-event": event });
  const CREATE = "databases.sticksnboulders.tables.sets.rows.set-note.create";

  beforeEach(() => {
    vi.stubEnv("APPWRITE_FUNCTION_API_ENDPOINT", "http://appwrite/v1");
    vi.stubEnv("APPWRITE_FUNCTION_PROJECT_ID", "p");
    vi.stubEnv("VALIDATOR_DRY_RUN", "false");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("deploys exactly as it did before B1 unless the deploying shell turns the gate on", () => {
    const spec = FUNCTIONS.find((f) => f.id === "validate-row")!;
    expect(spec.variables).toEqual({ VALIDATOR_DRY_RUN: "false" });
    expect(spec.scopes).toEqual(["rows.read", "rows.write", "documents.read", "documents.write"]);
    expect(spec.events.some((e) => e.startsWith("buckets."))).toBe(false);
    expect(spec.events.filter((e) => e.endsWith(".delete"))).toHaveLength(2);
    const notify = FUNCTIONS.find((f) => f.id === "notify")!;
    expect(notify.variables).toEqual({ NOTIFY_DRY_RUN: "false" });
    // Unset: no wording variable either (nothing is what it was before B1).
    expect(FUNCTIONS.find((f) => f.id === "validate-row")!.variables).not.toHaveProperty("HEALTH_CONSENT_VERSION");
    expect(notify.scopes).not.toContain("files.write");
  });

  it("with HEALTH_CONSENT_GATE=on at deploy time it adds uploads, held-delete cascades, file scopes and the variable", () => {
    const spec = buildFunctions({ HEALTH_CONSENT_GATE: "on" }).find((f) => f.id === "validate-row")!;
    expect(spec.variables.HEALTH_CONSENT_GATE).toBe("on");
    // Round-2 L3: the wording is written from lib/legal/versions.ts, to both Functions.
    expect(spec.variables.HEALTH_CONSENT_VERSION).toBe(HEALTH_CONSENT_VERSION);
    expect(buildFunctions({ HEALTH_CONSENT_GATE: "on" }).find((f) => f.id === "notify")!.variables.HEALTH_CONSENT_VERSION).toBe(HEALTH_CONSENT_VERSION);
    expect(spec.events.filter((e) => e.startsWith("buckets."))).toEqual([
      "buckets.set_videos.files.*.create",
      "buckets.set_video_posters.files.*.create",
    ]);
    expect(spec.events).toEqual(
      expect.arrayContaining([
        "databases.sticksnboulders.tables.sets.rows.*.delete",
        "databases.sticksnboulders.tables.sessions.rows.*.delete",
        "databases.sticksnboulders.collections.sets.documents.*.delete",
        "databases.sticksnboulders.collections.sessions.documents.*.delete",
      ]),
    );
    expect(spec.scopes).toEqual(expect.arrayContaining(["files.read", "files.write"]));
    expect(buildFunctions({ HEALTH_CONSENT_GATE: "on" }).find((f) => f.id === "notify")!.variables.HEALTH_CONSENT_GATE).toBe("on");
  });

  it("with HEALTH_CONSENT_GATE=off it writes the variable as off and adds nothing else", () => {
    const spec = buildFunctions({ HEALTH_CONSENT_GATE: "off" }).find((f) => f.id === "validate-row")!;
    expect(spec.variables.HEALTH_CONSENT_GATE).toBe("off");
    expect(spec.variables.HEALTH_CONSENT_VERSION).toBe(HEALTH_CONSENT_VERSION);
    expect(spec.events.some((e) => e.startsWith("buckets."))).toBe(false);
    expect(spec.scopes).not.toContain("files.write");
  });

  it("gate off: a set with a note is answered exactly as before and costs no request", async () => {
    const t = run(new Response(null, { status: 204 }), SET_WITH_NOTE, headers(CREATE));
    await main(t.ctx);
    expect(t.fetchMock).not.toHaveBeenCalled();
    expect(t.result()).toEqual({ body: { action: "keep", reason: "stamped by its owner", tableId: "sets", rowId: "set-note" }, status: undefined });
  });

  it("gate off: an upload event is skipped", async () => {
    const t = run(new Response(null, { status: 204 }), { $id: "clip1", $bucketId: "set_videos", $permissions: [`delete("user:${A}")`] }, headers("buckets.set_videos.files.clip1.create"));
    await main(t.ctx);
    expect(t.fetchMock).not.toHaveBeenCalled();
    expect(t.result()?.body).toMatchObject({ action: "skip" });
  });

  it("gate on, consent not held: holds the note over fetch and answers with what it did", async () => {
    vi.stubEnv("HEALTH_CONSENT_GATE", "on");
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.includes("/tables/consents/rows?")) return Response.json({ rows: [] });
      if (method === "POST" || method === "PATCH") return Response.json({ $id: "set-note" });
      return Response.json({});
    });
    const t = run(new Response(null), SET_WITH_NOTE, headers(CREATE));
    vi.stubGlobal("fetch", fetchMock);
    await main(t.ctx);
    expect(calls.map((c) => `${c.method} ${c.url.replace("http://appwrite/v1/tablesdb/sticksnboulders/tables/", "").split("?")[0]}`)).toEqual([
      "GET consents/rows",
      "POST health_holds/rows",
      "PATCH sets/rows/set-note",
      // Checks the hold is still there after clearing the row (a restore may have deleted it).
      "GET health_holds/rows/set-note",
    ]);
    expect(calls[1].body).toMatchObject({ rowId: "set-note", data: { athlete_id: A, source_table: "sets", notes: "Left knee twinged" }, permissions: [`read("user:${A}")`] });
    expect(calls[2].body).toEqual({ data: { notes: null } });
    expect(t.result()?.body).toMatchObject({ action: "keep", health: { action: "hold-fields", done: true } });
  });

  it("gate on, athlete withdrew before the weigh-in was made: the weigh-in create is deleted", async () => {
    vi.stubEnv("HEALTH_CONSENT_GATE", "on");
    const calls: string[] = [];
    const t = run(new Response(null), { ...WEIGH_IN, $createdAt: "2026-12-02T00:00:00.000Z" }, headers("databases.sticksnboulders.tables.bodyweight_entries.rows.x.create"));
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url.split("/tables/")[1]?.split("?")[0]}`);
      if (!url.includes("/tables/consents/rows?")) return Response.json({});
      return Response.json({
        rows: [{ $id: "c2", user_id: A, kind: "health", version: HEALTH_CONSENT_VERSION, granted: false, source: "settings", accepted_at: "2026-12-01T12:00:00.000Z" }],
      });
    });
    await main(t.ctx);
    expect(calls).toEqual(["GET consents/rows", `DELETE bodyweight_entries/rows/${A}_20261202`]);
  });

  it("gate on, no consent row at all (the runbook window): the weigh-in is withheld, never deleted", async () => {
    vi.stubEnv("HEALTH_CONSENT_GATE", "on");
    const calls: string[] = [];
    const t = run(new Response(null), { ...WEIGH_IN, $createdAt: "2026-12-02T00:00:00.000Z" }, headers("databases.sticksnboulders.tables.bodyweight_entries.rows.x.create"));
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url.split("/tables/")[1]?.split("?")[0]}`);
      return url.includes("/tables/consents/rows?") ? Response.json({ rows: [] }) : Response.json({});
    });
    await main(t.ctx);
    expect(calls).toEqual(["GET consents/rows", `PATCH bodyweight_entries/rows/${A}_20261202`]);
    expect(calls.some((c) => c.startsWith("DELETE"))).toBe(false);
  });

  it("gate on: a weigh-in created while the consent was held is withheld, not deleted, when the Function is late", async () => {
    vi.stubEnv("HEALTH_CONSENT_GATE", "on");
    const calls: string[] = [];
    const t = run(new Response(null), { ...WEIGH_IN, $createdAt: "2026-12-01T10:00:00.000Z" }, headers("databases.sticksnboulders.tables.bodyweight_entries.rows.x.create"));
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url.split("/tables/")[1]?.split("?")[0]}`);
      if (!url.includes("/tables/consents/rows?")) return Response.json({});
      return Response.json({
        rows: [
          { $id: "c2", user_id: A, kind: "health", version: HEALTH_CONSENT_VERSION, granted: false, source: "settings", accepted_at: "2026-12-02T12:00:00.000Z" },
          { $id: "c1", user_id: A, kind: "health", version: HEALTH_CONSENT_VERSION, granted: true, source: "settings", accepted_at: "2026-11-30T09:00:00.000Z" },
        ],
      });
    });
    await main(t.ctx);
    expect(calls).toEqual(["GET consents/rows", `PATCH bodyweight_entries/rows/${A}_20261202`]);
  });

  it("gate on, consent held: no change beyond the consent read", async () => {
    vi.stubEnv("HEALTH_CONSENT_GATE", "on");
    const calls: string[] = [];
    const t = run(new Response(null), SET_WITH_NOTE, headers(CREATE));
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url.split("/tables/")[1]?.split("?")[0]}`);
      return Response.json({
        rows: [{ $id: "c1", user_id: A, kind: "health", version: HEALTH_CONSENT_VERSION, granted: true, source: "settings", accepted_at: "2026-12-01T00:00:00.000Z" }],
      });
    });
    await main(t.ctx);
    expect(calls).toEqual(["GET consents/rows"]);
    expect(t.result()?.body).toEqual({ action: "keep", reason: "stamped by its owner", tableId: "sets", rowId: "set-note" });
  });

  it("gate on: the delete of a set removes its holds and their files, over fetch, and answers with what it did", async () => {
    vi.stubEnv("HEALTH_CONSENT_GATE", "on");
    const calls: string[] = [];
    const t = run(new Response(null), { ...SET_WITH_NOTE, notes: null }, headers("databases.sticksnboulders.tables.sets.rows.set-note.delete"));
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url.split("/v1/")[1]?.replace("tablesdb/sticksnboulders/tables/", "").split("?")[0]}`);
      if (url.includes("/tables/health_holds/rows?")) {
        return Response.json({ rows: [{ $id: "set-note", source_table: "sets", source_id: "set-note", video_file_id: "clip1", athlete_id: A }] });
      }
      // The clip is stamped as the athlete's, so it may go (a file stamped for anybody else is left).
      if (url.includes("/storage/buckets/") && (init?.method ?? "GET") === "GET") return Response.json({ $permissions: [`delete("user:${A}")`] });
      return Response.json({});
    });
    await main(t.ctx);
    expect(calls).toContain("GET health_holds/rows");
    expect(calls).toContain("DELETE storage/buckets/set_videos/files/clip1");
    expect(calls).toContain("DELETE health_holds/rows/set-note");
    expect(t.result()?.body).toMatchObject({ action: "cascade-holds", done: true });
    expect(t.result()?.status ?? 200).toBe(200);
  });

  it("gate on: a hold that could not be removed answers 500, so the platform logs the failure", async () => {
    vi.stubEnv("HEALTH_CONSENT_GATE", "on");
    const t = run(new Response(null), SET_WITH_NOTE, headers("databases.sticksnboulders.tables.sets.rows.set-note.delete"));
    vi.stubGlobal("fetch", async () => new Response("boom", { status: 500 }));
    await main(t.ctx);
    expect(t.result()?.status).toBe(500);
  });

  it("gate off: the delete of a set is what it was before B1, no hold is read", async () => {
    const t = run(new Response(null), SET_WITH_NOTE, headers("databases.sticksnboulders.tables.sets.rows.set-note.delete"));
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return Response.json({});
    });
    await main(t.ctx);
    expect(urls.some((u) => u.includes("health_holds"))).toBe(false);
  });

  it("gate on: a forged set is still deleted by the provenance check and never reaches the consent read", async () => {
    vi.stubEnv("HEALTH_CONSENT_GATE", "on");
    const t = run(new Response(null, { status: 204 }), { ...forged, notes: "x" }, headers(CREATE));
    await main(t.ctx);
    expect(t.fetchMock).toHaveBeenCalledTimes(1);
    expect(t.fetchMock.mock.calls[0]).toEqual(["http://appwrite/v1/tablesdb/sticksnboulders/tables/sets/rows/forged-set", expect.objectContaining({ method: "DELETE" })]);
  });
});
