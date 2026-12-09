import { describe, expect, it } from "vitest";
import { createRateLimiter } from "@/lib/auth/rate-limit";
import type { StoreOutcome } from "@/appwrite/documents/early-access-admin";
import type { LeadRecord } from "@/appwrite/documents/early-access-admin";
import type { EmailConfig } from "@/lib/marketing/email/config";
import type { Mailer, OutgoingEmail } from "@/lib/marketing/email/send";
import { EARLY_ACCESS_CONSENT } from "@/lib/marketing/leads";
import { MAX_BODY_CHARS, processRequestAccess, type RequestAccessDeps, type RequestAccessInput } from "./handle";

const NOW = new Date("2026-12-09T18:00:00.000Z");
const CONFIG: EmailConfig = {
  apiKey: "re_key",
  from: "Sticks N Boulders <hello@mail.example.co.uk>",
  notifyTo: "joey@example.com",
  replyTo: "help@example.com",
  assetBase: "https://www.sticksnboulders.co.uk",
};

function record(over: Partial<LeadRecord> = {}): LeadRecord {
  return {
    id: "ea_0123456789abcdef0123456789abcdef",
    email: "coach@example.com",
    athletes: "6-15",
    source: "hero",
    createdAt: NOW.toISOString(),
    consentVersion: EARLY_ACCESS_CONSENT.version,
    replyStatus: "pending",
    replyAt: null,
    notifyStatus: "pending",
    notifyAt: null,
    emailError: null,
    attempts: 0,
    ...over,
  };
}

function setup(opts: { existing?: LeadRecord; count?: number; mailer?: Mailer | null; config?: EmailConfig | null; hourlyCap?: number; storeError?: boolean; noTable?: boolean; file?: boolean } = {}) {
  const sent: OutgoingEmail[] = [];
  const stored: unknown[] = [];
  const emailStates: unknown[] = [];
  const logs: string[] = [];
  const deferred: Array<() => Promise<void>> = [];
  const fileLines: unknown[] = [];
  let counted = 0;
  const deps: RequestAccessDeps = {
    limiter: createRateLimiter({ limit: 5, windowMs: 600_000, now: () => NOW.getTime() }),
    table: opts.noTable
      ? null
      : {
          async countSince() {
            counted += 1;
            return opts.count ?? 0;
          },
          async record(input): Promise<StoreOutcome> {
            if (opts.storeError) throw Object.assign(new Error("boom coach@example.com"), { code: 500, type: "general_server_error" });
            stored.push(input);
            return opts.existing ? { created: false, record: opts.existing } : { created: true, record: record({ email: input.email, athletes: input.athletes, source: input.source }) };
          },
          async recordEmail(_id, patch) {
            emailStates.push(patch);
          },
        },
    file: opts.file ? async (lead) => void fileLines.push(lead) : null,
    email: {
      config: opts.config === undefined ? CONFIG : opts.config,
      mailer:
        opts.mailer === undefined
          ? async (email) => {
              sent.push(email);
              return { ok: true, id: "m" };
            }
          : opts.mailer,
    },
    defer: (task) => void deferred.push(task),
    now: () => NOW,
    hourlyCap: opts.hourlyCap ?? 60,
    log: (line) => logs.push(line),
  };
  const run = (body: unknown, extra: Partial<RequestAccessInput> = {}) =>
    processRequestAccess({ raw: typeof body === "string" ? body : JSON.stringify(body), caller: "203.0.113.7", origin: null, host: "www.example.com", ...extra }, deps);
  const flush = async () => {
    while (deferred.length) await deferred.shift()!();
  };
  return { deps, run, flush, sent, stored, emailStates, logs, fileLines, counted: () => counted };
}

describe("a new request", () => {
  it("stores it with the consent record, answers ok, and sends nothing until after the response", async () => {
    const t = setup();
    const out = await t.run({ email: " Coach@Example.COM ", athletes: "6-15", source: "hero" });

    expect(out).toEqual({ status: 200, body: { ok: true } });
    expect(t.stored).toEqual([
      {
        email: "coach@example.com",
        athletes: "6-15",
        source: "hero",
        consentVersion: EARLY_ACCESS_CONSENT.version,
        consentText: EARLY_ACCESS_CONSENT.text,
      },
    ]);
    expect(t.sent).toEqual([]);
    await t.flush();
    expect(t.sent.map((m) => m.to).sort()).toEqual(["coach@example.com", "joey@example.com"]);
    expect(t.emailStates).toEqual([{ reply: "sent", notify: "sent", error: null, attempts: 1 }]);
  });

  it("is still a success, and still stored, when the email provider is down", async () => {
    const t = setup({ mailer: async () => ({ ok: false, error: "http-500" }) });
    const out = await t.run({ email: "coach@example.com" });
    expect(out.status).toBe(200);
    await t.flush();
    expect(t.emailStates).toEqual([{ reply: "failed", notify: "failed", error: "http-500", attempts: 1 }]);
    expect(t.logs.join("\n")).not.toContain("coach@example.com");
  });

  it("is a success, stored and flagged, when email is not configured at all", async () => {
    const t = setup({ config: null, mailer: null });
    expect((await t.run({ email: "coach@example.com" })).status).toBe(200);
    await t.flush();
    expect(t.emailStates).toEqual([{ reply: "failed", notify: "failed", error: "not-configured", attempts: 1 }]);
  });
});

