// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { LeadRecord } from "../appwrite/documents/early-access-admin";
import type { EmailConfigResult } from "../lib/marketing/email/config";
import type { Mailer, OutgoingEmail } from "../lib/marketing/email/send";
import { createLeadsCore } from "./leads";

const ID = `ea_${"b".repeat(32)}`;

const lead = (over: Partial<LeadRecord> = {}): LeadRecord => ({
  id: ID,
  email: "maya@example.test",
  athletes: "6-15",
  source: "hero",
  createdAt: "2026-12-09T10:00:00.000Z",
  consentVersion: "2026-12-09",
  replyStatus: "failed",
  replyAt: null,
  notifyStatus: "failed",
  notifyAt: null,
  emailError: "not-configured",
  attempts: 1,
  ...over,
});

const CONFIG: EmailConfigResult = {
  ok: true,
  config: {
    apiKey: "test-key-not-real",
    from: "Sticks N Boulders <hello@example.test>",
    notifyTo: "owner@example.test",
    replyTo: "hello@example.test",
    assetBase: "https://example.test",
  },
};

function build(row: LeadRecord | null, over: { config?: EmailConfigResult; mail?: Mailer } = {}) {
  let current = row ? { ...row } : null;
  const sent: OutgoingEmail[] = [];
  const mailer: Mailer = over.mail ?? (async (email) => (sent.push(email), { ok: true, id: "m1" }));
  const store = {
    list: vi.fn(async () => ({ leads: current ? [current] : [], total: current ? 1 : 0 })),
    get: vi.fn(async () => (current ? { ...current } : null)),
    remove: vi.fn(async () => {
      if (!current) return "not-found" as const;
      current = null;
      return "deleted" as const;
    }),
    record: vi.fn(async (_id: string, patch: { reply?: LeadRecord["replyStatus"]; notify?: LeadRecord["notifyStatus"]; error?: string | null; attempts?: number }) => {
      if (!current) return;
      if (patch.reply) current.replyStatus = patch.reply;
      if (patch.notify) current.notifyStatus = patch.notify;
      if (patch.error !== undefined) current.emailError = patch.error;
      if (patch.attempts !== undefined) current.attempts = patch.attempts;
    }),
  };
  const mailerFor = vi.fn(() => mailer);
  const log = vi.fn();
  const core = createLeadsCore({ store, emailConfig: () => over.config ?? CONFIG, mailerFor, log });
  return { core, store, sent, mailerFor, log };
}

describe("resending the emails for a request", () => {
  it("sends both when both failed, records them as sent, and returns the stored row", async () => {
    const { core, sent, store } = build(lead());
    const out = await core.resendLeadEmails(ID);
    expect(out.status).toBe("done");
    if (out.status !== "done") return;
    expect(out.lead.replyStatus).toBe("sent");
    expect(out.lead.notifyStatus).toBe("sent");
    expect(out.lead.emailError).toBeNull();
    expect(out.lead.attempts).toBe(2);
    expect(sent.map((m) => m.to).sort()).toEqual(["maya@example.test", "owner@example.test"]);
    expect(store.record).toHaveBeenCalledOnce();
  });

  it("sends only the one that is missing", async () => {
    const { core, sent } = build(lead({ replyStatus: "sent", notifyStatus: "failed" }));
    await core.resendLeadEmails(ID);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("owner@example.test");
  });

  it("sends nothing when both are already sent", async () => {
    const { core, sent, store } = build(lead({ replyStatus: "sent", notifyStatus: "sent", emailError: null }));
    const out = await core.resendLeadEmails(ID);
    expect(out.status).toBe("done");
    expect(sent).toHaveLength(0);
    expect(store.record).not.toHaveBeenCalled();
  });

  it("uses a new idempotency key per attempt, so a resend is not mistaken for the first try", async () => {
    const first = build(lead({ attempts: 0 }));
    await first.core.resendLeadEmails(ID);
    const second = build(lead({ attempts: 1 }));
    await second.core.resendLeadEmails(ID);
    const keys = (b: typeof first) => b.sent.map((m) => m.idempotencyKey).sort();
    expect(keys(first).some((k) => keys(second).includes(k))).toBe(false);
  });

  it("keeps the failure on the row, as a class and never a provider message, when Resend refuses", async () => {
    const mail: Mailer = async () => ({ ok: false, error: "rejected" });
    const { core, log } = build(lead({ emailError: null, attempts: 0 }), { mail });
    const out = await core.resendLeadEmails(ID);
    expect(out.status).toBe("done");
    if (out.status !== "done") return;
    expect(out.lead.replyStatus).toBe("failed");
    expect(out.lead.emailError).toBe("rejected");
    expect(out.lead.attempts).toBe(1);
    expect(log.mock.calls.flat().join("\n")).not.toContain("maya@example.test");
  });

  it("says which settings are missing and sends nothing when the process has no email setup", async () => {
    const { core, sent, store, mailerFor } = build(lead(), { config: { ok: false, missing: ["RESEND_API_KEY", "EARLY_ACCESS_FROM"] } });
    expect(await core.resendLeadEmails(ID)).toEqual({ status: "not-configured", missing: ["RESEND_API_KEY", "EARLY_ACCESS_FROM"] });
    expect(sent).toHaveLength(0);
    expect(store.record).not.toHaveBeenCalled();
    expect(mailerFor).not.toHaveBeenCalled();
  });

  it("reports a request that is gone", async () => {
    const { core, sent } = build(null);
    expect(await core.resendLeadEmails(ID)).toEqual({ status: "not-found" });
    expect(sent).toHaveLength(0);
  });

  it("reports the setup by name only", () => {
    expect(build(lead()).core.emailSetup()).toEqual({ configured: true });
    const missing = build(lead(), { config: { ok: false, missing: ["RESEND_API_KEY"] } }).core.emailSetup();
    expect(missing).toEqual({ configured: false, missing: ["RESEND_API_KEY"] });
    expect(JSON.stringify(missing)).not.toContain("test-key");
  });
});

describe("listing and deleting", () => {
  it("lists what the store holds", async () => {
    const { core } = build(lead());
    expect((await core.listLeads()).total).toBe(1);
  });

  it("deletes once, then says it is gone", async () => {
    const { core } = build(lead());
    expect(await core.deleteLead(ID)).toBe("deleted");
    expect(await core.deleteLead(ID)).toBe("not-found");
  });
});
