// @vitest-environment node
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { request as httpRequest } from "node:http";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccessCodeView, PersonView } from "../appwrite/documents/access-code-admin";
import { LEAD_ID as REAL_LEAD_ID, type LeadRecord } from "../appwrite/documents/early-access-admin";
import {
  BIND_ADDRESS,
  MAX_BODY_BYTES,
  PENDING_GRACE_MS,
  contentSecurityPolicy,
  createAdminHandler,
  createAdminServer,
  listenLoopback,
  maskCode,
  type AdminCore,
  type AdminDeps,
  type AdminRequest,
  type EmailPreviews,
} from "./handler";
import type { LeadsCore, ResendOutcome } from "./leads";

const REAL_HTML = readFileSync(new URL("./index.html", import.meta.url), "utf8");

/** The same canonical form lib/access/access-code.ts produces, minimally: EA- plus eight characters. */
function normaliseCode(typed: string): string | null {
  const squashed = typed.toUpperCase().replace(/[\s-]/g, "");
  const body = squashed.startsWith("EA") ? squashed.slice(2) : squashed;
  return /^[2-9A-HJKMNP-TV-Z]{8}$/.test(body) ? `EA-${body}` : null;
}

const person = (over: Partial<PersonView> = {}): PersonView => ({
  userId: "user-secret-id",
  displayName: "Maya T",
  registeredAt: "2026-11-20T10:00:00.000Z",
  lastAccessedAt: "2026-11-29T08:00:00.000Z",
  accountStatus: "active",
  role: "athlete",
  coachName: "Ruairi",
  viaCode: "EA-7K2M9XQD",
  ...over,
});

const codeView = (over: Partial<AccessCodeView> = {}): AccessCodeView => ({
  code: "EA-7K2M9XQD",
  label: "Maya",
  status: "claimed",
  coachId: "coach-internal-id",
  coachName: "Ruairi",
  createdAt: "2026-11-18T10:00:00.000Z",
  expiresAt: "2026-12-02T10:00:00.000Z",
  claimedAt: "2026-11-20T10:00:00.000Z",
  claimant: person(),
  ...over,
});

const LEAD_A = `ea_${"a".repeat(32)}`;
const NOW = Date.parse("2026-12-09T12:00:00.000Z");

const leadRecord = (over: Partial<LeadRecord> = {}): LeadRecord => ({
  id: LEAD_A,
  email: "asha@example.test",
  athletes: "6-15",
  source: "hero",
  createdAt: "2026-12-09T10:00:00.000Z",
  consentVersion: "2026-12-09",
  replyStatus: "sent",
  replyAt: "2026-12-09T10:00:05.000Z",
  notifyStatus: "sent",
  notifyAt: "2026-12-09T10:00:05.000Z",
  emailError: null,
  attempts: 1,
  ...over,
});

function fakeLeads(over: Partial<LeadsCore> = {}) {
  const leads = {
    listLeads: vi.fn(async () => ({ leads: [leadRecord()], total: 1 })),
    resendLeadEmails: vi.fn(async (): Promise<ResendOutcome> => ({ status: "done", lead: leadRecord() })),
    deleteLead: vi.fn(async () => "deleted" as "deleted" | "not-found"),
    emailSetup: vi.fn((): ReturnType<LeadsCore["emailSetup"]> => ({ configured: true })),
    ...over,
  };
  return leads satisfies LeadsCore;
}

function fakeCore(over: Partial<AdminCore> = {}) {
  const core = {
    listCoaches: vi.fn(async () => [
      { coachId: "coach-1", name: "Ruairi" },
      { coachId: "coach-2", name: "Sam" },
    ]),
    listAccessCodes: vi.fn(async () => [codeView()]),
    listPeople: vi.fn(async () => [person()]),
    issueAccessCode: vi.fn(async () => ({ code: "EA-4F7K2X9M", expiresAt: "2026-12-14T10:00:00.000Z" })),
    revokeAccessCode: vi.fn(async () => "revoked" as "revoked" | "already-claimed" | "not-found"),
    leads: fakeLeads(),
    ...over,
  };
  return core satisfies AdminCore;
}

/** The one login the dashboard accepts. It is mandatory, so every request in here carries it unless a test removes it. */
const LOGIN = "joey@example.test";

function setup(deps: Partial<AdminDeps> = {}, core = fakeCore()) {
  const log = vi.fn();
  const handle = createAdminHandler({ core, html: "<html></html>", normaliseCode, requiredLogin: LOGIN, log, ...deps });
  return { handle, core, log };
}

const HOST = "websprint-server.tail295dd.ts.net";

