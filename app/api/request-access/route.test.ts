// @vitest-environment node
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The public sign-up. Real route, real sink, a temp file for the sink. The
 * limiter is module state, so each test that needs a clean budget gets a fresh
 * module.
 */

let dir: string;
let file: string;

async function load() {
  vi.resetModules();
  return (await import("./route")).POST;
}

const post = (body: unknown, ip = "203.0.113.7") =>
  new Request("http://localhost/api/request-access", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "snb-leads-"));
  file = join(dir, "leads.jsonl");
  process.env.SNB_LEADS_FILE = file;
  process.env.NEXT_PUBLIC_PUBLIC_SITE = "on";
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  delete process.env.SNB_LEADS_FILE;
  delete process.env.NEXT_PUBLIC_PUBLIC_SITE;
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe("POST /api/request-access", () => {
  it("stores one line per request and says nothing about what it stored", async () => {
    const POST = await load();
    const res = await POST(post({ email: "Coach@Example.com", athletes: "16-30", source: "hero" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const [line] = (await readFile(file, "utf8")).trim().split("\n");
    expect(JSON.parse(line)).toMatchObject({ email: "coach@example.com", athletes: "16-30", source: "hero" });
  });

  it("400s on a bad email and stores nothing", async () => {
    const POST = await load();
    const res = await POST(post({ email: "nope" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "email" });
    await expect(readFile(file, "utf8")).rejects.toThrow();
  });

  it("400s on a body that is not JSON", async () => {
    const POST = await load();
    expect((await POST(post("{not json"))).status).toBe(400);
  });

  it("answers a bot like a success and stores nothing", async () => {
    const POST = await load();
    const res = await POST(post({ email: "a@b.co", website: "x" }));
    expect(res.status).toBe(200);
    await expect(readFile(file, "utf8")).rejects.toThrow();
  });

  it("limits one caller to five requests in the window, with Retry-After", async () => {
    const POST = await load();
    for (let i = 0; i < 5; i++) expect((await POST(post({ email: `a${i}@b.co` }))).status).toBe(200);
    const blocked = await POST(post({ email: "a6@b.co" }));
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    // Someone else is unaffected.
    expect((await POST(post({ email: "x@y.co" }, "198.51.100.9"))).status).toBe(200);
  });

  it("garbage does not spend the limit", async () => {
    const POST = await load();
    for (let i = 0; i < 10; i++) await POST(post({ email: "nope" }));
    expect((await POST(post({ email: "a@b.co" }))).status).toBe(200);
  });

  it("503s when no sink is configured, so a public deploy cannot swallow sign-ups", async () => {
    delete process.env.SNB_LEADS_FILE;
    const POST = await load();
    const res = await POST(post({ email: "a@b.co" }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "unavailable" });
  });
});
