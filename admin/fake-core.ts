import type { AccessCodeView, PersonView } from "../appwrite/documents/access-code-admin";
import type { LeadRecord } from "../appwrite/documents/early-access-admin";
import type { Mailer, OutgoingEmail } from "../lib/marketing/email/send";
import type { AdminCore } from "./handler";
import { createLeadsCore } from "./leads";

/**
 * An in-memory stand-in for the access-code core, for the browser check
 * (ui-check.mts) and nothing else. It never imports Appwrite, so it cannot
 * reach the live project however it is run.
 *
 * Its rows deliberately carry extra properties an Appwrite user has (email,
 * phone) that the real PersonView must not. The handler is supposed to drop
 * them, and the browser check asserts none of them reaches the page.
 */
export const TRAP_EMAIL = "trap.person@example.invalid";
export const TRAP_PHONE = "+447700900123";
/**
 * The addresses of the seeded requests. They are meant to be on the Requests
 * list (it is the one place an address belongs), and the browser check asserts
 * they are nowhere else.
 */
export const LEAD_EMAILS = {
  sent: "asha.coach@example.invalid",
  failed: "ben.strength@example.invalid",
  stale: "cara.lifts@example.invalid",
  fresh: "dev.barbell@example.invalid",
} as const;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export function createFakeCore(now: () => number = Date.now) {
  const iso = (offsetMs: number) => new Date(now() + offsetMs).toISOString();

  const coaches = [
    { coachId: "coach-ruairi", name: "Ruairi" },
    { coachId: "coach-sam", name: "Sam" },
  ];

  const person = (over: Partial<PersonView>): PersonView => ({
    userId: "u-x",
    displayName: "Someone",
    registeredAt: iso(-3 * DAY),
    lastAccessedAt: iso(-2 * HOUR),
    accountStatus: "active",
    role: "athlete",
    coachName: null,
    viaCode: null,
    // Not part of the contract; here to prove the handler strips it.
    ...({ email: TRAP_EMAIL, phone: TRAP_PHONE } as object),
    ...over,
  });

  const people: PersonView[] = [
    person({ userId: "u-1", displayName: "Maya T", viaCode: "EA-7K2M9XQD", coachName: "Ruairi", registeredAt: iso(-1 * DAY), lastAccessedAt: iso(-20 * 60_000) }),
    person({ userId: "u-2", displayName: "Dev", role: "coach", registeredAt: iso(-9 * DAY), lastAccessedAt: null, viaCode: "EA-3NVB6H2R" }),
    person({ userId: "u-3", displayName: "<img src=x onerror=alert(1)>", role: "none", accountStatus: "blocked", registeredAt: iso(-20 * DAY) }),
  ];

  const codes: AccessCodeView[] = [
    { code: "EA-7K2M9XQD", label: "Maya", status: "claimed", coachId: "coach-ruairi", coachName: "Ruairi", createdAt: iso(-4 * DAY), expiresAt: iso(10 * DAY), claimedAt: iso(-1 * DAY), claimant: people[0] },
    { code: "EA-3NVB6H2R", label: "Dev", status: "claimed", coachId: null, coachName: null, createdAt: iso(-10 * DAY), expiresAt: iso(4 * DAY), claimedAt: iso(-9 * DAY), claimant: people[1] },
    { code: "EA-9PQRW4TS", label: "Jo", status: "active", coachId: "coach-sam", coachName: "Sam", createdAt: iso(-1 * DAY), expiresAt: iso(13 * DAY), claimedAt: null, claimant: null },
    { code: "EA-2XXHJ8CK", label: null, status: "expired", coachId: null, coachName: null, createdAt: iso(-30 * DAY), expiresAt: iso(-16 * DAY), claimedAt: null, claimant: null },
    { code: "EA-6TT5MFAB", label: "Pat", status: "revoked", coachId: "coach-ruairi", coachName: "Ruairi", createdAt: iso(-6 * DAY), expiresAt: iso(8 * DAY), claimedAt: null, claimant: null },
  ];

  let counter = 0;
  const calls = { issue: [] as unknown[], revoke: [] as string[], mail: [] as OutgoingEmail[], leadDelete: [] as string[] };

  const leadId = (n: number) => `ea_${n.toString(16).padStart(32, "0")}`;
  const lead = (n: number, over: Partial<LeadRecord>): LeadRecord => ({
    id: leadId(n),
    email: LEAD_EMAILS.sent,
    athletes: "6-15",
    source: "hero",
    createdAt: iso(-2 * HOUR),
    consentVersion: "2026-12-09",
    replyStatus: "sent",
    replyAt: iso(-2 * HOUR),
    notifyStatus: "sent",
    notifyAt: iso(-2 * HOUR),
    emailError: null,
    attempts: 1,
    ...over,
  });
  const leadRows: LeadRecord[] = [
    lead(1, { email: LEAD_EMAILS.fresh, createdAt: iso(-20_000), replyStatus: "pending", notifyStatus: "pending", replyAt: null, notifyAt: null, attempts: 0, source: "pricing" }),
    lead(2, { email: LEAD_EMAILS.failed, createdAt: iso(-3 * HOUR), replyStatus: "failed", notifyStatus: "sent", replyAt: null, emailError: "rejected", source: "footer", athletes: null }),
    lead(3, { email: LEAD_EMAILS.stale, createdAt: iso(-1 * DAY), replyStatus: "pending", notifyStatus: "pending", replyAt: null, notifyAt: null, attempts: 0, source: "about", athletes: "1-5" }),
    lead(4, {}),
  ];

  // Resend goes through the real leads core, delivery and templates; only the
  // wire is fake, and it records instead of sending. Set `mailFails` to make it refuse.
  const mailState = { fails: false };
  const mailer: Mailer = async (email) => {
    calls.mail.push(email);
    return mailState.fails ? { ok: false, error: "rejected" } : { ok: true, id: `fake-${calls.mail.length}` };
  };
  const leads = createLeadsCore({
    store: {
      list: async () => ({ leads: leadRows.map((l) => ({ ...l })), total: leadRows.length }),
      get: async (id) => {
        const row = leadRows.find((l) => l.id === id);
        return row ? { ...row } : null;
      },
      remove: async (id) => {
        calls.leadDelete.push(id);
        const at = leadRows.findIndex((l) => l.id === id);
        if (at === -1) return "not-found";
        leadRows.splice(at, 1);
        return "deleted";
      },
      record: async (id, patch) => {
        const row = leadRows.find((l) => l.id === id);
        if (!row) return;
        if (patch.reply) { row.replyStatus = patch.reply; row.replyAt = patch.reply === "sent" ? iso(0) : row.replyAt; }
        if (patch.notify) { row.notifyStatus = patch.notify; row.notifyAt = patch.notify === "sent" ? iso(0) : row.notifyAt; }
        if (patch.error !== undefined) row.emailError = patch.error;
        if (patch.attempts !== undefined) row.attempts = patch.attempts;
      },
    },
    emailConfig: () => ({
      ok: true,
      config: {
        apiKey: "fake-key-not-real",
        from: "Sticks N Boulders <hello@example.invalid>",
        notifyTo: "owner@example.invalid",
        replyTo: "hello@example.invalid",
        assetBase: "https://example.invalid",
      },
    }),
    mailerFor: () => mailer,
    log: () => {},
  });

  const core: AdminCore = {
    listCoaches: async () => coaches,
    listAccessCodes: async () => codes.map((c) => ({ ...c })),
    listPeople: async () => people,
    issueAccessCode: async (input) => {
      calls.issue.push(input);
      const code = `EA-NEW${String(++counter).padStart(5, "0")}`.slice(0, 11);
      const expiresAt = iso(input.expiresInDays * DAY);
      const coach = coaches.find((c) => c.coachId === input.coachId) ?? null;
      codes.unshift({
        code,
        label: input.label ?? null,
        status: "active",
        coachId: coach?.coachId ?? null,
        coachName: coach?.name ?? null,
        createdAt: iso(0),
        expiresAt,
        claimedAt: null,
        claimant: null,
      });
      return { code, expiresAt };
    },
    revokeAccessCode: async (code) => {
      calls.revoke.push(code);
      const row = codes.find((c) => c.code === code);
      if (!row) return "not-found";
      if (row.status === "claimed") return "already-claimed";
      row.status = "revoked";
      return "revoked";
    },
    leads,
  };

  return { core, calls, codes, leadRows, mailState, leadId };
}