/** What the page itself sends: a same-origin JSON POST with the custom header. */
const post = (path: string, body: unknown, headers: Record<string, string | undefined> = {}): AdminRequest => ({
  method: "POST",
  path,
  headers: {
    host: HOST,
    "tailscale-user-login": LOGIN,
    origin: `https://${HOST}`,
    "content-type": "application/json",
    "x-snb-admin": "1",
    "sec-fetch-site": "same-origin",
    ...headers,
  },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

const get = (path: string, headers: Record<string, string | undefined> = {}): AdminRequest => ({
  method: "GET",
  path,
  headers: { host: HOST, "tailscale-user-login": LOGIN, ...headers },
  body: "",
});

const ISSUE = { label: "Maya", expiresInDays: 14 };

/** What the page does: read the coaches from the overview, post the key of the one chosen. */
async function coachKeys(handle: (req: AdminRequest) => Promise<{ body: string }>): Promise<Record<string, string>> {
  const { coaches } = JSON.parse((await handle(get("/api/overview"))).body) as { coaches: Array<{ key: string; name: string }> };
  return Object.fromEntries(coaches.map((c) => [c.name, c.key]));
}

describe("who may talk to the dashboard", () => {
  it("refuses a Host that is neither loopback nor the tailnet, before touching the core", async () => {
    // DNS rebinding: evil.example resolves to 127.0.0.1, the browser treats it
    // as same-origin, and only the Host header gives the game away.
    const { handle, core } = setup();
    for (const req of [get("/api/overview", { host: "evil.example:8788" }), get("/", { host: "evil.example" })]) {
      expect((await handle(req)).status).toBe(403);
    }
    expect((await handle(post("/api/codes", ISSUE, { host: "evil.example" }))).status).toBe(403);
    expect(core.listAccessCodes).not.toHaveBeenCalled();
    expect(core.issueAccessCode).not.toHaveBeenCalled();
  });

  it("refuses a request with no Host at all", async () => {
    const { handle } = setup();
    expect((await handle({ method: "GET", path: "/", headers: {}, body: "" })).status).toBe(403);
  });

  it.each(["127.0.0.1:8788", "localhost:8788", "[::1]:8788", `${HOST}:8448`, HOST])("accepts Host %s", async (host) => {
    const { handle } = setup();
    expect((await handle(get("/", { host }))).status).toBe(200);
  });

  it("refuses a foreign X-Forwarded-Host even when Host is fine", async () => {
    const { handle } = setup();
    expect((await handle(get("/", { "x-forwarded-host": "evil.example" }))).status).toBe(403);
  });

  it("accepts an extra host named in config, and only that one", async () => {
    const { handle } = setup({ extraHosts: ["admin.example.test"] });
    expect((await handle(get("/", { host: "admin.example.test" }))).status).toBe(200);
    expect((await handle(get("/", { host: "other.example.test" }))).status).toBe(403);
  });

  describe("the login check (SNB_ADMIN_LOGIN, mandatory)", () => {
    it("refuses a request with no Tailscale-User-Login, an empty one, or a different one", async () => {
      const { handle, core } = setup();
      const noLogin = { "tailscale-user-login": undefined };
      expect((await handle(get("/api/overview", noLogin))).status).toBe(403);
      expect((await handle(get("/api/overview", { "tailscale-user-login": "" }))).status).toBe(403);
      expect((await handle(get("/", noLogin))).status).toBe(403);
      expect((await handle(get("/api/overview", { "tailscale-user-login": "brandon@example.test" }))).status).toBe(403);
      expect((await handle(post("/api/codes", ISSUE, { "tailscale-user-login": "brandon@example.test" }))).status).toBe(403);
      expect((await handle(post("/api/codes/EA-4F7K2X9M/revoke", {}, noLogin))).status).toBe(403);
      expect(core.listAccessCodes).not.toHaveBeenCalled();
      expect(core.issueAccessCode).not.toHaveBeenCalled();
      expect(core.revokeAccessCode).not.toHaveBeenCalled();
    });

    it("accepts the matching login, ignoring case", async () => {
      const { handle } = setup();
      expect((await handle(get("/api/overview", { "tailscale-user-login": "Joey@Example.test" }))).status).toBe(200);
    });

    it("does not let a matching login stand in for the mutation checks", async () => {
      const { handle, core } = setup();
      const res = await handle(post("/api/codes", ISSUE, { "x-snb-admin": undefined }));
      expect(res.status).toBe(403);
      expect(core.issueAccessCode).not.toHaveBeenCalled();
    });

    it.each([undefined, null, "", "   "])("will not build a handler with requiredLogin %j: there is no mode that skips the check", (login) => {
      expect(() => setup({ requiredLogin: login as unknown as string })).toThrow(/requiredLogin is mandatory/);
    });

    it("compares the trimmed value, so stray whitespace in the environment does not lock Joey out", async () => {
      const { handle } = setup({ requiredLogin: `  ${LOGIN}\n` });
      expect((await handle(get("/api/overview"))).status).toBe(200);
    });
  });
});

describe("state-changing requests", () => {
  const refused: Array<[string, Record<string, string | undefined>, number]> = [
    ["no X-SNB-Admin header", { "x-snb-admin": undefined }, 403],
    ["X-SNB-Admin with another value", { "x-snb-admin": "true" }, 403],
    ["no Origin (not the page)", { origin: undefined }, 403],
    ["a cross-site Origin", { origin: "https://evil.example" }, 403],
    ["an Origin on another port", { origin: `https://${HOST}:9999` }, 403],
    ["Sec-Fetch-Site: cross-site", { "sec-fetch-site": "cross-site" }, 403],
    ["Sec-Fetch-Site: same-site", { "sec-fetch-site": "same-site" }, 403],
    ["a form content type", { "content-type": "application/x-www-form-urlencoded" }, 415],
    ["no content type", { "content-type": undefined }, 415],
    ["text/plain, the CSRF-simple type", { "content-type": "text/plain" }, 415],
  ];

  it.each(refused)("refuses an issue with %s", async (_name, headers, status) => {
    const { handle, core } = setup();
    expect((await handle(post("/api/codes", ISSUE, headers))).status).toBe(status);
    expect(core.issueAccessCode).not.toHaveBeenCalled();
  });

  it.each(refused)("refuses a revoke with %s", async (_name, headers, status) => {
    const { handle, core } = setup();
    expect((await handle(post("/api/codes/EA-4F7K2X9M/revoke", {}, headers))).status).toBe(status);
    expect(core.revokeAccessCode).not.toHaveBeenCalled();
  });

  it("accepts an Origin that matches X-Forwarded-Host when Host was rewritten to the upstream", async () => {
    // Unverified: whether `tailscale serve` rewrites Host. Either shape works.
    const { handle } = setup();
    const res = await handle(
      post("/api/codes", ISSUE, { host: "127.0.0.1:8788", "x-forwarded-host": HOST, origin: `https://${HOST}` }),
    );
    expect(res.status).toBe(201);
  });

  it("accepts a JSON content type with a charset", async () => {
    const { handle } = setup();
    const res = await handle(post("/api/codes", ISSUE, { "content-type": "application/json; charset=utf-8" }));
    expect(res.status).toBe(201);
  });

  it("refuses a body larger than the page could send", async () => {
    const { handle, core } = setup();
    const res = await handle(post("/api/codes", JSON.stringify({ ...ISSUE, label: "x".repeat(MAX_BODY_BYTES) })));
    expect(res.status).toBe(413);
    expect(core.issueAccessCode).not.toHaveBeenCalled();
  });

  it("answers GET on a mutation path and POST on a read path with 405, and unknown paths with 404", async () => {
    const { handle } = setup();
    expect((await handle(get("/api/codes"))).status).toBe(405);
    expect((await handle(get("/api/codes/EA-4F7K2X9M/revoke"))).status).toBe(405);
    expect((await handle({ ...post("/api/overview", {}) })).status).toBe(405);
    expect((await handle({ ...get("/"), method: "DELETE" })).status).toBe(405);
    expect((await handle(get("/api/people"))).status).toBe(404);
    expect((await handle(post("/api/codes/x/y/revoke", {}))).status).toBe(404);
    expect((await handle(get("/.env"))).status).toBe(404);
  });
});

describe("what leaves the process", () => {
  it("copies only whitelisted fields, so an email or phone from the layer below never reaches a response", async () => {
    const leaky = { ...person(), email: "trap@example.invalid", phone: "+447700900123", prefs: { units: "kg" }, sex: "f" };
    const leakyCode = { ...codeView({ claimant: leaky as PersonView }), claimantEmail: "trap@example.invalid" };
    const core = fakeCore({
      listAccessCodes: vi.fn(async () => [leakyCode as AccessCodeView]),
      listPeople: vi.fn(async () => [leaky as PersonView]),
    });
    const { handle } = setup({}, core);
    const res = await handle(get("/api/overview"));

    expect(res.status).toBe(200);
    for (const secret of ["trap@example.invalid", "+447700900123", "prefs", "sex", "email", "phone", "user-secret-id", "coach-internal-id", "userId", "coachId\":\"coach-internal"]) {
      expect(res.body).not.toContain(secret);
    }
    const data = JSON.parse(res.body);
    expect(Object.keys(data.people[0]).sort()).toEqual(
      ["accountStatus", "coachName", "displayName", "lastAccessedAt", "registeredAt", "role", "viaCode"],
    );
    expect(Object.keys(data.codes[0]).sort()).toEqual(
      ["claimant", "claimedAt", "coachName", "code", "createdAt", "expiresAt", "label", "status"],
    );
    expect(Object.keys(data.codes[0].claimant).sort()).toEqual(Object.keys(data.people[0]).sort());
  });

  it("does not echo a display name that is an email address", async () => {
    const core = fakeCore({ listPeople: vi.fn(async () => [person({ displayName: "someone@example.test" })]) });
    const { handle } = setup({}, core);
    const res = await handle(get("/api/overview"));
    expect(res.body).not.toContain("someone@example.test");
    expect(JSON.parse(res.body).people[0].displayName).toBe("(name hidden)");
  });

  it("offers coaches by an opaque key and a name for the dropdown, never by id", async () => {
    const { handle } = setup();
    const res = await handle(get("/api/overview"));
    const { coaches } = JSON.parse(res.body);
    expect(coaches).toHaveLength(2);
    expect(coaches.map((c: { name: string }) => c.name)).toEqual(["Ruairi", "Sam"]);
    for (const c of coaches) expect(Object.keys(c).sort()).toEqual(["key", "name"]);
    expect(coaches[0].key).not.toBe(coaches[1].key);
    // The docs promise no coach id in a response, so look for the ids themselves
    // and for the field that carried them, anywhere in the body.
    for (const id of ["coach-1", "coach-2", "coach-internal-id"]) expect(res.body).not.toContain(id);
    expect(res.body).not.toContain("coachId");
  });

  it("gives the same coach the same key on every overview, so a page left open still works", async () => {
    const { handle } = setup();
    expect(await coachKeys(handle)).toEqual(await coachKeys(handle));
  });

  it("does not let one handler's keys stand in for another's, so a key cannot be worked out or carried over a restart", async () => {
    const a = setup();
    const b = setup();
    const [keyA, keyB] = [(await coachKeys(a.handle)).Ruairi, (await coachKeys(b.handle)).Ruairi];
    expect(keyA).not.toBe(keyB);
    const res = await b.handle(post("/api/codes", { ...ISSUE, coach: keyA }));
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body).error).toBe("unknown coach");
    expect(b.core.issueAccessCode).not.toHaveBeenCalled();
  });

  it("sends no-store and nosniff on every kind of response", async () => {
    const { handle } = setup({ html: REAL_HTML });
    for (const res of [await handle(get("/")), await handle(get("/api/overview")), await handle(get("/nope")), await handle(post("/api/codes", ISSUE))]) {
      expect(res.headers["Cache-Control"]).toBe("no-store");
      expect(res.headers["X-Content-Type-Options"]).toBe("nosniff");
    }
  });

  it("answers a backend failure with a generic message and logs the class, never the message", async () => {
    const boom = Object.assign(new Error("Query failed: user_id=abc123 secret-filter"), { code: 500, type: "general_unknown" });
    const core = fakeCore({ listAccessCodes: vi.fn(async () => { throw boom; }) });
    const { handle, log } = setup({}, core);
    const res = await handle(get("/api/overview"));

    expect(res.status).toBe(502);
    expect(res.body).not.toContain("abc123");
    expect(JSON.stringify(log.mock.calls)).not.toContain("abc123");
    expect(JSON.stringify(log.mock.calls)).toContain("code=500");
  });
});

