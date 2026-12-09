import { deliverLeadEmails, MAX_AUTO_ATTEMPTS, pendingEmails, type DeliverableLead, type DeliverDeps } from "./deliver";
import type { EmailConfig } from "./config";
import type { Mailer, OutgoingEmail } from "./send";

const CONFIG: EmailConfig = {
  apiKey: "re_secret_key_value",
  from: "Sticks N Boulders <hello@mail.example.co.uk>",
  notifyTo: "joey@example.com",
  replyTo: "help@example.com",
  assetBase: "https://www.sticksnboulders.co.uk",
};

const LEAD: DeliverableLead = {
  id: "ea_0123456789abcdef0123456789abcdef",
  email: "coach@example.com",
  athletes: "6-15",
  source: "hero",
  createdAt: "2026-12-09T18:42:00.000Z",
  consentVersion: "2026-12-09",
  replyStatus: "pending",
  notifyStatus: "pending",
  attempts: 0,
};

function harness(mailer: Mailer | null = async () => ({ ok: true, id: "m" }), config: EmailConfig | null = CONFIG) {
  const sent: OutgoingEmail[] = [];
  const recorded: Array<Parameters<DeliverDeps["record"]>[0]> = [];
  const logs: string[] = [];
  const deps: DeliverDeps = {
    config,
    mailer: mailer && (async (email) => {
      sent.push(email);
      return mailer(email);
    }),
    record: async (patch) => {
      recorded.push(patch);
    },
    log: (line) => logs.push(line),
  };
  return { deps, sent, recorded, logs };
}

describe("deliverLeadEmails", () => {
  it("sends both emails, to the right people, and records both as sent", async () => {
    const h = harness();
    const result = await deliverLeadEmails(LEAD, { reply: true, notify: true }, h.deps);

    expect(result).toEqual({ reply: "sent", notify: "sent", error: null });
    expect(h.sent.map((m) => m.to).sort()).toEqual(["coach@example.com", "joey@example.com"]);
    const reply = h.sent.find((m) => m.to === "coach@example.com")!;
    const notify = h.sent.find((m) => m.to === "joey@example.com")!;
    expect(reply.replyTo).toBe("help@example.com");
    expect(reply.headers?.["List-Unsubscribe"]).toBe("<mailto:help@example.com?subject=Remove%20me%20from%20the%20list>");
    expect(reply.html).toContain("https://www.sticksnboulders.co.uk/email/hero.gif");
    expect(notify.replyTo).toBe("coach@example.com");
    expect(notify.html).toContain("coach@example.com");
    expect(h.recorded).toEqual([{ reply: "sent", notify: "sent", error: null, attempts: 1 }]);
  });

  it("stores the failure and keeps going when one email fails: the other is still sent", async () => {
    const h = harness(async (email) => (email.to === "coach@example.com" ? { ok: false, error: "http-422" } : { ok: true, id: "n" }));
    const result = await deliverLeadEmails(LEAD, { reply: true, notify: true }, h.deps);
    expect(result).toEqual({ reply: "failed", notify: "sent", error: "http-422" });
    expect(h.recorded[0]).toMatchObject({ reply: "failed", notify: "sent", error: "http-422", attempts: 1 });
  });

  it("only sends what was asked for, and leaves the other status alone", async () => {
    const h = harness();
    const result = await deliverLeadEmails({ ...LEAD, replyStatus: "sent", attempts: 1 }, { reply: false, notify: true }, h.deps);
    expect(h.sent.map((m) => m.to)).toEqual(["joey@example.com"]);
    expect(result.reply).toBe("sent");
    expect(h.recorded[0]).toEqual({ notify: "sent", error: null, attempts: 2 });
  });

  it("sends nothing and records nothing when nothing is asked for", async () => {
    const h = harness();
    await deliverLeadEmails(LEAD, { reply: false, notify: false }, h.deps);
    expect(h.sent).toEqual([]);
    expect(h.recorded).toEqual([]);
  });

  it("flags both as failed 'not-configured' when the environment is not set up, without calling anything", async () => {
    const h = harness(null, null);
    const result = await deliverLeadEmails(LEAD, { reply: true, notify: true }, h.deps);
    expect(result).toEqual({ reply: "failed", notify: "failed", error: "not-configured" });
    expect(h.recorded).toEqual([{ reply: "failed", notify: "failed", error: "not-configured", attempts: 1 }]);
  });

  it("uses a different idempotency key for each attempt and each email, so a retry is never mistaken for a repeat", async () => {
    const h1 = harness();
    await deliverLeadEmails(LEAD, { reply: true, notify: true }, h1.deps);
    const h2 = harness();
    await deliverLeadEmails({ ...LEAD, attempts: 1 }, { reply: true, notify: true }, h2.deps);
    const keys = [...h1.sent, ...h2.sent].map((m) => m.idempotencyKey);
    expect(new Set(keys).size).toBe(4);
    expect(keys[0]).toContain(LEAD.id);
  });

  it("never logs an address, a key or a provider message", async () => {
    const h = harness(async () => ({ ok: false, error: "http-500" }));
    await deliverLeadEmails(LEAD, { reply: true, notify: true }, h.deps);
    const h2 = harness(null, null);
    await deliverLeadEmails(LEAD, { reply: true, notify: true }, h2.deps);
    const log = [...h.logs, ...h2.logs].join("\n");
    expect(log).toMatch(/auto-reply not sent \(http-500\)/);
    expect(log).not.toMatch(/example\.com|coach|joey|re_secret|ea_0123/);
  });

  it("survives a failure to record: the result still comes back and the failure is logged without detail", async () => {
    const h = harness();
    h.deps.record = async () => {
      throw Object.assign(new Error("row coach@example.com not found"), { code: 404 });
    };
    const result = await deliverLeadEmails(LEAD, { reply: true, notify: true }, h.deps);
    expect(result.reply).toBe("sent");
    expect(h.logs.join("\n")).toContain("could not record email state");
    expect(h.logs.join("\n")).not.toContain("coach@example.com");
  });

  it("survives a mailer that throws", async () => {
    const h = harness(async () => {
      throw new Error("boom coach@example.com");
    });
    const result = await deliverLeadEmails(LEAD, { reply: true, notify: true }, h.deps);
    expect(result).toEqual({ reply: "failed", notify: "failed", error: "network" });
  });
});

describe("pendingEmails", () => {
  it("is whatever has not been sent", () => {
    expect(pendingEmails({ replyStatus: "pending", notifyStatus: "pending" })).toEqual({ reply: true, notify: true });
    expect(pendingEmails({ replyStatus: "sent", notifyStatus: "failed" })).toEqual({ reply: false, notify: true });
    expect(pendingEmails({ replyStatus: "sent", notifyStatus: "sent" })).toEqual({ reply: false, notify: false });
  });

  it("allows a few automatic attempts and then leaves it to the dashboard", () => {
    expect(MAX_AUTO_ATTEMPTS).toBe(3);
  });
});
