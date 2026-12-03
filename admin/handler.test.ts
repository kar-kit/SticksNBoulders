// @vitest-environment node
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { request as httpRequest } from "node:http";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccessCodeView, PersonView } from "../appwrite/documents/access-code-admin";
import {
  BIND_ADDRESS,
  MAX_BODY_BYTES,
  contentSecurityPolicy,
  createAdminHandler,
  createAdminServer,
  listenLoopback,
  maskCode,
  type AdminCore,
  type AdminDeps,
  type AdminRequest,
} from "./handler";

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