describe("issuing a code", () => {
  it("resolves the coach key to the coach and passes it, with the label and expiry, to the core; returns the code and expiry only", async () => {
    const { handle, core } = setup();
    const keys = await coachKeys(handle);
    const res = await handle(post("/api/codes", { ...ISSUE, coach: keys.Ruairi }));
    expect(res.status).toBe(201);
    expect(JSON.parse(res.body)).toEqual({ code: "EA-4F7K2X9M", expiresAt: "2026-12-14T10:00:00.000Z" });
    expect(core.issueAccessCode).toHaveBeenCalledWith({ coachId: "coach-1", label: "Maya", expiresInDays: 14 });
  });

  it("maps each key back to its own coach, not to a neighbour", async () => {
    const { handle, core } = setup();
    const keys = await coachKeys(handle);
    await handle(post("/api/codes", { ...ISSUE, coach: keys.Sam }));
    await handle(post("/api/codes", { ...ISSUE, coach: keys.Ruairi }));
    expect(core.issueAccessCode).toHaveBeenNthCalledWith(1, expect.objectContaining({ coachId: "coach-2" }));
    expect(core.issueAccessCode).toHaveBeenNthCalledWith(2, expect.objectContaining({ coachId: "coach-1" }));
  });

  it("keeps the same coach when the list of coaches changes between the overview and the issue", async () => {
    // The reason keys are digests and not positions: a coach added (or one
    // removed) in between must not move anyone else's key.
    const { handle, core } = setup();
    const keys = await coachKeys(handle);
    vi.mocked(core.listCoaches).mockResolvedValue([
      { coachId: "coach-0", name: "Aaron" },
      { coachId: "coach-1", name: "Ruairi" },
      { coachId: "coach-2", name: "Sam" },
    ]);
    await handle(post("/api/codes", { ...ISSUE, coach: keys.Ruairi }));
    expect(core.issueAccessCode).toHaveBeenCalledWith(expect.objectContaining({ coachId: "coach-1" }));
  });

  it("issues with no coach when coach is null or absent", async () => {
    const { handle, core } = setup();
    await handle(post("/api/codes", { coach: null, expiresInDays: 7 }));
    await handle(post("/api/codes", { expiresInDays: 7 }));
    expect(core.issueAccessCode).toHaveBeenNthCalledWith(1, { coachId: null, expiresInDays: 7 });
    expect(core.issueAccessCode).toHaveBeenNthCalledWith(2, { coachId: null, expiresInDays: 7 });
    expect(core.listCoaches).not.toHaveBeenCalled();
  });

  it("trims the label and drops it when it is blank", async () => {
    const { handle, core } = setup();
    const { Ruairi } = await coachKeys(handle);
    await handle(post("/api/codes", { ...ISSUE, coach: Ruairi, label: "  Maya  " }));
    await handle(post("/api/codes", { ...ISSUE, coach: Ruairi, label: "   " }));
    expect(core.issueAccessCode).toHaveBeenNthCalledWith(1, { coachId: "coach-1", label: "Maya", expiresInDays: 14 });
    expect(core.issueAccessCode).toHaveBeenNthCalledWith(2, { coachId: "coach-1", expiresInDays: 14 });
  });

  it("accepts the ends of the expiry range", async () => {
    const { handle } = setup();
    expect((await handle(post("/api/codes", { ...ISSUE, expiresInDays: 1 }))).status).toBe(201);
    expect((await handle(post("/api/codes", { ...ISSUE, expiresInDays: 90 }))).status).toBe(201);
  });

  const invalid: Array<[string, unknown]> = [
    ["zero days", { ...ISSUE, expiresInDays: 0 }],
    ["91 days", { ...ISSUE, expiresInDays: 91 }],
    ["a fractional number of days", { ...ISSUE, expiresInDays: 1.5 }],
    ["days as text", { ...ISSUE, expiresInDays: "14" }],
    ["no days", { label: "Maya" }],
    ["a negative number of days", { ...ISSUE, expiresInDays: -3 }],
    ["a 65 character label", { ...ISSUE, label: "x".repeat(65) }],
    ["an email as the label", { ...ISSUE, label: "maya@example.test" }],
    ["a control character in the label", { ...ISSUE, label: "Ma\nya" }],
    ["a numeric label", { ...ISSUE, label: 12 }],
    ["an empty coach key", { ...ISSUE, coach: "" }],
    ["a numeric coach key", { ...ISSUE, coach: 7 }],
    // An old page posting the id would otherwise be read as "no coach" and get a 201.
    ["a coach id in the retired field", { ...ISSUE, coachId: "coach-1" }],
    ["a null coach id in the retired field", { ...ISSUE, coachId: null }],
    ["an array body", [ISSUE]],
    ["a JSON null body", null],
    ["malformed JSON", "{nope"],
  ];

  it.each(invalid)("refuses %s with a 400 and mints nothing", async (_name, body) => {
    const { handle, core } = setup();
    const res = await handle(post("/api/codes", body));
    expect(res.status).toBe(400);
    expect(core.issueAccessCode).not.toHaveBeenCalled();
  });

  it.each([
    ["a key nobody was shown", "somebody-else"],
    ["a real coach id, which is not a key", "coach-1"],
  ])("refuses %s as an unknown coach and mints nothing", async (_name, coach) => {
    const { handle, core } = setup();
    const res = await handle(post("/api/codes", { ...ISSUE, coach }));
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body).error).toBe("unknown coach");
    expect(core.issueAccessCode).not.toHaveBeenCalled();
  });

  it("answers a backend failure with a generic 502", async () => {
    const core = fakeCore({ issueAccessCode: vi.fn(async () => { throw new Error("appwrite said something private"); }) });
    const { handle } = setup({}, core);
    const res = await handle(post("/api/codes", ISSUE));
    expect(res.status).toBe(502);
    expect(res.body).not.toContain("private");
  });

  it("logs the issue without the full code", async () => {
    const { handle, log } = setup();
    await handle(post("/api/codes", ISSUE));
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain("issued");
    expect(logged).not.toContain("EA-4F7K2X9M");
    expect(logged).toContain(maskCode("EA-4F7K2X9M"));
  });
});

