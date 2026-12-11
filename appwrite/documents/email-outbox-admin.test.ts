// @vitest-environment node
import { appwrite, resetAppwrite } from "@/app/api/route-test-kit";
import { outboxRowId } from "@/lib/email/outbox-id";
import { outboxRowOf, flushOnce, type ContentPort } from "@/lib/email/flusher";
import { defaultEmailPrefs } from "@/lib/email/prefs";
import { MAX_ATTEMPTS, RETENTION_MS } from "@/lib/email/outbox";

/**
 * The flusher's Appwrite store, against the in-memory Appwrite (the real
 * module and write helper, a fake node-appwrite). The properties that matter:
 * the queries only ever ask for due rows, every mutation goes through the
 * write helper, and nothing is stamped readable by anyone.
 */

vi.mock("node-appwrite", async (actual) => (await import("@/app/api/route-test-kit")).fakeNodeAppwrite(await actual<object>()));
vi.mock("@/appwrite/env", async () => (await import("@/app/api/route-test-kit")).fakeEnv);

const { adminOutboxStore, adminOutboxTables } = await import("./email-outbox-admin");
const { createServerClient } = await import("../server-client");
const { serverAppwriteConfig } = await import("../env");
const { createEmailOutboxRow, updateEmailOutboxRow, deleteEmailOutboxRow } = await import("./write");

const NOW = new Date("2026-12-12T12:00:00.000Z");
const config = serverAppwriteConfig();
const tables = () => adminOutboxTables(createServerClient(config));
const ctx = () => ({ tables: tables(), databaseId: config.databaseId, now: () => NOW });
const deps = () => ({ writer: tables().writer, databaseId: config.databaseId, newId: () => "", now: () => NOW });

const plan = async (over: { recipientId?: string; subjectId?: string; seq?: number; dueAt?: Date } = {}) => {
  const base = { kind: "weekly_summary" as const, recipientId: over.recipientId ?? "athlete_sam", subjectId: over.subjectId ?? "2026-12-07", seq: over.seq ?? 1 };
  const rowId = outboxRowId(base);
  await createEmailOutboxRow(deps(), { rowId, ...base, dueAt: over.dueAt ?? new Date(NOW.getTime() - 60_000) });
  return rowId;
};
const rows = () => appwrite.tables.email_outbox ?? [];
const row = (id: string) => rows().find((r) => r.$id === id)!;

beforeEach(() => {
  resetAppwrite();
  appwrite.tables.email_outbox = [];
});

describe("listing", () => {
  it("lists only pending rows that are due, oldest first, and never a future one", async () => {
    const later = await plan({ subjectId: "b", dueAt: new Date(NOW.getTime() - 60_000) });
    const earlier = await plan({ subjectId: "a", dueAt: new Date(NOW.getTime() - 3_600_000) });
    const future = await plan({ subjectId: "c", dueAt: new Date(NOW.getTime() + 365 * 86_400_000) });
    const sent = await plan({ subjectId: "d" });
    row(sent).status = "sent";
    const due = await adminOutboxStore(ctx()).listDue(NOW, 50);
    expect(due.map((r) => r.$id)).toEqual([earlier, later]);
    expect(due.map((r) => r.$id)).not.toContain(future);
  });

  it("honours the limit", async () => {
    for (const subjectId of ["a", "b", "c"]) await plan({ subjectId });
    expect(await adminOutboxStore(ctx()).listDue(NOW, 2)).toHaveLength(2);
  });

  it("lists stale sending rows by when they were claimed", async () => {
    const stale = await plan({ subjectId: "a" });
    const fresh = await plan({ subjectId: "b" });
    Object.assign(row(stale), { status: "sending", claimed_at: new Date(NOW.getTime() - 3_600_000).toISOString() });
    Object.assign(row(fresh), { status: "sending", claimed_at: new Date(NOW.getTime() - 60_000).toISOString() });
    const found = await adminOutboxStore(ctx()).listStaleSending(new Date(NOW.getTime() - 600_000), 50);
    expect(found.map((r) => r.$id)).toEqual([stale]);
  });
});

