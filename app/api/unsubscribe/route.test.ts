// @vitest-environment node
import { signUnsubscribeToken, UNSUBSCRIBE_KEYS_ENV } from "@/lib/email/unsubscribe-token";
import { appwrite, resetAppwrite } from "../route-test-kit";

/**
 * /unsubscribe. The route, the admin module and the write helper are real; only
 * node-appwrite is replaced. The properties that matter: a GET never writes
 * (mail scanners open links), a POST writes once, a replay writes nothing, and
 * a token for one user and one target changes only that.
 */

vi.mock("node-appwrite", async (actual) =>
  (await import("../route-test-kit")).fakeNodeAppwrite(await actual<object>()),
);
vi.mock("@/appwrite/env", async () => (await import("../route-test-kit")).fakeEnv);

const { GET, POST } = await import("./route");
const { TablesDB } = await import("node-appwrite");

// A made-up secret, used only here.
const KEYS = [{ kid: "1", secret: "t".repeat(40) }];
const USER = "athlete_sam";
const OTHER = "athlete_alex";
const NOW = new Date();

const token = (over: Partial<Parameters<typeof signUnsubscribeToken>[0]> = {}) =>
  signUnsubscribeToken({ keys: KEYS, userId: USER, target: "weekly_summary", now: NOW, ...over });

let ip = 0;
const at = (t: string | null) => `https://app.example.test/unsubscribe${t === null ? "" : `?t=${t}`}`;
const get = (t: string | null) => GET(new Request(at(t), { headers: { "x-forwarded-for": `10.0.0.${++ip}` } }));
const post = (t: string | null, body = "", address = `10.0.0.${++ip}`) =>
  POST(new Request(at(t), { method: "POST", body, headers: { "x-forwarded-for": address, "content-type": "application/x-www-form-urlencoded" } }));
const ONE_CLICK = "List-Unsubscribe=One-Click";
const rows = () => appwrite.tables.email_prefs ?? [];

