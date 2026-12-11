import main from "../../functions/notify/src/main";
import { POLICIES } from "../documents/policy";
import { buildFunctions, FUNCTIONS } from "./index";

const A = "athlete_a";
const C = "coach_c";

const spec = () => FUNCTIONS.find((f) => f.id === "notify")!;

describe("the notify Function's spec", () => {
  it("hears sets created and updated, comments created and sick days created, in both spellings, and nothing else", () => {
    const events = [...spec().events].sort();
    expect(events).toEqual(
      [
        "databases.sticksnboulders.collections.set_comments.documents.*.create",
        "databases.sticksnboulders.collections.sets.documents.*.create",
        "databases.sticksnboulders.collections.sets.documents.*.update",
        "databases.sticksnboulders.collections.sick_days.documents.*.create",
        "databases.sticksnboulders.tables.set_comments.rows.*.create",
        "databases.sticksnboulders.tables.sets.rows.*.create",
        "databases.sticksnboulders.tables.sets.rows.*.update",
        "databases.sticksnboulders.tables.sick_days.rows.*.create",
      ].sort(),
    );
    expect(events.some((e) => e.includes("comment_reactions") || e.includes("set_reviews"))).toBe(false);
    // Ending a call-in is an update and cancelling one a delete: neither is news.
    expect(events.some((e) => e.includes("sick_days") && !e.endsWith(".create"))).toBe(false);
  });

  it("comes after validate-row, which must never depend on it", () => {
    const ids = FUNCTIONS.map((f) => f.id);
    expect(ids.indexOf("notify")).toBeGreaterThan(ids.indexOf("validate-row"));
  });

  it("names its secrets and never values them", () => {
    expect(spec().secrets).toEqual(["NEXT_PUBLIC_VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]);
    for (const key of spec().secrets ?? []) expect(Object.keys(spec().variables)).not.toContain(key);
  });

  it("can read a clip's file but not write one, and touches no team or user", () => {
    expect(spec().scopes).toContain("files.read");
    expect(spec().scopes.some((s) => s.startsWith("files.write") || s.startsWith("users") || s.startsWith("teams"))).toBe(false);
  });
});

describe("the notify Function's email producers (design F2 step 6)", () => {
  const notify = (env: Record<string, string | undefined>) => buildFunctions(env).find((f) => f.id === "notify")!;

  it("adds nothing by default: no sessions subscription, no variable", () => {
    expect(notify({}).events).toEqual(spec().events);
    expect(notify({}).events.some((e) => e.includes("sessions"))).toBe(false);
    expect(notify({}).variables).not.toHaveProperty("EMAIL_PRODUCERS");
  });

  it("with EMAIL_PRODUCERS=on, also hears a session UPDATED, in both spellings and only that", () => {
    const added = notify({ EMAIL_PRODUCERS: "on" }).events.filter((e) => !spec().events.includes(e));
    expect(added.sort()).toEqual([
      "databases.sticksnboulders.collections.sessions.documents.*.update",
      "databases.sticksnboulders.tables.sessions.rows.*.update",
    ]);
    expect(notify({ EMAIL_PRODUCERS: "on" }).variables.EMAIL_PRODUCERS).toBe("on");
  });

  it("still hears sets (created and updated) and comments (created) in both spellings, which clips and threads need", () => {
    const events = notify({ EMAIL_PRODUCERS: "on" }).events;
    for (const spelling of ["collections.sets.documents", "tables.sets.rows"]) {
      expect(events).toContain(`databases.sticksnboulders.${spelling}.*.create`);
      expect(events).toContain(`databases.sticksnboulders.${spelling}.*.update`);
    }
    expect(events).toContain("databases.sticksnboulders.collections.set_comments.documents.*.create");
    expect(events).toContain("databases.sticksnboulders.tables.set_comments.rows.*.create");
  });

  it("with EMAIL_PRODUCERS=off writes the variable as off and drops the sessions subscription", () => {
    expect(notify({ EMAIL_PRODUCERS: "off" }).variables.EMAIL_PRODUCERS).toBe("off");
    expect(notify({ EMAIL_PRODUCERS: "off" }).events.some((e) => e.includes("sessions"))).toBe(false);
  });

  it("ignores any other value", () => {
    expect(notify({ EMAIL_PRODUCERS: "yes" }).variables).not.toHaveProperty("EMAIL_PRODUCERS");
    expect(notify({ EMAIL_PRODUCERS: "yes" }).events.some((e) => e.includes("sessions"))).toBe(false);
  });

  it("gets no new scope and no new secret: it reads no address and holds no Resend key", () => {
    expect(notify({ EMAIL_PRODUCERS: "on" }).scopes).toEqual(spec().scopes);
    expect(notify({ EMAIL_PRODUCERS: "on" }).secrets).toEqual(spec().secrets);
    expect(notify({ EMAIL_PRODUCERS: "on" }).scopes.some((s) => s.startsWith("users"))).toBe(false);
  });
});

function run(body: unknown, headers: Record<string, string> = { "x-appwrite-trigger": "event", "x-appwrite-key": "k", "x-appwrite-event": "databases.sticksnboulders.tables.set_comments.rows.c1.create" }) {
  const logs: string[] = [];
  const errors: string[] = [];
  let result: { body: unknown; status?: number } | undefined;
  const ctx = {
    req: { headers, body },
    res: { json: (b: unknown, status?: number) => (result = { body: b, status }) },
    log: (m: string) => logs.push(m),
    error: (m: string) => errors.push(m),
  };
  return { ctx, logs, errors, result: () => result };
}

const reply = {
  $id: "c1",
  $tableId: "set_comments",
  $databaseId: "sticksnboulders",
  set_id: "set1",
  athlete_id: A,
  author_id: A,
  body: "Felt good",
  $permissions: POLICIES.set_comments({ athleteId: A, authorId: A }),
};

describe("the notify Function", () => {
  const routes: Array<{ url: string; method: string }> = [];
  beforeEach(() => {
    routes.length = 0;
    vi.stubEnv("APPWRITE_FUNCTION_API_ENDPOINT", "http://appwrite/v1");
    vi.stubEnv("APPWRITE_FUNCTION_PROJECT_ID", "p");
    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "pub");
    vi.stubEnv("VAPID_PRIVATE_KEY", "priv");
    vi.stubEnv("VAPID_SUBJECT", "mailto:coach@example.com");
    vi.stubEnv("NOTIFY_DRY_RUN", "true");
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      routes.push({ url, method: init.method ?? "GET" });
      if (url.includes("/tables/coach_athlete_links/rows?")) return Response.json({ rows: [{ $id: "l", coach_id: C, athlete_id: A, status: "active" }] });
      if (url.includes("/tables/push_subscriptions/rows?"))
        return Response.json({ rows: [{ $id: "push_1", user_id: C, endpoint: "https://fcm.googleapis.com/x", p256dh: "p", auth: "a" }] });
      if (url.endsWith(`/tables/profiles/rows/${A}`)) return Response.json({ $id: A, display_name: "Joey" });
      return Response.json({ type: "row_not_found" }, { status: 404 });
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("ignores anything but an event", async () => {
    const t = run(reply, { "x-appwrite-trigger": "http" });
    await main(t.ctx);
    expect(t.result()?.body).toMatchObject({ action: "skip" });
    expect(routes).toEqual([]);
  });

  it("in a dry run, resolves recipients and writes nothing", async () => {
    const t = run(reply);
    await main(t.ctx);
    expect(t.result()?.body).toMatchObject({ action: "sent", kind: "reply", devices: 1, delivered: 1, dryRun: true });
    expect(routes.filter((r) => r.method !== "GET")).toEqual([]);
  });

  it("in a dry run, tells the coach an athlete called in sick, with no note in it", async () => {
    const sick = {
      $id: "sk-1",
      $tableId: "sick_days",
      $databaseId: "sticksnboulders",
      athlete_id: A,
      starts_on: "2026-11-27",
      ends_on: "2026-11-28",
      note: "Flu, back Thursday",
      $permissions: POLICIES.sick_days({ athleteId: A }),
    };
    const t = run(sick, {
      "x-appwrite-trigger": "event",
      "x-appwrite-key": "k",
      "x-appwrite-event": "databases.sticksnboulders.tables.sick_days.rows.sk-1.create",
    });
    await main(t.ctx);
    expect(t.result()?.body).toMatchObject({ action: "sent", kind: "sick", tag: `sick:${A}`, recipients: 1, devices: 1, dryRun: true });
    expect(routes.filter((r) => r.method !== "GET")).toEqual([]);
  });

  it("with the gate on it reads the consent against HEALTH_CONSENT_VERSION, so a bump deployed to the app first is not 'outdated' (round-2 L2)", async () => {
    vi.stubEnv("HEALTH_CONSENT_GATE", "on");
    vi.stubEnv("HEALTH_CONSENT_VERSION", "2099-01-01");
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.includes("/tables/consents/rows?")) {
        return Response.json({ rows: [{ $id: "c1", user_id: A, kind: "health", version: "2099-01-01", granted: true, source: "settings", accepted_at: "2026-12-01T00:00:00.000Z" }] });
      }
      return base(url, init);
    });
    const t = run(reply);
    await main(t.ctx);
    expect(t.result()?.body).toMatchObject({ action: "sent", kind: "reply" });
  });

  it("with the gate on and no version variable, the same grant is 'outdated' and a reply is not sent (fails closed)", async () => {
    vi.stubEnv("HEALTH_CONSENT_GATE", "on");
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.includes("/tables/consents/rows?")) {
        return Response.json({ rows: [{ $id: "c1", user_id: A, kind: "health", version: "2099-01-01", granted: true, source: "settings", accepted_at: "2026-12-01T00:00:00.000Z" }] });
      }
      return base(url, init);
    });
    const t = run(reply);
    await main(t.ctx);
    expect(t.result()?.body).toMatchObject({ action: "skip" });
  });

  it("sends nothing and says why when the VAPID keys are missing", async () => {
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    const t = run(reply);
    await main(t.ctx);
    expect(t.result()?.body).toEqual({ action: "skip", reason: "not configured" });
    expect(t.errors.join(" ")).toMatch(/VAPID/);
    expect(t.errors.join(" ")).not.toContain("pub");
  });

  it("never fails an execution, so it can never take another Function on the same event down", async () => {
    vi.stubGlobal("fetch", async () => new Response("boom", { status: 500 }));
    const t = run(reply);
    await main(t.ctx);
    expect(t.result()?.status ?? 200).toBe(200);
    expect(t.result()?.body).toMatchObject({ action: "skip" });
    expect(t.errors).toHaveLength(1);
  });
});