describe("revoking a code", () => {
  it("revokes a canonical code and says so", async () => {
    const { handle, core } = setup();
    const res = await handle(post("/api/codes/EA-4F7K2X9M/revoke", {}));
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: "revoked" });
    expect(core.revokeAccessCode).toHaveBeenCalledWith("EA-4F7K2X9M");
  });

  it("normalises what the path carries, so a typed form reaches the core canonical", async () => {
    const { handle, core } = setup();
    await handle(post("/api/codes/ea%204f7k2x9m/revoke", {}));
    expect(core.revokeAccessCode).toHaveBeenCalledWith("EA-4F7K2X9M");
  });

  it("answers 409 for a claimed code, 404 for an unknown one", async () => {
    const claimed = setup({}, fakeCore({ revokeAccessCode: vi.fn(async () => "already-claimed" as const) }));
    const missing = setup({}, fakeCore({ revokeAccessCode: vi.fn(async () => "not-found" as const) }));
    expect((await claimed.handle(post("/api/codes/EA-4F7K2X9M/revoke", {}))).status).toBe(409);
    expect((await missing.handle(post("/api/codes/EA-4F7K2X9M/revoke", {}))).status).toBe(404);
  });

  it.each(["nonsense", "EA-4F7K2X9", "EA-4F7K2X9MM", "%E0%A4%A"])("refuses %s as not a code, without calling the core", async (typed) => {
    const { handle, core } = setup();
    expect((await handle(post(`/api/codes/${typed}/revoke`, {}))).status).toBe(400);
    expect(core.revokeAccessCode).not.toHaveBeenCalled();
  });

  it("answers a backend failure with a generic 502", async () => {
    const core = fakeCore({ revokeAccessCode: vi.fn(async () => { throw new Error("private detail"); }) });
    const { handle } = setup({}, core);
    const res = await handle(post("/api/codes/EA-4F7K2X9M/revoke", {}));
    expect(res.status).toBe(502);
    expect(res.body).not.toContain("private");
  });
});