describe("mutating", () => {
  it("claims a pending row once and refuses a second claim", async () => {
    const id = await plan();
    const store = adminOutboxStore(ctx());
    const parsed = outboxRowOf(row(id))!;
    expect(await store.claim(parsed, NOW)).toBe(true);
    expect(row(id)).toMatchObject({ status: "sending", claimed_at: NOW.toISOString() });
    expect(await store.claim(parsed, NOW)).toBe(false);
  });

  it("writes a batch window's cutoff in the same update as the claim, and a retry clears it", async () => {
    const id = await plan();
    const store = adminOutboxStore(ctx());
    const cutoff = new Date(NOW.getTime() - 1_000);
    expect(await store.claim(outboxRowOf(row(id))!, NOW, cutoff)).toBe(true);
    expect(row(id)).toMatchObject({ status: "sending", claimed_at: NOW.toISOString(), cutoff: cutoff.toISOString() });
    // A stale-recovery release keeps it (the same window is sent again); a counted retry reads its window afresh.
    await store.release(outboxRowOf(row(id))!);
    expect(row(id)).toMatchObject({ status: "pending", cutoff: cutoff.toISOString() });
    await store.finish(outboxRowOf(row(id))!, { to: "retry", attempts: 1, dueAt: new Date(NOW.getTime() + 60_000) });
    expect(row(id).cutoff ?? null).toBeNull();
  });

  it("refuses a claim on a row that is no longer due, because a producer moved it on since it was listed", async () => {
    const id = await plan();
    const store = adminOutboxStore(ctx());
    const listed = outboxRowOf(row(id))!;
    row(id).due_at = new Date(NOW.getTime() + 10 * 60_000).toISOString();
    expect(await store.claim(listed, NOW)).toBe(false);
    expect(row(id)).toMatchObject({ status: "pending" });
    expect(row(id).claimed_at ?? null).toBeNull();
  });

  it("claims a row due exactly now, and refuses one with no readable due_at", async () => {
    const exact = await plan({ subjectId: "exact", dueAt: NOW });
    const broken = await plan({ subjectId: "broken" });
    row(broken).due_at = "not a date";
    const store = adminOutboxStore(ctx());
    expect(await store.claim(outboxRowOf(row(exact))!, NOW)).toBe(true);
    const listed = outboxRowOf({ ...row(broken), due_at: NOW.toISOString() })!;
    expect(await store.claim(listed, NOW)).toBe(false);
  });

  it("keeps the cutoff on a same-key retry (the payload must not change) and clears it on a counted one", async () => {
    const id = await plan();
    const store = adminOutboxStore(ctx());
    const cutoff = new Date(NOW.getTime() - 1_000);
    await store.claim(outboxRowOf(row(id))!, NOW, cutoff);
    const dueAt = new Date(NOW.getTime() + 5 * 60_000);
    await store.finish(outboxRowOf(row(id))!, { to: "retry", attempts: 0, dueAt, keepCutoff: true });
    expect(row(id)).toMatchObject({ status: "pending", attempts: 0, due_at: dueAt.toISOString(), cutoff: cutoff.toISOString() });
    expect(row(id).claimed_at ?? null).toBeNull();
    await store.finish(outboxRowOf(row(id))!, { to: "retry", attempts: 1, dueAt });
    expect(row(id).cutoff ?? null).toBeNull();
  });

  it("records a send the provider probably accepted as skipped, with its own reason", async () => {
    const id = await plan();
    const store = adminOutboxStore(ctx());
    await store.claim(outboxRowOf(row(id))!, NOW);
    await store.finish(outboxRowOf(row(id))!, { to: "skipped", reason: "sent-unconfirmed" });
    expect(row(id)).toMatchObject({ status: "skipped", skip_reason: "sent-unconfirmed" });
  });

  it("records sent, skipped, failed and retry, and release", async () => {
    const store = adminOutboxStore(ctx());
    const a = await plan({ subjectId: "a" });
    await store.finish(outboxRowOf(row(a))!, { to: "sent", at: NOW, providerId: "x".repeat(100) });
    expect(row(a)).toMatchObject({ status: "sent", sent_at: NOW.toISOString() });
    expect(String(row(a).provider_id)).toHaveLength(64);

    const b = await plan({ subjectId: "b" });
    await store.finish(outboxRowOf(row(b))!, { to: "skipped", reason: "opted-out" });
    expect(row(b)).toMatchObject({ status: "skipped", skip_reason: "opted-out" });

    const c = await plan({ subjectId: "c" });
    await store.finish(outboxRowOf(row(c))!, { to: "failed", attempts: MAX_ATTEMPTS });
    expect(row(c)).toMatchObject({ status: "failed", attempts: MAX_ATTEMPTS });

    const d = await plan({ subjectId: "d" });
    const due = new Date(NOW.getTime() + 60_000);
    await store.finish(outboxRowOf(row(d))!, { to: "retry", attempts: 1, dueAt: due });
    expect(row(d)).toMatchObject({ status: "pending", attempts: 1, due_at: due.toISOString(), claimed_at: null });

    const e = await plan({ subjectId: "e" });
    row(e).status = "sending";
    await store.release(outboxRowOf(row(e))!);
    expect(row(e)).toMatchObject({ status: "pending", claimed_at: null });
  });

  it("goes through the write helper only, and re-stamps nobody as a reader", async () => {
    const id = await plan();
    await adminOutboxStore(ctx()).claim(outboxRowOf(row(id))!, NOW);
    for (const write of appwrite.writes) expect(write.permissions ?? []).toEqual([]);
    expect(row(id).$permissions).toEqual([]);
  });

  it("refuses a patch the state machine does not allow", async () => {
    const id = await plan();
    await expect(updateEmailOutboxRow(deps(), id, { status: "done" as never })).rejects.toThrow("unknown status");
    await expect(updateEmailOutboxRow(deps(), id, { attempts: MAX_ATTEMPTS + 1 })).rejects.toThrow("attempts");
    await expect(updateEmailOutboxRow(deps(), id, { attempts: -1 })).rejects.toThrow("attempts");
    await expect(updateEmailOutboxRow(deps(), id, { skipReason: "because" as never })).rejects.toThrow("skip reason");
    await expect(updateEmailOutboxRow(deps(), "somebody", { status: "sent" })).rejects.toThrow("rowId");
    await expect(deleteEmailOutboxRow(deps(), "somebody")).rejects.toThrow("rowId");
  });
});

