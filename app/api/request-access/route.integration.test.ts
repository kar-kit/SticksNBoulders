// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appwrite, resetAppwrite, routeRequest } from "../route-test-kit";
import { earlyAccessRowId } from "@/appwrite/documents/early-access-admin";

/**
 * The real route and the real admin module, against the in-memory Appwrite and
 * a fake fetch standing in for Resend. Nothing leaves the process: the fetch is
 * replaced before any code runs, and a test fails if anything else is called.
 */

const deferred: Array<() => Promise<void>> = [];

vi.mock("node-appwrite", async (importActual) =>
  (await import("../route-test-kit")).fakeNodeAppwrite(await importActual<typeof import("node-appwrite")>()),
);
vi.mock("@/appwrite/env", async () => (await import("../route-test-kit")).fakeEnv);
vi.mock("next/server", async (importActual) => ({
  ...(await importActual<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => void deferred.push(task),
}));

const calls: Array<{ url: string; init: RequestInit }> = [];
let resend: () => Response = () => new Response(JSON.stringify({ id: "m_1" }), { status: 200 });

async function load() {
  vi.resetModules();
  return (await import("./route")).POST;
}

const settle = async () => {
  while (deferred.length) await deferred.shift()!();
};

beforeEach(() => {
  resetAppwrite();
  calls.length = 0;
  deferred.length = 0;
  resend = () => new Response(JSON.stringify({ id: "m_1" }), { status: 200 });
  vi.stubEnv("NEXT_PUBLIC_PUBLIC_SITE", "on");
  vi.stubEnv("RESEND_API_KEY", "re_fake_key_for_tests");
  vi.stubEnv("EARLY_ACCESS_FROM", "Sticks N Boulders <hello@mail.example.co.uk>");
  vi.stubEnv("EARLY_ACCESS_NOTIFY_TO", "joey@example.com");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return resend();
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const post = (body: unknown, ip?: string) => routeRequest("/api/request-access", { body, ip });
const rows = () => appwrite.tables.early_access_requests ?? [];

describe("POST /api/request-access with the table and Resend", () => {
  it("stores the lead server-only and sends the two emails after answering", async () => {
    const POST = await load();
    const res = await POST(post({ email: "Coach@Example.com", athletes: "16-30", source: "pricing" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      $id: earlyAccessRowId("coach@example.com"),
      email: "coach@example.com",
      athletes: "16-30",
      source: "pricing",
      reply_status: "pending",
      $permissions: [],
    });
    expect(calls).toEqual([]);

    await settle();
    expect(calls.map((c) => c.url)).toEqual(["https://api.resend.com/emails", "https://api.resend.com/emails"]);
    const bodies = calls.map((c) => JSON.parse(String(c.init.body)));
    expect(bodies.map((b) => b.to[0]).sort()).toEqual(["coach@example.com", "joey@example.com"]);
    expect(rows()[0]).toMatchObject({ reply_status: "sent", notify_status: "sent", email_attempts: 1 });
    expect(rows()[0].reply_at).toBeTruthy();
    // The key goes in the header and nowhere else.
    expect(JSON.stringify(bodies)).not.toContain("re_fake_key_for_tests");
    expect(JSON.stringify(rows())).not.toContain("re_fake_key_for_tests");
  });

  it("keeps the lead and flags the emails when Resend refuses, logging no address", async () => {
    resend = () => new Response(JSON.stringify({ message: "invalid to coach@example.com" }), { status: 403 });
    const POST = await load();
    const res = await POST(post({ email: "coach@example.com" }));
    expect(res.status).toBe(200);
    await settle();
    expect(rows()[0]).toMatchObject({ reply_status: "failed", notify_status: "failed", email_error: "http-403" });
    const logged = vi.mocked(console.error).mock.calls.flat().join("\n");
    expect(logged).toContain("auto-reply not sent (http-403)");
    expect(logged).not.toMatch(/coach@example\.com|re_fake_key/);
  });

  it("keeps the lead and flags it 'not-configured' when the Resend variables are missing", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const POST = await load();
    expect((await POST(post({ email: "coach@example.com" }))).status).toBe(200);
    await settle();
    expect(calls).toEqual([]);
    expect(rows()[0]).toMatchObject({ reply_status: "failed", notify_status: "failed", email_error: "not-configured" });
    expect(vi.mocked(console.error).mock.calls.flat().join("\n")).toContain("missing or invalid: RESEND_API_KEY");
  });

  it("stores one row and sends one pair of emails for the same address asked for twice, answering alike", async () => {
    const POST = await load();
    const first = await POST(post({ email: "coach@example.com" }));
    await settle();
    const second = await POST(post({ email: "COACH@example.com" }));
    await settle();
    expect(await second.json()).toEqual(await first.json());
    expect(rows()).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });

  it("refuses everyone past the hourly cap without storing or sending", async () => {
    vi.stubEnv("EARLY_ACCESS_HOURLY_CAP", "2");
    const POST = await load();
    expect((await POST(post({ email: "a@b.co" }))).status).toBe(200);
    expect((await POST(post({ email: "c@d.co" }))).status).toBe(200);
    const res = await POST(post({ email: "e@f.co" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("900");
    expect(rows()).toHaveLength(2);
  });

  it("is 404 with the public site off, touching nothing", async () => {
    vi.stubEnv("NEXT_PUBLIC_PUBLIC_SITE", "");
    const POST = await load();
    expect((await POST(post({ email: "a@b.co" }))).status).toBe(404);
    expect(rows()).toEqual([]);
    expect(appwrite.adminReads).toEqual([]);
  });

  it("only ever uses the API key client, never a session", async () => {
    const POST = await load();
    await POST(post({ email: "coach@example.com" }));
    await settle();
    expect(appwrite.keylessCalls).toEqual([]);
  });
});