describe("a repeat request from the same address", () => {
  it("answers exactly as for a new one and sends no second email once both went", async () => {
    const fresh = setup();
    const repeat = setup({ existing: record({ replyStatus: "sent", notifyStatus: "sent", attempts: 1 }) });
    const a = await fresh.run({ email: "coach@example.com" });
    const b = await repeat.run({ email: "coach@example.com" });
    expect(b).toEqual(a);
    await repeat.flush();
    expect(repeat.sent).toEqual([]);
    expect(repeat.emailStates).toEqual([]);
  });

  it("retries only the email that failed, while attempts remain", async () => {
    const t = setup({ existing: record({ replyStatus: "failed", notifyStatus: "sent", attempts: 1 }) });
    await t.run({ email: "coach@example.com" });
    await t.flush();
    expect(t.sent.map((m) => m.to)).toEqual(["coach@example.com"]);
    expect(t.emailStates).toEqual([{ reply: "sent", error: null, attempts: 2 }]);
  });

  it("stops retrying after three attempts, leaving the dashboard's button", async () => {
    const t = setup({ existing: record({ replyStatus: "failed", notifyStatus: "failed", attempts: 3 }) });
    await t.run({ email: "coach@example.com" });
    await t.flush();
    expect(t.sent).toEqual([]);
  });
});

describe("refusals, in order", () => {
  it("refuses a cross-origin browser post, and accepts the site's own origin, with or without a port", async () => {
    const t = setup();
    expect((await t.run({ email: "a@b.co" }, { origin: "https://evil.example", host: "www.example.com" })).status).toBe(403);
    expect((await t.run({ email: "a@b.co" }, { origin: "null", host: "www.example.com" })).status).toBe(403);
    expect((await t.run({ email: "a@b.co" }, { origin: "https://www.example.com", host: null })).status).toBe(403);
    expect((await t.run({ email: "a@b.co" }, { origin: "https://WWW.example.com", host: "www.example.com" })).status).toBe(200);
    expect((await t.run({ email: "c@d.co" }, { origin: "http://localhost:3100", host: "localhost:3100" })).status).toBe(200);
    expect(t.stored).toHaveLength(2);
  });

  it("refuses an oversized body before parsing it", async () => {
    const t = setup();
    const out = await t.run(JSON.stringify({ email: "a@b.co", pad: "x".repeat(MAX_BODY_CHARS) }));
    expect(out).toEqual({ status: 413, body: { error: "too-large" } });
    expect(t.stored).toEqual([]);
  });

  it("400s on a body that is not JSON, not an object, or has an unusable address, and never spends budget on them", async () => {
    const t = setup();
    for (const body of ["{nope", "[]", "null", { email: "nope" }, { email: "a@b.co,c@d.co" }, { email: "a@b.co\r\nBcc: x@y.co" }]) {
      expect((await t.run(body)).status).toBe(400);
    }
    for (let i = 0; i < 10; i++) await t.run({ email: "bad" });
    expect((await t.run({ email: "good@example.com" })).status).toBe(200);
    expect(t.stored).toHaveLength(1);
  });

  it("answers a filled honeypot like a success, stores nothing and sends nothing", async () => {
    const t = setup();
    const out = await t.run({ email: "a@b.co", website: "https://spam.example" });
    expect(out).toEqual({ status: 200, body: { ok: true } });
    expect(t.stored).toEqual([]);
    expect(t.counted()).toBe(0);
    await t.flush();
    expect(t.sent).toEqual([]);
  });

  it("limits one caller to five requests in ten minutes, with Retry-After, and leaves others alone", async () => {
    const t = setup();
    for (let i = 0; i < 5; i++) expect((await t.run({ email: `a${i}@b.co` })).status).toBe(200);
    const blocked = await t.run({ email: "a6@b.co" });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers?.["Retry-After"])).toBeGreaterThan(0);
    expect((await t.run({ email: "x@y.co" }, { caller: "198.51.100.9" })).status).toBe(200);
  });

  it("refuses everyone past the hourly cap, counted in the database, before storing or sending anything", async () => {
    const t = setup({ count: 60, hourlyCap: 60 });
    const out = await t.run({ email: "coach@example.com" });
    expect(out.status).toBe(429);
    expect(out.headers?.["Retry-After"]).toBe("900");
    expect(t.stored).toEqual([]);
    await t.flush();
    expect(t.sent).toEqual([]);
    expect((await setup({ count: 59, hourlyCap: 60 }).run({ email: "coach@example.com" })).status).toBe(200);
  });

  it("counts the cap over the last hour", async () => {
    const seen: string[] = [];
    const t = setup();
    t.deps.table!.countSince = async (iso) => {
      seen.push(iso);
      return 0;
    };
    await t.run({ email: "coach@example.com" });
    expect(seen).toEqual(["2026-12-09T17:00:00.000Z"]);
  });
});

describe("where it is kept", () => {
  it("503s when the store fails, logs only a class, and never echoes what was sent", async () => {
    const t = setup({ storeError: true });
    const out = await t.run({ email: "coach@example.com" });
    expect(out).toEqual({ status: 503, body: { error: "unavailable" } });
    expect(t.logs.join("\n")).toContain("code=500 type=general_server_error");
    expect(t.logs.join("\n")).not.toContain("coach@example.com");
    await t.flush();
    expect(t.sent).toEqual([]);
  });

  it("503s with no table and no file, so a deploy without a store cannot swallow sign-ups", async () => {
    expect(await setup({ noTable: true }).run({ email: "coach@example.com" })).toEqual({ status: 503, body: { error: "unavailable" } });
  });

  it("falls back to the file on a host with no Appwrite, and sends no email", async () => {
    const t = setup({ noTable: true, file: true });
    expect((await t.run({ email: "coach@example.com" })).status).toBe(200);
    expect(t.fileLines).toHaveLength(1);
    await t.flush();
    expect(t.sent).toEqual([]);
  });
});