describe("counting and pruning", () => {
  it("counts a recipient's sends in the last day, and only theirs", async () => {
    const mine = await plan({ subjectId: "a" });
    const old = await plan({ subjectId: "b" });
    const other = await plan({ recipientId: "athlete_alex" });
    Object.assign(row(mine), { status: "sent", sent_at: new Date(NOW.getTime() - 3_600_000).toISOString() });
    Object.assign(row(old), { status: "sent", sent_at: new Date(NOW.getTime() - 3 * 86_400_000).toISOString() });
    Object.assign(row(other), { status: "sent", sent_at: new Date(NOW.getTime() - 3_600_000).toISOString() });
    expect(await adminOutboxStore(ctx()).countSentSince("athlete_sam", new Date(NOW.getTime() - 86_400_000))).toBe(1);
  });

  it("lists over rows older than the retention and deletes them", async () => {
    const store = adminOutboxStore(ctx());
    const stale = await plan({ subjectId: "a", dueAt: new Date(NOW.getTime() - RETENTION_MS - 60_000) });
    const recent = await plan({ subjectId: "b" });
    const pendingOld = await plan({ subjectId: "c", dueAt: new Date(NOW.getTime() - RETENTION_MS - 60_000) });
    row(stale).status = "sent";
    row(recent).status = "sent";
    const expired = await store.listExpired(new Date(NOW.getTime() - RETENTION_MS), 50);
    expect(expired.map((r) => r.$id)).toEqual([stale]);
    await store.remove(outboxRowOf(expired[0])!);
    expect(rows().map((r) => r.$id).sort()).toEqual([recent, pendingOld].sort());
  });
});

describe("a whole run against the Appwrite store", () => {
  const content: ContentPort = {
    facts: async () => ({ prefKind: "weekly_summary", b2: "always", consentAthleteId: null }),
    build: async () => ({ to: "sam@example.com", subject: "s", html: "h", text: "t", unsubscribe: null }),
  };
  const run = (live: boolean, sent: string[]) =>
    flushOnce({
      store: adminOutboxStore(ctx()),
      prefs: async () => defaultEmailPrefs(),
      consent: { gate: "off", held: async () => true },
      content,
      mailer: async (email) => {
        sent.push(email.idempotencyKey);
        return { ok: true, id: "prov" };
      },
      live,
      allowlist: { mode: "everyone" },
      unsubscribe: null,
      now: () => NOW,
      log: () => {},
    });

  it("a dry run writes nothing, a live run sends and records", async () => {
    const id = await plan();
    const sent: string[] = [];
    await run(false, sent);
    expect(sent).toEqual([]);
    expect(appwrite.writes.filter((w) => w.op !== "create")).toEqual([]);
    await run(true, sent);
    expect(sent).toEqual([`${id}-0`]);
    expect(row(id)).toMatchObject({ status: "sent", provider_id: "prov" });
  });

  it("does not touch a row due a year ahead, as the audit's fixture is", async () => {
    const id = await plan({ dueAt: new Date(NOW.getTime() + 365 * 86_400_000) });
    const sent: string[] = [];
    await run(true, sent);
    expect(sent).toEqual([]);
    expect(row(id).status).toBe("pending");
    expect(appwrite.writes.filter((w) => w.op !== "create")).toEqual([]);
  });
});