describe("the page", () => {
  it("is served with a CSP that allows its own script and style by hash and nothing inline otherwise", async () => {
    const { handle } = setup({ html: REAL_HTML });
    const res = await handle(get("/"));
    const csp = res.headers["Content-Security-Policy"];

    expect(res.status).toBe(200);
    expect(res.headers["Content-Type"]).toContain("text/html");
    expect(csp).toBe(contentSecurityPolicy(REAL_HTML));
    expect(csp).toMatch(/script-src 'sha256-[A-Za-z0-9+/=]+'(;|$)/);
    expect(csp).toMatch(/style-src 'sha256-[A-Za-z0-9+/=]+'(;|$)/);
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it("has exactly one script and one style, so the hashes cover everything", () => {
    expect(REAL_HTML.match(/<script\b/g)).toHaveLength(1);
    expect(REAL_HTML.match(/<style\b/g)).toHaveLength(1);
    expect(REAL_HTML).not.toMatch(/<script[^>]*\ssrc=/);
    expect(REAL_HTML).not.toMatch(/\son[a-z]+\s*=/i);
    expect(REAL_HTML).not.toMatch(/\sstyle\s*=/i);
  });

  it("builds every server-supplied value with textContent, never markup", () => {
    expect(REAL_HTML).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });

  it("hashes change when the script changes", () => {
    expect(contentSecurityPolicy("<script>a()</script>")).not.toBe(contentSecurityPolicy("<script>b()</script>"));
  });

  it("serves the page at both / and /index.html and nothing else as HTML", async () => {
    const { handle } = setup({ html: REAL_HTML });
    expect((await handle(get("/"))).body).toBe(REAL_HTML);
    expect((await handle(get("/index.html"))).body).toBe(REAL_HTML);
    expect((await handle(get("/admin.html"))).status).toBe(404);
  });

  it("references no external origin", () => {
    expect(REAL_HTML).not.toMatch(/https?:\/\//);
  });
});

describe("the listening server", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => { s.closeAllConnections(); s.close(resolve); })));
  });

  async function start(deps: Partial<AdminDeps> = {}) {
    const { handle, core } = setup({ html: REAL_HTML, ...deps });
    const server = createAdminServer(handle);
    servers.push(server);
    const port = await listenLoopback(server, 0);
    return { server, port, core };
  }

  function send(port: number, opts: { method?: string; path: string; headers?: Record<string, string>; body?: string }) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const headers = { "Tailscale-User-Login": LOGIN, ...opts.headers };
      const req = httpRequest({ host: "127.0.0.1", port, method: opts.method ?? "GET", path: opts.path, headers }, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on("error", reject);
      req.end(opts.body);
    });
  }

  it("binds to loopback only", async () => {
    const { server } = await start();
    const address = server.address();
    expect(BIND_ADDRESS).toBe("127.0.0.1");
    expect(address && typeof address === "object" && address.address).toBe("127.0.0.1");
  });

  it("serves the page and the overview over a real socket", async () => {
    const { port } = await start();
    const page = await send(port, { path: "/", headers: { Host: `127.0.0.1:${port}` } });
    expect(page.status).toBe(200);
    expect(page.body).toContain("Early-access codes");
    const overview = await send(port, { path: "/api/overview?x=1", headers: { Host: `127.0.0.1:${port}` } });
    expect(JSON.parse(overview.body).codes).toHaveLength(1);
  });

  it("refuses a request without the login over a real socket", async () => {
    const { port, core } = await start();
    const bare = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path: "/api/overview", headers: { Host: `127.0.0.1:${port}` } }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      });
      req.on("error", reject);
      req.end();
    });
    expect(bare).toBe(403);
    expect(core.listAccessCodes).not.toHaveBeenCalled();
  });

  it("refuses a rebound Host over a real socket", async () => {
    const { port, core } = await start();
    const res = await send(port, { path: "/api/overview", headers: { Host: "evil.example" } });
    expect(res.status).toBe(403);
    expect(core.listAccessCodes).not.toHaveBeenCalled();
  });

  it("issues over a real socket with the headers the page sends", async () => {
    const { port, core } = await start();
    const host = `127.0.0.1:${port}`;
    const res = await send(port, {
      method: "POST",
      path: "/api/codes",
      headers: { Host: host, Origin: `http://${host}`, "Content-Type": "application/json", "X-SNB-Admin": "1" },
      body: JSON.stringify(ISSUE),
    });
    expect(res.status).toBe(201);
    expect(core.issueAccessCode).toHaveBeenCalledOnce();
  });

  it("cuts off an oversized body with 413 before it reaches the handler", async () => {
    const { port, core } = await start();
    const host = `127.0.0.1:${port}`;
    const res = await send(port, {
      method: "POST",
      path: "/api/codes",
      headers: { Host: host, Origin: `http://${host}`, "Content-Type": "application/json", "X-SNB-Admin": "1" },
      body: "x".repeat(MAX_BODY_BYTES * 4),
    });
    expect(res.status).toBe(413);
    expect(core.issueAccessCode).not.toHaveBeenCalled();
  });
});

describe("server.mts", () => {
  // The process is the only place SNB_ADMIN_LOGIN is read, so the refusal to
  // start without it is tested on the process, not on a function. It must exit
  // before it asks for the Appwrite key, so none is set and none is needed.
  const run = (env: Record<string, string>) =>
    spawnSync(process.execPath, ["--import", "tsx", "admin/server.mts"], {
      cwd: process.cwd(),
      env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
      encoding: "utf8",
      timeout: 60_000,
    });

  it.each([
    ["unset", {}],
    ["empty", { SNB_ADMIN_LOGIN: "" }],
    ["only whitespace", { SNB_ADMIN_LOGIN: "   " }],
  ])("exits non-zero with a clear message when SNB_ADMIN_LOGIN is %s", (_name, env) => {
    const result = run(env);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("SNB_ADMIN_LOGIN is required");
    // It never got as far as listening.
    expect(result.stdout).not.toContain("listening");
  }, 90_000);
});