beforeEach(() => {
  resetAppwrite();
  appwrite.tables.email_prefs = [];
  vi.stubEnv(UNSUBSCRIBE_KEYS_ENV, `1:${KEYS[0].secret}`);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /unsubscribe", () => {
  it("shows a button for a valid link and writes nothing, reads nothing", async () => {
    const response = await get(token());
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain('method="post"');
    expect(page).toContain("Stop these emails");
    expect(page).toContain("the weekly summary email");
    expect(appwrite.writes).toEqual([]);
    expect(appwrite.adminReads).toEqual([]);
  });

  it("never writes however many times it is opened, as a scanner would", async () => {
    const t = token();
    for (let i = 0; i < 5; i += 1) await get(t);
    expect(appwrite.writes).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it("answers the same page for a missing, malformed, tampered, wrong-key and expired token, naming no reason", async () => {
    const good = token();
    const tampered = `${good.slice(0, -2)}xx`;
    const expired = signUnsubscribeToken({ keys: KEYS, userId: USER, target: "all", now: new Date("2020-01-01T00:00:00Z"), ttlMs: 1000 });
    const wrongKey = signUnsubscribeToken({ keys: [{ kid: "9", secret: "z".repeat(40) }], userId: USER, target: "all", now: NOW });
    const pages = new Set<string>();
    for (const t of [null, "", "garbage", tampered, expired, wrongKey]) {
      const response = await get(t);
      expect(response.status, String(t)).toBe(400);
      pages.add(await response.text());
    }
    expect(pages.size).toBe(1);
    expect([...pages][0]).toContain("This link does not work");
    expect(appwrite.writes).toEqual([]);
  });

  it("sends the headers a link opened from an email needs: no store, no referrer, no robots, a tight policy, no cookie", async () => {
    const response = await get(token());
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-robots-tag")).toContain("noindex");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("content-type")).toContain("text/html");
  });

  it("503 when no signing key is configured, and when the key list is malformed, without saying which", async () => {
    vi.stubEnv(UNSUBSCRIBE_KEYS_ENV, "");
    expect((await get(token())).status).toBe(503);
    vi.stubEnv(UNSUBSCRIBE_KEYS_ENV, "1:short");
    expect((await get(token())).status).toBe(503);
    const logged = JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls);
    expect(logged).not.toContain("short");
  });
});

describe("POST /unsubscribe", () => {
  it("switches off the one kind the token names, creates the row at the user's id, and says so", async () => {
    const response = await post(token());
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("You will not get the weekly summary email any more.");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      $id: USER,
      user_id: USER,
      email_on: true,
      em_weekly_summary: false,
      em_comment: true,
      em_program_updated: true,
      updated_via: "link",
    });
    expect(rows()[0].$permissions).toEqual([`read("user:${USER}")`]);
  });

  it("switches the master switch off for an `all` token and leaves the individual kinds as they were", async () => {
    await post(token({ target: "all" }));
    expect(rows()[0]).toMatchObject({ email_on: false, em_weekly_summary: true, em_comment: true });
  });

  it("merges over an existing row: one link does not reset the user's other choices", async () => {
    await post(token({ target: "comment" }));
    await post(token({ target: "weekly_summary" }));
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ em_comment: false, em_weekly_summary: false, em_thread_reply: true });
  });

  it("is a no-op on replay: the second use finds the switch off and writes nothing", async () => {
    const t = token();
    await post(t);
    const writesAfterFirst = appwrite.writes.length;
    const again = await post(t);
    expect(again.status).toBe(200);
    expect(await again.text()).toContain("Already off");
    expect(appwrite.writes).toHaveLength(writesAfterFirst);
  });

  it("does not write for a master-off user either, and a kind already off stays off", async () => {
    await post(token({ target: "all" }));
    const writes = appwrite.writes.length;
    expect(await (await post(token({ target: "all" }))).text()).toContain("Already off");
    expect(appwrite.writes).toHaveLength(writes);
  });

  it("changes only the user in the token: nobody else's row is touched or created", async () => {
    await post(token({ userId: OTHER, target: "comment" }));
    expect(rows().map((r) => r.$id)).toEqual([OTHER]);
    await post(token());
    expect(rows().map((r) => r.$id).sort()).toEqual([OTHER, USER].sort());
    expect(rows().find((r) => r.$id === OTHER)).toMatchObject({ em_comment: false, em_weekly_summary: true });
  });

  it("answers a mail provider's one-click POST with a bare 200 and does the same write", async () => {
    const response = await post(token(), ONE_CLICK);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toBe("Unsubscribed");
    expect(rows()[0]).toMatchObject({ em_weekly_summary: false, updated_via: "link" });
  });

  it("takes the user and the target from the token alone: a form body naming another user or kind changes nothing extra", async () => {
    await post(token(), `${ONE_CLICK}&user=${OTHER}&target=all&u=${OTHER}`);
    expect(rows().map((r) => r.$id)).toEqual([USER]);
    expect(rows()[0]).toMatchObject({ email_on: true, em_weekly_summary: false });
  });

  it("400 for a bad token, writing nothing, with the same page as GET", async () => {
    for (const t of [null, "garbage", `${token().slice(0, -2)}xx`]) {
      const response = await post(t);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("This link does not work");
    }
    expect(appwrite.writes).toEqual([]);
  });

  it("503 while schema v34 is not applied, changing nothing and saying so plainly", async () => {
    vi.spyOn(TablesDB.prototype, "listRows").mockRejectedValueOnce(
      Object.assign(new Error("Table with the requested ID could not be found."), { code: 404, type: "table_not_found" }),
    );
    const response = await post(token());
    expect(response.status).toBe(503);
    expect(await response.text()).toContain("Nothing has been changed");
    expect(appwrite.writes).toEqual([]);
  });

  it("503 on any other failure, logging a fixed line with no token, id or address", async () => {
    const t = token();
    vi.spyOn(TablesDB.prototype, "listRows").mockRejectedValueOnce(new Error(`boom for ${USER} sam@example.com ${t}`));
    expect((await post(t)).status).toBe(503);
    const logged = JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls);
    expect(logged).not.toContain(USER);
    expect(logged).not.toContain("example.com");
    expect(logged).not.toContain(t);
  });

  it("429 for one address after too many posts, and a different address is unaffected", async () => {
    const t = token();
    let last = 200;
    for (let i = 0; i < 61; i += 1) last = (await post(t, "", "192.0.2.1")).status;
    expect(last).toBe(429);
    expect((await post(t, "", "192.0.2.2")).status).toBe(200);
  });
});