describe("the notify Function with the email producers on", () => {
  const SESSION = {
    $id: "s1",
    $tableId: "sessions",
    $databaseId: "sticksnboulders",
    athlete_id: A,
    finished_at: new Date().toISOString(),
    notes: "private note",
    $permissions: POLICIES.sessions({ athleteId: A }),
  };
  const SESSION_HEADERS = {
    "x-appwrite-trigger": "event",
    "x-appwrite-key": "k",
    "x-appwrite-event": "databases.sticksnboulders.tables.sessions.rows.s1.update",
  };
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  let outboxStatus = 201;

  beforeEach(() => {
    calls.length = 0;
    outboxStatus = 201;
    vi.stubEnv("APPWRITE_FUNCTION_API_ENDPOINT", "http://appwrite/v1");
    vi.stubEnv("APPWRITE_FUNCTION_PROJECT_ID", "p");
    vi.stubEnv("EMAIL_PRODUCERS", "on");
    vi.stubEnv("NOTIFY_DRY_RUN", "false");
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method ?? "GET", body: typeof init.body === "string" ? init.body : undefined });
      if (url.includes("/tables/coach_athlete_links/rows?")) return Response.json({ rows: [{ $id: "l", coach_id: C, athlete_id: A, status: "active" }] });
      if (url.includes("/tables/email_outbox/rows?")) return Response.json({ rows: [] });
      if (url.endsWith("/tables/email_outbox/rows")) return Response.json(outboxStatus === 201 ? { $id: "eo_x" } : { message: "nope" }, { status: outboxStatus });
      return Response.json({ type: "row_not_found" }, { status: 404 });
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("plans an email for a finished session with no VAPID keys at all: push and email are independent", async () => {
    const t = run(SESSION, SESSION_HEADERS);
    await main(t.ctx);
    expect(t.result()?.body).toMatchObject({ action: "skip", reason: "push is not configured", email: { action: "enqueued", kind: "workout_completed", created: 1 } });
    const create = calls.find((c) => c.method === "POST" && c.url.endsWith("/tables/email_outbox/rows"));
    expect(create).toBeDefined();
    // Ids and timings: not the note, and no address anywhere.
    expect(create?.body).not.toMatch(/private note|@/);
    expect(JSON.parse(create!.body!).permissions).toEqual([]);
    expect(t.errors).toEqual([]);
  });

  it("in a dry run, plans and writes nothing", async () => {
    vi.stubEnv("NOTIFY_DRY_RUN", "true");
    const t = run(SESSION, SESSION_HEADERS);
    await main(t.ctx);
    expect(t.result()?.body).toMatchObject({ email: { action: "enqueued", created: 1 } });
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("never fails the execution when the outbox is down, and the push result still stands", async () => {
    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "pub");
    vi.stubEnv("VAPID_PRIVATE_KEY", "priv");
    vi.stubEnv("VAPID_SUBJECT", "mailto:coach@example.com");
    vi.stubEnv("NOTIFY_DRY_RUN", "true");
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.includes("/tables/email_outbox/")) return new Response("boom", { status: 500 });
      if (url.endsWith("/tables/sets/rows/set1")) return Response.json({ $id: "set1", athlete_id: A });
      if (url.includes("/tables/push_subscriptions/rows?"))
        return Response.json({ rows: [{ $id: "push_1", user_id: C, endpoint: "https://fcm.googleapis.com/x", p256dh: "p", auth: "a" }] });
      if (url.endsWith(`/tables/profiles/rows/${A}`)) return Response.json({ $id: A, display_name: "Joey" });
      return base(url, init);
    });
    const t = run(reply, { "x-appwrite-trigger": "event", "x-appwrite-key": "k", "x-appwrite-event": "databases.sticksnboulders.tables.set_comments.rows.c1.create" });
    await main(t.ctx);
    expect(t.result()?.status ?? 200).toBe(200);
    expect(t.result()?.body).toMatchObject({ action: "sent", kind: "reply", email: { action: "skip", reason: "failed, logged" } });
    expect(t.errors.filter((e) => e.includes("(email)"))).toHaveLength(1);
  });

  it("never fails the execution when the outbox table does not exist yet (v34 not applied)", async () => {
    outboxStatus = 404;
    const t = run(SESSION, SESSION_HEADERS);
    await main(t.ctx);
    expect(t.result()?.status ?? 200).toBe(200);
    expect(t.result()?.body).toMatchObject({ email: { action: "skip", reason: "failed, logged" } });
    expect(t.errors).toHaveLength(1);
  });

  it("with the producers off, answers exactly as before and touches no outbox", async () => {
    vi.stubEnv("EMAIL_PRODUCERS", "off");
    const t = run(SESSION, SESSION_HEADERS);
    await main(t.ctx);
    expect(t.result()?.body).toEqual({ action: "skip", reason: "not configured" });
    expect(calls.some((c) => c.url.includes("email_outbox"))).toBe(false);
  });

  it("with the gate on, reads consent before planning a clip batch and plans nothing for a withheld athlete", async () => {
    vi.stubEnv("HEALTH_CONSENT_GATE", "on");
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.includes("/tables/consents/rows?")) return Response.json({ rows: [] });
      return base(url, init);
    });
    const clip = {
      $id: "set1",
      $tableId: "sets",
      $databaseId: "sticksnboulders",
      athlete_id: A,
      session_id: "s1",
      video_file_id: "f1",
      $permissions: POLICIES.sets({ athleteId: A }),
    };
    const t = run(clip, { "x-appwrite-trigger": "event", "x-appwrite-key": "k", "x-appwrite-event": "databases.sticksnboulders.tables.sets.rows.set1.create" });
    await main(t.ctx);
    expect(t.result()?.body).toMatchObject({ email: { action: "skip", reason: "athlete does not hold the health consent" } });
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/tables/email_outbox/rows"))).toBe(false);
  });
});