describe("the early-access requests", () => {
  const withNow = (core = fakeCore()) => setup({ now: () => NOW }, core);

  it("lists them with exactly the whitelisted fields, so an extra column from the layer below stays inside", async () => {
    const leaky = { ...leadRecord(), ip: "203.0.113.9", userAgent: "x", consentText: "full text" };
    const core = fakeCore({ leads: fakeLeads({ listLeads: vi.fn(async () => ({ leads: [leaky as LeadRecord], total: 1 })) }) });
    const { handle } = withNow(core);
    const res = await handle(get("/api/leads"));

    expect(res.status).toBe(200);
    const data = JSON.parse(res.body);
    expect(Object.keys(data.leads[0]).sort()).toEqual(
      ["athletes", "attempts", "consentVersion", "createdAt", "email", "emailError", "emailNotSent", "id", "notifyAt", "notifyStatus", "replyAt", "replyStatus", "source"],
    );
    for (const secret of ["203.0.113.9", "userAgent", "full text"]) expect(res.body).not.toContain(secret);
    expect(data.total).toBe(1);
    expect(data.emailSetup).toEqual({ configured: true });
  });

  it("keeps their addresses out of the overview, which is where the people and codes are", async () => {
    const { handle } = withNow();
    const res = await handle(get("/api/overview"));
    expect(res.body).not.toContain("asha@example.test");
  });

  it("flags a failed email, and a pending one only once it has had time to send", async () => {
    const fresh = leadRecord({ id: `ea_${"1".repeat(32)}`, replyStatus: "pending", notifyStatus: "pending", createdAt: new Date(NOW - PENDING_GRACE_MS + 5_000).toISOString() });
    const stale = leadRecord({ id: `ea_${"2".repeat(32)}`, replyStatus: "pending", notifyStatus: "sent", createdAt: new Date(NOW - PENDING_GRACE_MS - 5_000).toISOString() });
    const failed = leadRecord({ id: `ea_${"3".repeat(32)}`, notifyStatus: "failed", emailError: "rejected" });
    const sent = leadRecord({ id: `ea_${"4".repeat(32)}` });
    const core = fakeCore({ leads: fakeLeads({ listLeads: vi.fn(async () => ({ leads: [fresh, stale, failed, sent], total: 4 })) }) });
    const { handle } = withNow(core);
    const flags = (JSON.parse((await handle(get("/api/leads"))).body).leads as Array<{ id: string; emailNotSent: boolean }>).map((l) => l.emailNotSent);
    expect(flags).toEqual([false, true, true, false]);
  });

  it("says which Resend settings are missing, by name, when the process cannot send", async () => {
    const core = fakeCore({ leads: fakeLeads({ emailSetup: vi.fn(() => ({ configured: false, missing: ["RESEND_API_KEY", "EARLY_ACCESS_FROM"] })) }) });
    const { handle } = withNow(core);
    expect(JSON.parse((await handle(get("/api/leads"))).body).emailSetup).toEqual({ configured: false, missing: ["RESEND_API_KEY", "EARLY_ACCESS_FROM"] });
  });

  it("answers a failed read with a generic 502 and logs the class only", async () => {
    const boom = Object.assign(new Error("secret filter email=asha@example.test"), { code: 500, type: "general_unknown" });
    const core = fakeCore({ leads: fakeLeads({ listLeads: vi.fn(async () => { throw boom; }) }) });
    const { handle, log } = withNow(core);
    const res = await handle(get("/api/leads"));
    expect(res.status).toBe(502);
    expect(res.body).not.toContain("asha@example.test");
    expect(log.mock.calls.flat().join("\n")).not.toContain("asha@example.test");
  });

  describe("resend", () => {
    it("passes the id to the core and returns the row as it now is", async () => {
      const after = leadRecord({ replyStatus: "sent", notifyStatus: "sent" });
      const core = fakeCore({ leads: fakeLeads({ resendLeadEmails: vi.fn(async () => ({ status: "done", lead: after }) as ResendOutcome) }) });
      const { handle } = withNow(core);
      const res = await handle(post(`/api/leads/${LEAD_A}/resend`, {}));
      expect(res.status).toBe(200);
      expect(core.leads.resendLeadEmails).toHaveBeenCalledWith(LEAD_A);
      expect(JSON.parse(res.body).lead.emailNotSent).toBe(false);
    });

    it("answers 503 with the names of what is missing when the process has no email settings", async () => {
      const core = fakeCore({ leads: fakeLeads({ resendLeadEmails: vi.fn(async () => ({ status: "not-configured", missing: ["RESEND_API_KEY"] }) as ResendOutcome) }) });
      const { handle } = withNow(core);
      const res = await handle(post(`/api/leads/${LEAD_A}/resend`, {}));
      expect(res.status).toBe(503);
      expect(JSON.parse(res.body).missing).toEqual(["RESEND_API_KEY"]);
    });

    it("answers 404 for a request that is gone", async () => {
      const core = fakeCore({ leads: fakeLeads({ resendLeadEmails: vi.fn(async () => ({ status: "not-found" }) as ResendOutcome) }) });
      expect((await withNow(core).handle(post(`/api/leads/${LEAD_A}/resend`, {}))).status).toBe(404);
    });

    it.each(["ea_short", `EA_${"a".repeat(32)}`, `ea_${"g".repeat(32)}`, "x"])("refuses %s as an id before the core hears of it", async (id) => {
      const { handle, core } = withNow();
      expect((await handle(post(`/api/leads/${id}/resend`, {}))).status).toBe(400);
      expect(core.leads.resendLeadEmails).not.toHaveBeenCalled();
    });

    it("answers a thrown error with a generic 502", async () => {
      const core = fakeCore({ leads: fakeLeads({ resendLeadEmails: vi.fn(async () => { throw new Error("asha@example.test"); }) }) });
      const res = await withNow(core).handle(post(`/api/leads/${LEAD_A}/resend`, {}));
      expect(res.status).toBe(502);
      expect(res.body).not.toContain("asha@example.test");
    });
  });

  describe("delete", () => {
    it("deletes and says so, or says it was already gone", async () => {
      const core = fakeCore();
      const { handle } = withNow(core);
      expect((await handle(post(`/api/leads/${LEAD_A}/delete`, {}))).status).toBe(200);
      expect(core.leads.deleteLead).toHaveBeenCalledWith(LEAD_A);
      (core.leads.deleteLead as ReturnType<typeof vi.fn>).mockResolvedValueOnce("not-found");
      expect((await handle(post(`/api/leads/${LEAD_A}/delete`, {}))).status).toBe(404);
    });

    it("refuses a malformed id and a state change without the page's headers", async () => {
      const { handle, core } = withNow();
      expect((await handle(post("/api/leads/nope/delete", {}))).status).toBe(400);
      expect((await handle(post(`/api/leads/${LEAD_A}/delete`, {}, { "x-snb-admin": undefined }))).status).toBe(403);
      expect((await handle(post(`/api/leads/${LEAD_A}/delete`, {}, { origin: "https://evil.example" }))).status).toBe(403);
      expect((await handle(post(`/api/leads/${LEAD_A}/delete`, {}, { "tailscale-user-login": "someone@else.test" }))).status).toBe(403);
      expect(core.leads.deleteLead).not.toHaveBeenCalled();
    });

    it("is POST only, and the list is GET only", async () => {
      const { handle } = withNow();
      expect((await handle(get(`/api/leads/${LEAD_A}/delete`))).status).toBe(405);
      expect((await handle(get(`/api/leads/${LEAD_A}/resend`))).status).toBe(405);
      expect((await handle(post("/api/leads", {}))).status).toBe(405);
    });
  });

  it("uses the same id shape as the table module", () => {
    expect(REAL_LEAD_ID.test(LEAD_A)).toBe(true);
    // The handler keeps its own copy (it must not import the module that builds an Appwrite client); this pins the two together.
    const handlerSource = readFileSync(new URL("./handler.ts", import.meta.url), "utf8");
    expect(handlerSource).toContain(`const LEAD_ID = ${REAL_LEAD_ID.toString()};`);
  });
});

describe("the email template preview", () => {
  const EMAILS_HTML = readFileSync(new URL("./emails.html", import.meta.url), "utf8");
  const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 255, 128]);

  const render = vi.fn((id: string, scheme: "light" | "dark" | null) =>
    id === "auto-reply" || id === "notification"
      ? { subject: `Subject of ${id}`, html: `<html><body>${id} ${scheme ?? "auto"}</body></html>`, text: `Plain ${id}` }
      : null,
  );
  const asset = vi.fn((name: string) => (name === "hero.gif" ? { type: "image/gif", bytes: GIF } : null));
  const emails: EmailPreviews = {
    html: EMAILS_HTML,
    templates: [
      { id: "auto-reply", title: "Auto-reply", audience: "Them", schemes: ["dark"], preheader: "Pre", note: "Note" },
      { id: "notification", title: "Notification", audience: "You", schemes: ["light", "dark"], preheader: "Pre2", note: "Note2" },
    ],
    render,
    asset,
  };

  it("is not there when no previews were supplied", async () => {
    const { handle } = setup();
    for (const path of ["/emails", "/api/emails", "/emails/frame/auto-reply/dark", "/emails/text/auto-reply", "/emails/assets/hero.gif"]) {
      expect((await handle(get(path))).status).toBe(404);
    }
  });

  it("serves the page with a CSP that hashes its script and style and lets it frame only itself", async () => {
    const { handle } = setup({ emails });
    const res = await handle(get("/emails"));
    expect(res.status).toBe(200);
    expect(res.body).toBe(EMAILS_HTML);
    const csp = res.headers["Content-Security-Policy"];
    expect(csp).toBe(contentSecurityPolicy(EMAILS_HTML, { frames: true }));
    expect(csp).toContain("frame-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("unsafe-inline");
    expect(res.headers["X-Frame-Options"]).toBe("DENY");
    expect(contentSecurityPolicy(REAL_HTML)).not.toContain("frame-src");
  });

  it("lists the templates with their subjects for the page", async () => {
    const { handle } = setup({ emails });
    const data = JSON.parse((await handle(get("/api/emails"))).body);
    expect(data.templates.map((t: { id: string; subject: string; schemes: string[] }) => [t.id, t.subject, t.schemes])).toEqual([
      ["auto-reply", "Subject of auto-reply", ["dark"]],
      ["notification", "Subject of notification", ["light", "dark"]],
    ]);
  });

  it("serves a rendered email for framing by this origin only, under a CSP that allows its inline style and own assets and no script", async () => {
    const { handle } = setup({ emails });
    const res = await handle(get("/emails/frame/notification/dark"));
    expect(res.status).toBe(200);
    expect(res.body).toContain("notification dark");
    expect(render).toHaveBeenLastCalledWith("notification", "dark");
    expect(res.headers["X-Frame-Options"]).toBe("SAMEORIGIN");
    const csp = res.headers["Content-Security-Policy"];
    expect(csp).toContain("style-src 'unsafe-inline'");
    expect(csp).toContain("img-src 'self'");
    expect(csp).toContain("font-src 'self'");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toMatch(/script-src/);
    expect(csp).not.toMatch(/'unsafe-eval'/);

    await handle(get("/emails/frame/notification/auto"));
    expect(render).toHaveBeenLastCalledWith("notification", null);
  });

  it("404s an unknown template or scheme, and anything that is not a plain template name", async () => {
    const { handle } = setup({ emails });
    for (const path of [
      "/emails/frame/nope/dark",
      "/emails/frame/auto-reply/sepia",
      "/emails/frame/auto-reply",
      "/emails/frame/..%2Fx/dark",
      "/emails/text/nope",
      "/emails/text/auto-reply/extra",
    ]) {
      expect((await handle(get(path))).status, path).toBe(404);
    }
  });

  it("serves the plain-text part as text", async () => {
    const { handle } = setup({ emails });
    const res = await handle(get("/emails/text/auto-reply"));
    expect(res.status).toBe(200);
    expect(res.headers["Content-Type"]).toContain("text/plain");
    expect(res.body).toBe("Plain auto-reply");
  });

  it("serves a whitelisted asset as bytes with its type, and 404s everything else", async () => {
    const { handle } = setup({ emails });
    const res = await handle(get("/emails/assets/hero.gif"));
    expect(res.status).toBe(200);
    expect(res.headers["Content-Type"]).toBe("image/gif");
    expect(res.headers["Content-Type"]).not.toContain("text");
    expect(res.bytes).toEqual(GIF);
    expect(res.body).toBe("");
    for (const path of ["/emails/assets/other.gif", "/emails/assets/../server.mts", "/emails/assets/%2e%2e/x", "/emails/assets/fonts/../../x", "/emails/assets/a/b/c.gif", "/emails/assets/"]) {
      expect((await handle(get(path))).status, path).toBe(404);
    }
    expect(asset).not.toHaveBeenCalledWith(expect.stringContaining(".."));
  });

  it("is behind the same checks as everything else", async () => {
    const { handle } = setup({ emails });
    for (const path of ["/emails", "/emails/frame/auto-reply/dark", "/emails/assets/hero.gif", "/api/emails"]) {
      expect((await handle(get(path, { host: "evil.example" }))).status, path).toBe(403);
      expect((await handle(get(path, { "tailscale-user-login": "someone@else.test" }))).status, path).toBe(403);
      expect((await handle(post(path, {}))).status, path).toBe(405);
    }
  });

  it("has no way to send: no route, no button, no form", () => {
    expect(EMAILS_HTML).not.toMatch(/method:\s*["']POST/i);
    expect(EMAILS_HTML).not.toMatch(/<form\b/i);
    expect(EMAILS_HTML).not.toMatch(/\/api\/leads/);
  });

  describe("the page itself", () => {
    it("has one script and one style, nothing inline, no markup built from server text, no external origin", () => {
      expect(EMAILS_HTML.match(/<script\b/g)).toHaveLength(1);
      expect(EMAILS_HTML.match(/<style\b/g)).toHaveLength(1);
      expect(EMAILS_HTML).not.toMatch(/<script[^>]*\ssrc=/);
      expect(EMAILS_HTML).not.toMatch(/\son[a-z]+\s*=/i);
      expect(EMAILS_HTML).not.toMatch(/\sstyle\s*=/i);
      expect(EMAILS_HTML).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
      expect(EMAILS_HTML).not.toMatch(/https?:\/\//);
    });

    it("frames the email in a sandbox that allows no scripts", () => {
      const tag = /<iframe\b[^>]*>/.exec(EMAILS_HTML)?.[0] ?? "";
      expect(tag).toContain('sandbox="allow-same-origin"');
    });
  });

  it("sends an asset's bytes over a real socket without mangling them", async () => {
    const { handle } = setup({ emails });
    const server = createAdminServer(handle);
    try {
      const port = await listenLoopback(server, 0);
      const got = await new Promise<{ status: number; type: string | undefined; bytes: Buffer }>((resolve, reject) => {
        const req = httpRequest(
          { host: "127.0.0.1", port, path: "/emails/assets/hero.gif", headers: { Host: `127.0.0.1:${port}`, "Tailscale-User-Login": LOGIN } },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, type: res.headers["content-type"], bytes: Buffer.concat(chunks) }));
          },
        );
        req.on("error", reject);
        req.end();
      });
      expect(got.status).toBe(200);
      expect(got.type).toBe("image/gif");
      expect([...got.bytes]).toEqual([...GIF]);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe("the email template preview: groups and sample data", () => {
  const EMAILS_HTML = readFileSync(new URL("./emails.html", import.meta.url), "utf8");
  const POSTER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

  const known = new Set(["gallery:default", "gallery:long-text", "plain:"]);
  const render = vi.fn((id: string, scheme: "light" | "dark" | null, sample?: string) => {
    if (!known.has(`${id}:${sample ?? (id === "gallery" ? "default" : "")}`)) return null;
    return { subject: `Subject ${id} ${sample ?? "default"}`, html: `<html><body>${id} ${sample ?? "default"} ${scheme ?? "auto"}</body></html>`, text: `Plain ${id} ${sample ?? "default"}` };
  });
  const emails: EmailPreviews = {
    html: EMAILS_HTML,
    groups: [
      { id: "athlete", label: "Athletes" },
      { id: "coach", label: "Coaches" },
    ],
    templates: [
      {
        id: "gallery",
        title: "Gallery",
        audience: "Them",
        group: "athlete",
        schemes: ["light", "dark"],
        preheader: "Pre",
        note: "Note",
        samples: [
          { id: "default", label: "Default", preheader: "Pre default" },
          { id: "long-text", label: "Long text", preheader: "Pre long" },
        ],
      },
      { id: "plain", title: "Plain", audience: "You", group: "coach", schemes: ["light"], preheader: "Pre2", note: "Note2" },
    ],
    render,
    asset: (name) => (name === "fixtures/poster.jpg" ? { type: "image/jpeg", bytes: POSTER } : null),
  };

  it("lists the groups, each template's group and each sample with its own subject and inbox line", async () => {
    const { handle } = setup({ emails });
    const data = JSON.parse((await handle(get("/api/emails"))).body);
    expect(data.groups).toEqual([
      { id: "athlete", label: "Athletes" },
      { id: "coach", label: "Coaches" },
    ]);
    const gallery = data.templates[0];
    expect(gallery.group).toBe("athlete");
    expect(gallery.samples).toEqual([
      { id: "default", label: "Default", preheader: "Pre default", subject: "Subject gallery default" },
      { id: "long-text", label: "Long text", preheader: "Pre long", subject: "Subject gallery long-text" },
    ]);
    expect(data.templates[1].samples).toEqual([]);
  });

  it("serves a listed sample's frame and text, and passes the sample on", async () => {
    const { handle } = setup({ emails });
    const frame = await handle(get("/emails/frame/gallery/dark/long-text"));
    expect(frame.status).toBe(200);
    expect(frame.body).toContain("gallery long-text dark");
    expect(render).toHaveBeenLastCalledWith("gallery", "dark", "long-text");
    const text = await handle(get("/emails/text/gallery/long-text"));
    expect(text.status).toBe(200);
    expect(text.body).toBe("Plain gallery long-text");
    // With no sample in the path the default is asked for with no third argument.
    await handle(get("/emails/frame/gallery/light"));
    expect(render).toHaveBeenLastCalledWith("gallery", "light");
  });

  it("404s a sample the template does not list, and a sample on a template that lists none", async () => {
    const { handle } = setup({ emails });
    for (const path of ["/emails/frame/gallery/dark/nope", "/emails/text/gallery/nope", "/emails/frame/plain/light/default", "/emails/text/plain/default", "/emails/frame/gallery/dark/Long-Text", "/emails/frame/gallery/dark/a/b"]) {
      expect((await handle(get(path))).status, path).toBe(404);
    }
  });

  it("serves a fixture picture under assets/fixtures and nothing that climbs out of it", async () => {
    const { handle } = setup({ emails });
    const res = await handle(get("/emails/assets/fixtures/poster.jpg"));
    expect(res.status).toBe(200);
    expect(res.headers["Content-Type"]).toBe("image/jpeg");
    expect(res.bytes).toEqual(POSTER);
    for (const path of ["/emails/assets/fixtures/other.jpg", "/emails/assets/fixtures/../poster.jpg", "/emails/assets/fixtures/a/b.jpg", "/emails/assets/other/poster.jpg"]) {
      expect((await handle(get(path))).status, path).toBe(404);
    }
  });
});
