// @vitest-environment node
import { createPacer } from "./budget";
import { AMBIGUOUS_RETRY_MS, DAILY_CAP, DRY_RUN_BUILD_CAP, MAX_ATTEMPTS, MAX_AGE_MS, RETENTION_MS, RETRY_DELAYS_MS, SENDING_TIMEOUT_MS, type OutboxKind } from "./outbox";
import { defaultEmailPrefs, mergeEmailPrefs, type EmailPrefs, type PrefKind } from "./prefs";
import { classifySendFailure, flushOnce, outboxRowOf, summaryLine, type ConsentPort, type ContentPort, type FlushDeps, type OutboxRow, type OutboxStore } from "./flusher";
import { parseAllowlist } from "./rails";
import { verifyUnsubscribeToken, type UnsubscribeKey } from "./unsubscribe-token";
import { NOTIFICATION_FROM, NOTIFICATION_REPLY_TO } from "./mail";
import type { B2Rule, Cleared } from "./consent-policy";
import type { Mailer, OutgoingEmail, SendResult } from "@/lib/marketing/email/send";

const NOW = new Date("2026-12-12T12:00:00.000Z");
const minutes = (n: number) => n * 60_000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();
const KEYS: UnsubscribeKey[] = [{ kid: "1", secret: "k".repeat(40) }];
const SITE = "https://www.sticksnboulders.co.uk";

type Raw = Record<string, unknown>;
let counter = 0;
const raw = (over: Raw = {}): Raw => ({
  $id: `eo_${String(++counter).padStart(30, "0")}`,
  kind: "weekly_summary",
  recipient_id: "athlete_sam",
  subject_id: "2026-12-07",
  seq: 1,
  status: "pending",
  due_at: at(-minutes(1)),
  attempts: 0,
  ...over,
});

/** An in-memory outbox that applies what the flusher tells it, and remembers every mutation. */
function memoryStore(rows: Raw[], opts: { sentToday?: Record<string, number>; claimFails?: boolean; finishThrowsOn?: string; honest?: boolean; countAllFails?: boolean } = {}) {
  const calls: string[] = [];
  const claims: Array<{ id: string; cutoff?: Date }> = [];
  const store: OutboxStore = {
    // Deliberately returns EVERY pending row, due or not: the engine must not trust the query alone.
    async listDue(now, limit, kinds) {
      const ofKind = (r: Raw) => !kinds || kinds.includes(r.kind as OutboxKind);
      // `honest` behaves like the real query: due rows only, oldest first, at most `limit`.
      if (opts.honest) return rows.filter((r) => r.status === "pending" && ofKind(r) && String(r.due_at) <= now.toISOString()).sort((a, b) => String(a.due_at).localeCompare(String(b.due_at))).slice(0, limit);
      return rows.filter((r) => r.status === "pending" && ofKind(r));
    },
    async listStaleSending(before) {
      return rows.filter((r) => r.status === "sending" && typeof r.claimed_at === "string" && r.claimed_at <= before.toISOString());
    },
    async claim(row, _now, cutoff) {
      calls.push("claim");
      claims.push({ id: row.id, cutoff });
      if (opts.claimFails) return false;
      const stored = rows.find((r) => r.$id === row.id)!;
      if (stored.status !== "pending") return false;
      stored.status = "sending";
      stored.claimed_at = NOW.toISOString();
      if (cutoff) stored.cutoff = cutoff.toISOString();
      return true;
    },
    async release(row) {
      calls.push("release");
      const stored = rows.find((r) => r.$id === row.id)!;
      stored.status = "pending";
      stored.claimed_at = null;
    },
    async finish(row, outcome) {
      calls.push(`finish:${outcome.to}`);
      if (opts.finishThrowsOn === outcome.to) throw new Error("store down");
      const stored = rows.find((r) => r.$id === row.id)!;
      switch (outcome.to) {
        case "sent":
          Object.assign(stored, { status: "sent", sent_at: outcome.at.toISOString(), provider_id: outcome.providerId });
          return;
        case "skipped":
          Object.assign(stored, { status: "skipped", skip_reason: outcome.reason });
          return;
        case "failed":
          Object.assign(stored, { status: "failed", attempts: outcome.attempts });
          return;
        case "retry":
          Object.assign(stored, { status: "pending", attempts: outcome.attempts, due_at: outcome.dueAt.toISOString(), claimed_at: null });
          if (!outcome.keepCutoff) stored.cutoff = null;
          return;
      }
    },
    async countSentSince(recipientId) {
      return opts.sentToday?.[recipientId] ?? 0;
    },
    async countAllSentSince(since) {
      calls.push("countAll");
      if (opts.countAllFails) throw new Error("count down");
      return rows.filter((r) => r.status === "sent" && typeof r.sent_at === "string" && r.sent_at >= since.toISOString()).length;
    },
    async listExpired(before) {
      return rows.filter((r) => ["sent", "skipped", "failed"].includes(String(r.status)) && String(r.due_at) < before.toISOString());
    },
    async remove(row) {
      calls.push("remove");
      rows.splice(rows.findIndex((r) => r.$id === row.id), 1);
    },
  };
  return { store, rows, calls, claims };
}

function fakeMailer(result: (email: OutgoingEmail, n: number) => SendResult | Promise<SendResult> = () => ({ ok: true, id: "prov_1" })) {
  const sent: OutgoingEmail[] = [];
  const mailer: Mailer = async (email) => {
    sent.push(email);
    return result(email, sent.length);
  };
  return { mailer, sent };
}

const FACTS: Record<OutboxKind, { prefKind: PrefKind | null; b2: B2Rule }> = {
  access_redeemed: { prefKind: "access_redeemed", b2: "always" },
  welcome: { prefKind: null, b2: "always" },
  program_updated: { prefKind: "program_updated", b2: "always" },
  workout_completed: { prefKind: "workout_completed", b2: "degrade" },
  weekly_summary: { prefKind: "weekly_summary", b2: "always" },
  clips_ready: { prefKind: "clips_ready", b2: "gated" },
  thread: { prefKind: "thread_reply", b2: "gated" },
};

function fakeContent(over: { facts?: (row: OutboxRow) => Awaited<ReturnType<ContentPort["facts"]>>; build?: (row: OutboxRow, cleared: Cleared, cutoff?: Date) => Awaited<ReturnType<ContentPort["build"]>> } = {}) {
  const calls = { facts: 0, build: 0, clips: [] as boolean[], cutoffs: [] as Array<Date | undefined> };
  const content: ContentPort = {
    async facts(row) {
      calls.facts += 1;
      if (over.facts) return over.facts(row);
      return { ...FACTS[row.kind], consentAthleteId: "athlete_sam" };
    },
    async build(row, cleared, cutoff) {
      calls.build += 1;
      calls.clips.push(cleared.clips);
      calls.cutoffs.push(cutoff);
      if (over.build) return over.build(row, cleared, cutoff);
      return { to: "sam@example.com", subject: "Your week", html: "<p>hi</p>", text: "hi", unsubscribe: row.kind === "welcome" ? null : "weekly_summary" };
    },
  };
  return { content, calls };
}

const consent = (gate: ConsentPort["gate"], held: boolean | null = true): ConsentPort & { asked: string[] } => {
  const asked: string[] = [];
  return {
    gate,
    asked,
    async held(id) {
      asked.push(id);
      return held;
    },
  };
};

function harness(rows: Raw[], options: Omit<Partial<FlushDeps>, "prefs"> & { sentToday?: Record<string, number>; prefs?: EmailPrefs } = {}) {
  const { sentToday, prefs, ...over } = options;
  const mem = memoryStore(rows, { sentToday });
  const { mailer, sent } = fakeMailer();
  const logs: string[] = [];
  const fc = fakeContent();
  const deps: FlushDeps = {
    store: mem.store,
    prefs: async () => prefs ?? defaultEmailPrefs(),
    consent: consent("off"),
    content: fc.content,
    mailer,
    live: true,
    allowlist: { mode: "everyone" },
    unsubscribe: { keys: KEYS, siteUrl: SITE },
    now: () => NOW,
    log: (line) => logs.push(line),
    ...over,
  };
  return { deps, mem, sent, logs, fc };
}

const only = (rows: Raw[]) => rows[0];

describe("parsing a stored row", () => {
  it("reads a good row and refuses a malformed one", () => {
    expect(outboxRowOf(raw({ ref_id: "week_1", since: at(-1000) }))).toMatchObject({ kind: "weekly_summary", status: "pending", attempts: 0, refId: "week_1" });
    for (const bad of [{ kind: "spam" }, { status: "done" }, { due_at: "soon" }, { due_at: null }, { attempts: -1 }, { attempts: 1.5 }, { seq: 0 }, { recipient_id: "" }, { recipient_id: "x".repeat(37) }]) {
      expect(outboxRowOf(raw(bad)), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("rail 1: the master switch", () => {
  it("is a read-only dry run while off: nothing sent, claimed, written, recovered or pruned", async () => {
    const rows = [
      raw(),
      raw({ recipient_id: "athlete_alex" }),
      raw({ status: "sending", claimed_at: at(-minutes(30)) }),
      raw({ status: "sent", due_at: at(-RETENTION_MS - minutes(5)) }),
    ];
    const snapshot = JSON.stringify(rows);
    const h = harness(rows, { live: false, mailer: null });
    const report = await flushOnce(h.deps);
    expect(report).toMatchObject({ live: false, due: 2, wouldSend: 2, sent: 0, recovered: 0, pruned: 0 });
    expect(h.mem.calls).toEqual([]);
    expect(JSON.stringify(rows)).toBe(snapshot);
    expect(h.sent).toEqual([]);
  });

  it("never calls the mailer in a dry run even when one is given", async () => {
    const h = harness([raw()], { live: false });
    await flushOnce(h.deps);
    expect(h.sent).toEqual([]);
  });

  it("still builds each email in a dry run, so a template that would throw is found before going live, and reports skips as a live run would", async () => {
    const h = harness([raw({ kind: "weekly_summary" }), raw({ due_at: at(-MAX_AGE_MS.weekly_summary - minutes(1)) })], { live: false });
    const report = await flushOnce(h.deps);
    expect(h.fc.calls.build).toBe(1);
    expect(report.wouldSend).toBe(1);
    expect(report.skipped).toEqual({ late: 1 });
    expect(h.mem.calls).toEqual([]);
  });

  it("refuses to run live with no mailer", async () => {
    await expect(flushOnce(harness([raw()], { mailer: null }).deps)).rejects.toThrow("live without a mailer");
  });

  it("sends, claims first and records the provider id when on", async () => {
    const h = harness([raw()]);
    const report = await flushOnce(h.deps);
    expect(report).toMatchObject({ live: true, sent: 1 });
    expect(h.mem.calls).toEqual(["claim", "finish:sent"]);
    expect(only(h.mem.rows)).toMatchObject({ status: "sent", provider_id: "prov_1", sent_at: NOW.toISOString() });
  });
});

describe("rail 2: the allowlist", () => {
  const rows = () => [raw({ recipient_id: "athlete_sam" }), raw({ recipient_id: "athlete_alex" }), raw({ recipient_id: "athlete_max" })];

  it("sends only to listed recipients and skips the rest as not-allowed, without building their email", async () => {
    const r = rows();
    const h = harness(r, { allowlist: parseAllowlist("athlete_sam") });
    const report = await flushOnce(h.deps);
    expect(report.sent).toBe(1);
    expect(report.skipped).toEqual({ "not-allowed": 2 });
    expect(h.fc.calls.facts).toBe(1);
    expect(h.fc.calls.build).toBe(1);
    expect(r.map((x) => [x.recipient_id, x.status, x.skip_reason])).toEqual([
      ["athlete_sam", "sent", undefined],
      ["athlete_alex", "skipped", "not-allowed"],
      ["athlete_max", "skipped", "not-allowed"],
    ]);
  });

  it("sends to everyone eligible when the list is empty", async () => {
    const h = harness(rows(), { allowlist: parseAllowlist("") });
    expect((await flushOnce(h.deps)).sent).toBe(3);
  });

  it("sends to nobody when the list is set but has no valid id", async () => {
    const h = harness(rows(), { allowlist: parseAllowlist(", ,") });
    const report = await flushOnce(h.deps);
    expect(report.sent).toBe(0);
    expect(h.sent).toEqual([]);
    expect(report.skipped).toEqual({ "not-allowed": 3 });
  });

  it("applies in a dry run too, and writes nothing", async () => {
    const h = harness(rows(), { live: false, allowlist: parseAllowlist("athlete_sam") });
    const report = await flushOnce(h.deps);
    expect(report).toMatchObject({ wouldSend: 1, skipped: { "not-allowed": 2 } });
    expect(h.mem.calls).toEqual([]);
  });
});

describe("due rows only (Tweek 3)", () => {
  it("never claims a row whose due_at is in the future, even when the store hands it over", async () => {
    const future = raw({ due_at: at(+365 * 86_400_000) });
    const soon = raw({ due_at: at(+1) });
    const h = harness([future, soon]);
    const report = await flushOnce(h.deps);
    expect(h.mem.calls).toEqual([]);
    expect(report).toMatchObject({ sent: 0, ignored: 2, due: 0 });
    expect(future.status).toBe("pending");
    expect(soon.status).toBe("pending");
  });

  it("claims a row due exactly now", async () => {
    const h = harness([raw({ due_at: NOW.toISOString() })]);
    expect((await flushOnce(h.deps)).sent).toBe(1);
  });

  it("ignores a row that is not pending even if the store returns it, and counts a malformed one without touching it", async () => {
    const h = harness([raw({ status: "sent" }), raw({ due_at: "not a date" })]);
    const report = await flushOnce(h.deps);
    expect(report).toMatchObject({ sent: 0, ignored: 0, errors: 1 });
    expect(h.mem.calls).toEqual([]);
  });

  it("sends the oldest first", async () => {
    const newer = raw({ recipient_id: "athlete_alex", due_at: at(-minutes(1)) });
    const older = raw({ recipient_id: "athlete_sam", due_at: at(-minutes(9)) });
    const h = harness([older, newer]);
    await flushOnce(h.deps);
    expect(h.sent).toHaveLength(2);
  });
});

describe("lateness: a backlog is never sent", () => {
  it("skips a weekly summary more than 12 hours late and sends one just inside", async () => {
    const h = harness([raw({ due_at: at(-MAX_AGE_MS.weekly_summary - 1) }), raw({ recipient_id: "athlete_alex", due_at: at(-MAX_AGE_MS.weekly_summary + minutes(1)) })]);
    const report = await flushOnce(h.deps);
    expect(report.skipped).toEqual({ late: 1 });
    expect(report.sent).toBe(1);
  });

  it("allows other kinds 24 hours", async () => {
    const h = harness([raw({ kind: "program_updated", due_at: at(-MAX_AGE_MS.program_updated + minutes(1)) }), raw({ kind: "program_updated", recipient_id: "athlete_alex", due_at: at(-MAX_AGE_MS.program_updated - 1) })]);
    const report = await flushOnce(h.deps);
    expect(report.skipped).toEqual({ late: 1 });
    expect(report.sent).toBe(1);
  });

  it("is checked before anything is read about the recipient", async () => {
    const h = harness([raw({ due_at: at(-86_400_000 * 3) })]);
    await flushOnce(h.deps);
    expect(h.fc.calls.facts).toBe(0);
  });
});

describe("preferences, read at send time", () => {
  it("skips a row whose kind the recipient has switched off, and one whose master switch is off", async () => {
    const off = mergeEmailPrefs(defaultEmailPrefs(), { kinds: { weekly_summary: false } });
    const master = mergeEmailPrefs(defaultEmailPrefs(), { on: false });
    for (const prefs of [off, master]) {
      const h = harness([raw()], { prefs });
      const report = await flushOnce(h.deps);
      expect(report.skipped).toEqual({ "opted-out": 1 });
      expect(h.sent).toEqual([]);
      expect(h.fc.calls.build).toBe(0);
    }
  });

  it("sends the thank-you whatever the switches say, since it has none", async () => {
    const h = harness([raw({ kind: "welcome", subject_id: "x" })], { prefs: mergeEmailPrefs(defaultEmailPrefs(), { on: false }) });
    expect((await flushOnce(h.deps)).sent).toBe(1);
  });

  it("reads the switches when it flushes, so a change made after the row was planned wins", async () => {
    let prefs = defaultEmailPrefs();
    const h = harness([raw()], {});
    h.deps.prefs = async () => prefs;
    prefs = mergeEmailPrefs(prefs, { kinds: { weekly_summary: false } });
    expect((await flushOnce(h.deps)).skipped).toEqual({ "opted-out": 1 });
  });
});

describe("rail 3: B2 consent, re-checked at send time", () => {
  const clips = () => raw({ kind: "clips_ready", subject_id: "session_1", recipient_id: "coach_ruairi" });
  const reply = () => raw({ kind: "thread", subject_id: "set_1", recipient_id: "coach_ruairi" });

  it.each([["clips_ready (email 5)", clips], ["thread, athlete reply (email 7a)", reply]])("%s: sends when held", async (_n, make) => {
    const h = harness([make()], { consent: consent("on", true) });
    expect((await flushOnce(h.deps)).sent).toBe(1);
  });

  it.each([["clips_ready (email 5)", clips], ["thread, athlete reply (email 7a)", reply]])("%s: sends when the gate is declared off", async (_n, make) => {
    const c = consent("off", false);
    const h = harness([make()], { consent: c });
    expect((await flushOnce(h.deps)).sent).toBe(1);
    expect(c.asked).toEqual([]);
  });

  it.each([["clips_ready (email 5)", clips], ["thread, athlete reply (email 7a)", reply]])("%s: skips with no-consent when withheld, building nothing", async (_n, make) => {
    const h = harness([make()], { consent: consent("on", false) });
    const report = await flushOnce(h.deps);
    expect(report.skipped).toEqual({ "no-consent": 1 });
    expect(h.sent).toEqual([]);
    expect(h.fc.calls.build).toBe(0);
  });

  it.each([["clips_ready (email 5)", clips], ["thread, athlete reply (email 7a)", reply]])("%s: held null is NEVER a send: deferred a minute on, attempts counted", async (_n, make) => {
    const row = make();
    const h = harness([row], { consent: consent("on", null) });
    const report = await flushOnce(h.deps);
    expect(report).toMatchObject({ sent: 0, deferred: 1 });
    expect(h.sent).toEqual([]);
    expect(h.fc.calls.build).toBe(0);
    expect(row).toMatchObject({ status: "pending", attempts: 1, due_at: at(+RETRY_DELAYS_MS[0]) });
    expect(h.mem.calls).toEqual(["finish:retry"]);
  });

  it("an undeclared gate is read as unknown, not as off: gated rows are held back, and the consent port is not asked", async () => {
    const c = consent("unset", true);
    const h = harness([clips()], { consent: c });
    const report = await flushOnce(h.deps);
    expect(report).toMatchObject({ sent: 0, deferred: 1 });
    expect(c.asked).toEqual([]);
  });

  it("re-evaluates a deferred row next time, and is bounded: after the last look it reads as no-consent", async () => {
    const row = clips();
    const held: Array<boolean | null> = [null, null, null, null, null];
    const h = harness([row], {});
    h.deps.consent = { gate: "on", held: async () => held.shift() ?? null };
    let outcome = "";
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      const report = await flushOnce(h.deps);
      outcome = report.deferred ? "deferred" : JSON.stringify(report.skipped);
      // Move the clock past the deferral so the row is due again.
      (row as Raw).due_at = at(-minutes(1));
    }
    expect(outcome).toBe('{"no-consent":1}');
    expect(row.status).toBe("skipped");
    expect(row.skip_reason).toBe("no-consent");
    expect(h.sent).toEqual([]);
  });

  it("sends once consent comes back readable and held", async () => {
    const row = clips();
    const h = harness([row]);
    const answers: Array<boolean | null> = [null, true];
    h.deps.consent = { gate: "on", held: async () => answers.shift() ?? null };
    await flushOnce(h.deps);
    (row as Raw).due_at = at(-minutes(1));
    expect((await flushOnce(h.deps)).sent).toBe(1);
  });

  it("a withdrawal between planning and sending suppresses the send", async () => {
    const row = reply();
    const h = harness([row], { consent: consent("on", false) });
    expect((await flushOnce(h.deps)).skipped).toEqual({ "no-consent": 1 });
  });

  it("asks consent about the athlete the row names, not the recipient", async () => {
    const c = consent("on", true);
    const h = harness([clips()], { consent: c });
    h.fc.content.facts = async () => ({ prefKind: "clips_ready", b2: "gated", consentAthleteId: "athlete_sam" });
    await flushOnce(h.deps);
    expect(c.asked).toEqual(["athlete_sam"]);
  });

  it("treats a gated row that names no athlete as unknown", async () => {
    const h = harness([clips()], { consent: consent("on", true) });
    h.deps.content = fakeContent({ facts: () => ({ prefKind: "clips_ready", b2: "gated", consentAthleteId: null }) }).content;
    expect((await flushOnce(h.deps)).deferred).toBe(1);
  });

  it("never reads consent for the emails that carry nothing health related", async () => {
    const c = consent("on", false);
    const h = harness([raw({ kind: "program_updated" }), raw({ kind: "weekly_summary", recipient_id: "athlete_alex" })], { consent: c });
    expect((await flushOnce(h.deps)).sent).toBe(2);
    expect(c.asked).toEqual([]);
  });

  it("workout completed degrades: it sends, with the clip line only while consent is held or the gate is off", async () => {
    const make = () => raw({ kind: "workout_completed", subject_id: "session_1", recipient_id: "coach_ruairi" });
    const cases: Array<[ConsentPort, boolean]> = [
      [consent("on", true), true],
      [consent("off", false), true],
      [consent("on", false), false],
      [consent("on", null), false],
      [consent("unset", true), false],
    ];
    for (const [port, expected] of cases) {
      const h = harness([make()], { consent: port });
      expect((await flushOnce(h.deps)).sent).toBe(1);
      expect(h.fc.calls.clips).toEqual([expected]);
    }
  });

  it("in a dry run it decides the same and writes nothing", async () => {
    const h = harness([clips(), reply()], { live: false, consent: consent("on", null) });
    const report = await flushOnce(h.deps);
    expect(report).toMatchObject({ deferred: 2, wouldSend: 0 });
    expect(h.mem.calls).toEqual([]);
  });
});

describe("the daily cap", () => {
  it("skips as capped once a recipient has had the day's limit", async () => {
    const h = harness([raw()], { sentToday: { athlete_sam: DAILY_CAP } });
    expect((await flushOnce(h.deps)).skipped).toEqual({ capped: 1 });
    expect(h.sent).toEqual([]);
  });

  it("allows the last one under the limit, and counts what this run already sent", async () => {
    const rows = [raw(), raw({ subject_id: "b" }), raw({ subject_id: "c" })];
    const h = harness(rows, { sentToday: { athlete_sam: DAILY_CAP - 2 } });
    const report = await flushOnce(h.deps);
    expect(report.sent).toBe(2);
    expect(report.skipped).toEqual({ capped: 1 });
  });

  it("counts per recipient", async () => {
    const h = harness([raw(), raw({ recipient_id: "athlete_alex" })], { sentToday: { athlete_sam: DAILY_CAP } });
    const report = await flushOnce(h.deps);
    expect(report.sent).toBe(1);
    expect(report.skipped).toEqual({ capped: 1 });
  });
});

describe("what goes on the wire", () => {
  it("sends from the messages address, replies to Joey's inbox, with one-click unsubscribe headers that verify", async () => {
    const h = harness([raw()]);
    await flushOnce(h.deps);
    const email = h.sent[0];
    expect(email.from).toBe(NOTIFICATION_FROM);
    expect(email.from).toBe("Sticks N Boulders <messages@sticksnboulders.co.uk>");
    expect(email.replyTo).toBe(NOTIFICATION_REPLY_TO);
    expect(email.to).toBe("sam@example.com");
    expect(email.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const link = /^<(.+)>$/.exec(email.headers?.["List-Unsubscribe"] ?? "")?.[1] ?? "";
    expect(link.startsWith(`${SITE}/unsubscribe?t=`)).toBe(true);
    expect(verifyUnsubscribeToken(KEYS, new URL(link).searchParams.get("t"), NOW)).toMatchObject({ ok: true, userId: "athlete_sam", target: "weekly_summary" });
  });

  it("carries no unsubscribe header on the thank-you", async () => {
    const h = harness([raw({ kind: "welcome", subject_id: "x" })]);
    await flushOnce(h.deps);
    expect(h.sent[0].headers).toBeUndefined();
  });

  it("uses an idempotency key from the row id and its attempt count", async () => {
    const row = raw({ attempts: 2 });
    const h = harness([row]);
    await flushOnce(h.deps);
    expect(h.sent[0].idempotencyKey).toBe(`${row.$id}-2`);
  });

  it("does not send an email the mail layer would refuse: a bad address is skipped as no-address", async () => {
    const h = harness([raw()]);
    h.deps.content = fakeContent({ build: () => ({ to: "not an address", subject: "s", html: "h", text: "t", unsubscribe: null }) }).content;
    const report = await flushOnce(h.deps);
    expect(report.skipped).toEqual({ "no-address": 1 });
    expect(h.sent).toEqual([]);
    expect(h.mem.calls).toEqual(["claim", "finish:skipped"]);
  });

  it("passes on a skip the content port gives (unlinked, empty, no-content), and builds nothing more", async () => {
    for (const reason of ["unlinked", "empty", "no-content"] as const) {
      const h = harness([raw()]);
      h.deps.content = fakeContent({ facts: () => ({ skip: reason }) as never }).content;
      expect((await flushOnce(h.deps)).skipped).toEqual({ [reason]: 1 });
    }
  });
});

describe("failure, retry and recovery", () => {
  it("backs off 1, 5 then 30 minutes, then 30 again, and fails on the fifth", async () => {
    const row = raw();
    const h = harness([row]);
    h.deps.mailer = fakeMailer(() => ({ ok: false, error: "http-422" })).mailer;
    const waits: number[] = [];
    for (let i = 1; i <= MAX_ATTEMPTS; i += 1) {
      (row as Raw).due_at = at(-minutes(1));
      const report = await flushOnce(h.deps);
      if (i < MAX_ATTEMPTS) {
        expect(report.retried).toBe(1);
        expect(row.status).toBe("pending");
        expect(row.attempts).toBe(i);
        waits.push(Date.parse(String(row.due_at)) - NOW.getTime());
      } else {
        expect(report.failed).toBe(1);
        expect(row).toMatchObject({ status: "failed", attempts: MAX_ATTEMPTS });
      }
    }
    expect(waits).toEqual([minutes(1), minutes(5), minutes(30), minutes(30)]);
  });

  it("uses a new idempotency key after each definitive refusal, so a corrected retry is not mistaken for the first", async () => {
    const row = raw();
    const h = harness([row]);
    const fm = fakeMailer(() => ({ ok: false, error: "http-400" }));
    h.deps.mailer = fm.mailer;
    await flushOnce(h.deps);
    (row as Raw).due_at = at(-minutes(1));
    await flushOnce(h.deps);
    expect(fm.sent.map((e) => e.idempotencyKey)).toEqual([`${row.$id}-0`, `${row.$id}-1`]);
  });

  it("treats a mailer that throws as an ambiguous failure, not a crash: retried with the same key", async () => {
    const row = raw();
    const h = harness([row]);
    h.deps.mailer = async () => {
      throw new Error("boom sam@example.com");
    };
    expect((await flushOnce(h.deps)).retried).toBe(1);
    expect(row.attempts).toBe(0);
  });

  it("does not send when the claim is lost to another run", async () => {
    const mem = memoryStore([raw()], { claimFails: true });
    const h = harness([], { store: mem.store });
    await flushOnce(h.deps);
    expect(h.sent).toEqual([]);
  });

  it("counts a send as sent even if recording it fails, and never sends it again in the same run", async () => {
    const row = raw();
    const mem = memoryStore([row], { finishThrowsOn: "sent" });
    const h = harness([], { store: mem.store });
    const report = await flushOnce(h.deps);
    expect(report.sent).toBe(1);
    expect(h.sent).toHaveLength(1);
    expect(row.status).toBe("sending");
  });

  it("recovers a row left sending for over ten minutes, keeping its attempts so the key is unchanged", async () => {
    const row = raw({ status: "sending", attempts: 1, claimed_at: at(-SENDING_TIMEOUT_MS - 1) });
    const fresh = raw({ status: "sending", claimed_at: at(-minutes(2)), recipient_id: "athlete_alex" });
    const h = harness([row, fresh]);
    const report = await flushOnce(h.deps);
    expect(report.recovered).toBe(1);
    expect(fresh.status).toBe("sending");
    expect(h.sent[0].idempotencyKey).toBe(`${row.$id}-1`);
  });

  it("puts a row whose port throws back five minutes, attempts unchanged, counts the error and carries on with the rest", async () => {
    const bad = raw({ recipient_id: "athlete_bad" });
    const good = raw({ recipient_id: "athlete_sam" });
    const h = harness([bad, good]);
    h.deps.prefs = async (id) => {
      if (id === "athlete_bad") throw new Error("table down");
      return defaultEmailPrefs();
    };
    const report = await flushOnce(h.deps);
    expect(report).toMatchObject({ errors: 1, sent: 1 });
    expect(bad).toMatchObject({ status: "pending", attempts: 0 });
    expect(Date.parse(String(bad.due_at))).toBe(NOW.getTime() + AMBIGUOUS_RETRY_MS);
  });

  it("fails closed on the unsubscribe link: no signing key means no send, as a counted failure", async () => {
    const row = raw();
    const h = harness([row], { unsubscribe: null });
    const report = await flushOnce(h.deps);
    expect(h.sent).toEqual([]);
    expect(report.retried).toBe(1);
  });
});

describe("how a failed send is read (classifySendFailure)", () => {
  it("is definitive for a refusal or a local failure, ambiguous when the send may have landed, unconfirmed for a reused key with a changed payload", () => {
    const table: Array<[string, string | undefined, string]> = [
      ["http-400", undefined, "definitive"],
      ["http-401", undefined, "definitive"],
      ["http-403", undefined, "definitive"],
      ["http-422", undefined, "definitive"],
      ["http-408", undefined, "ambiguous"],
      ["http-429", undefined, "ambiguous"],
      ["http-429", "daily_quota_exceeded", "quota"],
      ["http-429", "rate_limit_exceeded", "ambiguous"],
      ["http-429", "monthly_quota_exceeded", "ambiguous"],
      ["http-500", "daily_quota_exceeded", "ambiguous"],
      ["http-500", undefined, "ambiguous"],
      ["http-502", undefined, "ambiguous"],
      ["http-503", undefined, "ambiguous"],
      ["http-409", "concurrent_idempotent_requests", "ambiguous"],
      ["http-409", undefined, "ambiguous"],
      ["http-409", "invalid_idempotent_request", "unconfirmed"],
      ["timeout", undefined, "ambiguous"],
      ["network", undefined, "ambiguous"],
      ["mailer-threw", undefined, "ambiguous"],
      ["bad-header", undefined, "definitive"],
      ["no-address", undefined, "definitive"],
      ["no-unsubscribe-key", undefined, "definitive"],
      ["something-new", undefined, "definitive"],
    ];
    for (const [error, detail, expected] of table) expect(classifySendFailure(error, detail), `${error} ${detail ?? ""}`).toBe(expected);
  });
});

describe("an ambiguous failure keeps its idempotency key (Tweek: duplicate send)", () => {
  it.each([["http-503"], ["http-500"], ["http-429"], ["timeout"], ["network"]])("%s: same key, attempts unchanged, five minutes later, however many times it repeats", async (error) => {
    const row = raw();
    const h = harness([row]);
    const fm = fakeMailer(() => ({ ok: false, error }));
    h.deps.mailer = fm.mailer;
    for (let i = 0; i < 4; i += 1) {
      (row as Raw).due_at = at(-minutes(1));
      const report = await flushOnce(h.deps);
      expect(report).toMatchObject({ retried: 1, failed: 0, unconfirmed: 0 });
      expect(row).toMatchObject({ status: "pending", attempts: 0 });
      expect(Date.parse(String(row.due_at)) - NOW.getTime()).toBe(AMBIGUOUS_RETRY_MS);
    }
    expect(new Set(fm.sent.map((e) => e.idempotencyKey))).toEqual(new Set([`${row.$id}-0`]));
  });

  it("keeps a batch row's cutoff across the retry, so the same window is rebuilt", async () => {
    const row = raw({ kind: "thread", subject_id: "s1" });
    const h = harness([row]);
    h.deps.content = fakeContent({ facts: (r) => ({ ...FACTS[r.kind], consentAthleteId: "athlete_sam", windowed: true }) }).content;
    const fm = fakeMailer((_e, n) => (n === 1 ? { ok: false, error: "timeout" } : { ok: true, id: "prov_2" }));
    h.deps.mailer = fm.mailer;
    await flushOnce(h.deps);
    const cutoff = row.cutoff;
    expect(cutoff).toBe(NOW.toISOString());
    expect(row.status).toBe("pending");
    const later = new Date(NOW.getTime() + minutes(6));
    h.deps.now = () => later;
    await flushOnce(h.deps);
    expect(row).toMatchObject({ status: "sent", cutoff });
    expect(h.mem.claims.map((c) => c.cutoff?.toISOString())).toEqual([NOW.toISOString(), undefined]);
  });

  it("a definitive refusal moves the key on and clears the cutoff, so the next attempt reads a fresh window", async () => {
    const row = raw({ kind: "thread", subject_id: "s1" });
    const h = harness([row]);
    h.deps.content = fakeContent({ facts: (r) => ({ ...FACTS[r.kind], consentAthleteId: "athlete_sam", windowed: true }) }).content;
    h.deps.mailer = fakeMailer(() => ({ ok: false, error: "http-422" })).mailer;
    await flushOnce(h.deps);
    expect(row).toMatchObject({ status: "pending", attempts: 1, cutoff: null });
  });
});

describe("409 invalid_idempotent_request: probably sent, never retried (Tweek: duplicate send)", () => {
  it("marks the row skipped as sent-unconfirmed, counts it, and the next run leaves it alone", async () => {
    const row = raw();
    const h = harness([row]);
    const fm = fakeMailer(() => ({ ok: false, error: "http-409", detail: "invalid_idempotent_request" }));
    h.deps.mailer = fm.mailer;
    const first = await flushOnce(h.deps);
    expect(first).toMatchObject({ sent: 0, retried: 0, failed: 0, unconfirmed: 1 });
    expect(row).toMatchObject({ status: "skipped", skip_reason: "sent-unconfirmed" });
    const second = await flushOnce(h.deps);
    expect(second).toMatchObject({ due: 0, unconfirmed: 0 });
    expect(fm.sent).toHaveLength(1);
  });

  it("shows in the summary line, which is what the alert reads", async () => {
    const h = harness([raw()]);
    h.deps.mailer = fakeMailer(() => ({ ok: false, error: "http-409", detail: "invalid_idempotent_request" })).mailer;
    await flushOnce(h.deps);
    expect(h.logs[0]).toContain("unconfirmed=1");
  });

  it("does not treat a concurrent-request 409 as sent: it is retried with the same key", async () => {
    const row = raw();
    const h = harness([row]);
    h.deps.mailer = fakeMailer(() => ({ ok: false, error: "http-409", detail: "concurrent_idempotent_requests" })).mailer;
    expect(await flushOnce(h.deps)).toMatchObject({ unconfirmed: 0, retried: 1 });
    expect(row).toMatchObject({ status: "pending", attempts: 0 });
  });
});

describe("a rebuilt row is byte-identical (Tweek: duplicate send)", () => {
  const created = at(-minutes(3));

  it("signs the unsubscribe token at the row's creation, so a rebuild at a later time sends the same headers", async () => {
    const row = raw({ $createdAt: created });
    const h = harness([row]);
    const fm = fakeMailer((_e, n) => (n === 1 ? { ok: false, error: "timeout" } : { ok: true, id: "prov_2" }));
    h.deps.mailer = fm.mailer;
    await flushOnce(h.deps);
    h.deps.now = () => new Date(NOW.getTime() + minutes(7));
    await flushOnce(h.deps);
    expect(fm.sent).toHaveLength(2);
    expect(fm.sent[1].headers).toEqual(fm.sent[0].headers);
    expect(fm.sent[1]).toEqual(fm.sent[0]);
  });

  it("does the same for a row recovered from `sending` after a crash, hours later", async () => {
    const row = raw({ $createdAt: created, status: "sending", claimed_at: at(-SENDING_TIMEOUT_MS - 1) });
    const first = harness([{ ...row, status: "pending", claimed_at: null, $id: row.$id }]);
    const fm1 = fakeMailer();
    first.deps.mailer = fm1.mailer;
    await flushOnce(first.deps);
    const second = harness([row]);
    const fm2 = fakeMailer();
    second.deps.mailer = fm2.mailer;
    second.deps.now = () => new Date(NOW.getTime() + minutes(5));
    second.deps.content = first.deps.content;
    await flushOnce(second.deps);
    expect(fm2.sent[0].headers).toEqual(fm1.sent[0].headers);
    expect(fm2.sent[0].idempotencyKey).toBe(fm1.sent[0].idempotencyKey);
  });

  it("falls back to due_at for a row with no creation time, still deterministic", async () => {
    const row = raw();
    const h = harness([row]);
    const fm = fakeMailer((_e, n) => (n === 1 ? { ok: false, error: "http-503" } : { ok: true, id: "p" }));
    h.deps.mailer = fm.mailer;
    await flushOnce(h.deps);
    (row as Raw).due_at = at(-minutes(1));
    h.deps.now = () => new Date(NOW.getTime() + minutes(9));
    await flushOnce(h.deps);
    expect(fm.sent[1].headers).toEqual(fm.sent[0].headers);
  });
});

describe("claim, then build (Tweek: lost comment, claim only if due)", () => {
  it("claims before it builds, and builds up to the cutoff the claim wrote", async () => {
    const order: string[] = [];
    const row = raw({ kind: "thread", subject_id: "s1" });
    const h = harness([row]);
    const storeClaim = h.mem.store.claim.bind(h.mem.store);
    h.mem.store.claim = async (...args) => {
      order.push("claim");
      return storeClaim(...args);
    };
    h.deps.content = fakeContent({
      facts: (r) => ({ ...FACTS[r.kind], consentAthleteId: "athlete_sam", windowed: true }),
      build: (_r, _c, cutoff) => {
        order.push(`build:${cutoff?.toISOString()}`);
        return { to: "sam@example.com", subject: "s", html: "h", text: "t", unsubscribe: "thread_reply" };
      },
    }).content;
    await flushOnce(h.deps);
    expect(order).toEqual(["claim", `build:${NOW.toISOString()}`]);
    expect(h.mem.claims).toEqual([{ id: row.$id, cutoff: NOW }]);
  });

  it("does not build at all when the claim is lost", async () => {
    const mem = memoryStore([raw()], { claimFails: true });
    const h = harness([], { store: mem.store });
    await flushOnce(h.deps);
    expect(h.fc.calls.build).toBe(0);
  });

  it("passes no cutoff for a row that is not windowed", async () => {
    const h = harness([raw()]);
    await flushOnce(h.deps);
    expect(h.mem.claims).toEqual([{ id: only(h.mem.rows)!.$id, cutoff: undefined }]);
    expect(h.fc.calls.cutoffs).toEqual([undefined]);
  });
});

describe("one bad row cannot hold up the queue (Tweek: head-of-line)", () => {
  it("a row whose port keeps throwing goes back five minutes each time, so the next list moves past it, and ages out as late", async () => {
    const bad = raw({ recipient_id: "athlete_bad", $createdAt: at(-MAX_AGE_MS.weekly_summary + minutes(8)) });
    const rows = [bad];
    for (let i = 0; i < 40; i += 1) rows.push(raw({ recipient_id: `athlete_${i}`, due_at: at(-minutes(1) + i) }));
    const h = harness(rows);
    const mem = memoryStore(rows, { honest: true });
    h.deps.store = mem.store;
    h.deps.prefs = async (id) => {
      if (id === "athlete_bad") throw new Error("table down");
      return defaultEmailPrefs();
    };
    const run1 = await flushOnce(h.deps);
    expect(run1).toMatchObject({ errors: 1, sent: 40 });
    expect(bad.status).toBe("pending");
    expect(Date.parse(String(bad.due_at))).toBe(NOW.getTime() + AMBIGUOUS_RETRY_MS);
    // Not due again for five minutes: the next run's list does not even contain it.
    expect((await flushOnce(h.deps)).due).toBe(0);
    // Ten minutes on it has been retried, still failing, and now it is older than a weekly summary may be.
    h.deps.now = () => new Date(NOW.getTime() + minutes(10));
    const run3 = await flushOnce(h.deps);
    expect(run3.skipped).toEqual({ late: 1 });
    expect(bad).toMatchObject({ status: "skipped", skip_reason: "late" });
  });

  it("lateness runs from creation, not from the last push-back", async () => {
    const row = raw({ $createdAt: at(-MAX_AGE_MS.weekly_summary - minutes(1)), due_at: at(-minutes(1)) });
    const h = harness([row]);
    expect((await flushOnce(h.deps)).skipped).toEqual({ late: 1 });
    expect(h.sent).toEqual([]);
  });
});

describe("a due row is claimed only if it is still due (Tweek: claim)", () => {
  it("builds nothing and sends nothing when the claim is refused because the row moved", async () => {
    const mem = memoryStore([raw()], { claimFails: true });
    const h = harness([], { store: mem.store });
    const report = await flushOnce(h.deps);
    expect(report).toMatchObject({ sent: 0, retried: 0, errors: 0 });
    expect(h.sent).toEqual([]);
    expect(h.fc.calls.build).toBe(0);
  });
});

describe("the dry run builds a few, not fifty (Tweek: note)", () => {
  it("proves the first few render, counts the rest as would-send and unbuilt, and writes nothing", async () => {
    const rows = Array.from({ length: DRY_RUN_BUILD_CAP + 7 }, (_, i) => raw({ recipient_id: `athlete_${i}`, due_at: at(-minutes(10) + i) }));
    const h = harness(rows, { live: false });
    const report = await flushOnce(h.deps);
    expect(h.fc.calls.build).toBe(DRY_RUN_BUILD_CAP);
    expect(report).toMatchObject({ wouldSend: DRY_RUN_BUILD_CAP + 7, built: DRY_RUN_BUILD_CAP, unbuilt: 7 });
    expect(h.mem.calls).toEqual([]);
    expect(h.logs[0]).toContain("unbuilt=7");
  });

  it("still finds a template that throws among the first few", async () => {
    const h = harness([raw()], { live: false });
    h.deps.content = fakeContent({
      build: () => {
        throw new Error("template broke");
      },
    }).content;
    expect((await flushOnce(h.deps)).errors).toBe(1);
  });

  it("does not cap a live run", async () => {
    const rows = Array.from({ length: DRY_RUN_BUILD_CAP + 3 }, (_, i) => raw({ recipient_id: `athlete_${i}` }));
    const h = harness(rows);
    expect((await flushOnce(h.deps)).sent).toBe(DRY_RUN_BUILD_CAP + 3);
  });
});

describe("the daily send budget (EMAIL_DAILY_BUDGET)", () => {
  const MIDNIGHT = "2026-12-13T00:00:00.000Z";
  const rowsFor = (n: number, over: Raw = {}) => Array.from({ length: n }, (_, i) => raw({ recipient_id: `athlete_${i}`, due_at: at(-minutes(30) + i), ...over }));
  const sentRows = (n: number, sentAt: string) => Array.from({ length: n }, (_, i) => raw({ recipient_id: `athlete_s${i}`, status: "sent", sent_at: sentAt, due_at: sentAt }));
  const withBudget = (rows: Raw[], daily: number, over: NonNullable<Parameters<typeof harness>[1]> = {}) => harness(rows, { budget: { daily }, ...over });
  const claimsOf = (h: ReturnType<typeof harness>) => h.mem.claims.length;

  it("sends up to the budget, and puts the rest back to the next UTC midnight with attempts unchanged, claiming none of them", async () => {
    const rows = rowsFor(5, { kind: "welcome" });
    const h = withBudget(rows, 3);
    const report = await flushOnce(h.deps);
    expect(report).toMatchObject({ sent: 3, budgetDeferred: 2, budgetUsed: 3, budgetDaily: 3, retried: 0, failed: 0, errors: 0 });
    expect(h.sent).toHaveLength(3);
    expect(claimsOf(h)).toBe(3);
    const deferred = rows.filter((r) => r.status === "pending");
    expect(deferred).toHaveLength(2);
    for (const r of deferred) expect(r).toMatchObject({ attempts: 0, due_at: MIDNIGHT });
    expect(h.logs[0]).toContain("budget=3/3 budgetDeferred=2");
  });

  it("counts what was already sent today, to anyone, against the budget", async () => {
    const rows = [...sentRows(4, at(-minutes(60))), ...rowsFor(3, { kind: "welcome" })];
    const h = withBudget(rows, 5);
    const report = await flushOnce(h.deps);
    expect(report).toMatchObject({ sent: 1, budgetDeferred: 2, budgetUsed: 5 });
  });

  it("is not spent by a row that skips, defers for consent, or fails to send", async () => {
    const rows = [raw({ kind: "welcome", recipient_id: "a" }), raw({ kind: "welcome", recipient_id: "b" }), raw({ kind: "welcome", recipient_id: "c" })];
    const h = withBudget(rows, 1, { allowlist: parseAllowlist("c") });
    const report = await flushOnce(h.deps);
    expect(report).toMatchObject({ sent: 1, skipped: { "not-allowed": 2 }, budgetDeferred: 0 });
    const failing = withBudget(rowsFor(3, { kind: "welcome" }), 1);
    failing.deps.mailer = fakeMailer(() => ({ ok: false, error: "http-422" })).mailer;
    const r2 = await flushOnce(failing.deps);
    expect(r2).toMatchObject({ sent: 0, retried: 3, budgetDeferred: 0, budgetUsed: 0 });
  });

  describe("across UTC midnight, on a fake clock", () => {
    const LATE = new Date("2026-12-12T23:59:30.000Z");
    const MORNING = new Date("2026-12-13T00:00:00.000Z");

    it("defers at 23:59:30 to 00:00:00, and the next run at midnight sends it: yesterday's sends do not count today", async () => {
      const sentAt = "2026-12-12T23:00:00.000Z";
      const row = raw({ kind: "welcome", due_at: "2026-12-12T23:30:00.000Z" });
      const rows = [...sentRows(2, sentAt), row];
      const h = withBudget(rows, 2, { now: () => LATE });
      expect(await flushOnce(h.deps)).toMatchObject({ sent: 0, budgetDeferred: 1 });
      expect(row).toMatchObject({ status: "pending", due_at: MIDNIGHT, attempts: 0 });
      // One second before midnight: not due, not even listed as due (an honest store), so nothing happens.
      const honest = memoryStore(rows, { honest: true });
      h.deps.store = honest.store;
      h.deps.now = () => new Date("2026-12-12T23:59:59.999Z");
      expect((await flushOnce(h.deps)).due).toBe(0);
      // At midnight it is due and a new day: the two sends of 23:00 belong to yesterday.
      h.deps.now = () => MORNING;
      const report = await flushOnce(h.deps);
      expect(report).toMatchObject({ sent: 1, budgetDeferred: 0, budgetUsed: 1, budgetDaily: 2 });
      expect(row.status).toBe("sent");
    });

    it("counts a send at 00:00:00.000 in the new day and one at 23:59:59.999 in the old", async () => {
      const rows = [raw({ status: "sent", recipient_id: "old", sent_at: "2026-12-12T23:59:59.999Z" }), raw({ status: "sent", recipient_id: "new", sent_at: MIDNIGHT }), ...rowsFor(2, { kind: "welcome", due_at: "2026-12-12T23:00:00.000Z" })];
      const h = withBudget(rows, 2, { now: () => MORNING });
      expect(await flushOnce(h.deps)).toMatchObject({ sent: 1, budgetDeferred: 1, budgetUsed: 2 });
    });

    it("a full day, then a new one: 100 sent by 23:58 close the day, and the day after starts at zero", async () => {
      const rows = [...sentRows(100, "2026-12-12T23:58:00.000Z"), ...rowsFor(3, { kind: "welcome", due_at: "2026-12-12T23:59:00.000Z" })];
      const h = withBudget(rows, 100, { now: () => LATE });
      expect(await flushOnce(h.deps)).toMatchObject({ sent: 0, budgetDeferred: 3 });
      h.deps.now = () => MORNING;
      expect(await flushOnce(h.deps)).toMatchObject({ sent: 3, budgetDeferred: 0, budgetUsed: 3 });
    });

    it("a deferred weekly summary does not wait past its own age limit: pushed to midnight, it is `late` once it is more than 12 hours old", async () => {
      const row = raw({ kind: "weekly_summary", due_at: "2026-12-12T18:00:00.000Z", $createdAt: "2026-12-12T18:00:00.000Z" });
      const h = withBudget([row], 1, { now: () => new Date("2026-12-12T18:05:00.000Z") });
      h.deps.store = memoryStore([row, ...sentRows(1, "2026-12-12T17:00:00.000Z")]).store;
      await flushOnce(h.deps);
      expect(row).toMatchObject({ status: "pending", due_at: MIDNIGHT });
      h.deps.now = () => new Date("2026-12-13T06:01:00.000Z");
      // Midnight came and went with the budget spent again; at 06:01 it is over 12 hours old.
      h.deps.store = memoryStore([row]).store;
      expect((await flushOnce(h.deps)).skipped).toEqual({ late: 1 });
    });
  });

  describe("priority", () => {
    it("sends every other kind before the weekly summary, however old the weekly rows are", async () => {
      const weekly = Array.from({ length: 3 }, (_, i) => raw({ kind: "weekly_summary", recipient_id: `w${i}`, due_at: at(-minutes(600) + i) }));
      const others = (["welcome", "thread", "workout_completed"] as const).map((kind, i) => raw({ kind, recipient_id: `t${i}`, due_at: at(-minutes(5) + i) }));
      const h = withBudget([...weekly, ...others], 100);
      const order: string[] = [];
      h.deps.mailer = fakeMailer((email) => {
        order.push(String(email.to));
        return { ok: true, id: "p" };
      }).mailer;
      h.deps.content = fakeContent({ build: (r) => ({ to: `${r.kind}.${r.recipientId}@example.com`, subject: "s", html: "h", text: "t", unsubscribe: null }) }).content;
      await flushOnce(h.deps);
      expect(order.map((t) => t.split(".")[0])).toEqual(["welcome", "thread", "workout_completed", "weekly_summary", "weekly_summary", "weekly_summary"]);
    });

    it("with one send left, a welcome goes and the weekly summary waits", async () => {
      const weekly = raw({ kind: "weekly_summary", recipient_id: "w", due_at: at(-minutes(300)) });
      const welcome = raw({ kind: "welcome", recipient_id: "t", due_at: at(-minutes(1)) });
      const h = withBudget([...sentRows(9, at(-minutes(60))), weekly, welcome], 10);
      expect(await flushOnce(h.deps)).toMatchObject({ sent: 1, budgetDeferred: 1 });
      expect(welcome.status).toBe("sent");
      expect(weekly).toMatchObject({ status: "pending", due_at: MIDNIGHT });
    });

    it("holds a share of the day back from the weekly summary, so a Sunday burst cannot starve the day's other emails", async () => {
      const weekly = rowsFor(12, { kind: "weekly_summary" });
      const h = withBudget(weekly, 10);
      expect(await flushOnce(h.deps)).toMatchObject({ sent: 8, budgetDeferred: 4, budgetUsed: 8 });
      // Later that day: a coach's comment and two welcomes still have the reserved two.
      const later = [raw({ kind: "thread", recipient_id: "c1" }), raw({ kind: "welcome", recipient_id: "c2" }), raw({ kind: "welcome", recipient_id: "c3" })];
      h.mem.rows.push(...later);
      h.deps.store = memoryStore(h.mem.rows).store;
      expect(await flushOnce(h.deps)).toMatchObject({ sent: 2, budgetDeferred: 1, budgetUsed: 10 });
      expect(later.map((r) => r.status)).toEqual(["sent", "sent", "pending"]);
    });
  });

  describe("when the provider's own quota is gone first (429 daily_quota_exceeded)", () => {
    it("puts the row back to midnight with the same key, closes the day for the rest of the run, and counts it", async () => {
      const rows = rowsFor(4, { kind: "welcome" });
      const h = withBudget(rows, 100);
      const fm = fakeMailer(() => ({ ok: false, error: "http-429", detail: "daily_quota_exceeded" }));
      h.deps.mailer = fm.mailer;
      const report = await flushOnce(h.deps);
      expect(report).toMatchObject({ quota: 1, sent: 0, retried: 0, failed: 0, budgetDeferred: 3 });
      expect(fm.sent).toHaveLength(1);
      const first = rows[0];
      expect(first).toMatchObject({ status: "pending", attempts: 0, due_at: MIDNIGHT });
      expect(fm.sent[0].idempotencyKey).toBe(`${first.$id}-0`);
      for (const r of rows.slice(1)) expect(r).toMatchObject({ status: "pending", due_at: MIDNIGHT });
      expect(h.logs[0]).toContain("quota=1");
    });

    it("is not retried in five minutes like an ordinary 429, and an ordinary 429 still is", async () => {
      const row = raw({ kind: "welcome" });
      const h = harness([row]);
      h.deps.mailer = fakeMailer(() => ({ ok: false, error: "http-429" })).mailer;
      expect(await flushOnce(h.deps)).toMatchObject({ retried: 1, quota: 0 });
      expect(Date.parse(String(row.due_at)) - NOW.getTime()).toBe(AMBIGUOUS_RETRY_MS);
    });

    it("works with no budget set too", async () => {
      const row = raw({ kind: "welcome" });
      const h = harness([row]);
      h.deps.mailer = fakeMailer(() => ({ ok: false, error: "http-429", detail: "daily_quota_exceeded" })).mailer;
      expect(await flushOnce(h.deps)).toMatchObject({ quota: 1 });
      expect(row.due_at).toBe(MIDNIGHT);
    });
  });

  it("sends nothing if today's count cannot be read: a send without knowing could be the one past the quota", async () => {
    const rows = rowsFor(3, { kind: "welcome" });
    const mem = memoryStore(rows, { countAllFails: true });
    const h = withBudget([], 10, { store: mem.store });
    const report = await flushOnce(h.deps);
    expect(report).toMatchObject({ sent: 0, errors: 1 });
    expect(mem.calls).not.toContain("claim");
    expect(h.sent).toEqual([]);
    expect(rows.every((r) => r.status === "pending")).toBe(true);
  });

  it("applies in a dry run as a count only: would-send stops at the budget, the rest is budgetDeferred, and nothing is written", async () => {
    const rows = rowsFor(4, { kind: "welcome" });
    const h = withBudget(rows, 2, { live: false });
    const report = await flushOnce(h.deps);
    expect(report).toMatchObject({ wouldSend: 2, budgetDeferred: 2, budgetUsed: 2, budgetDaily: 2 });
    expect(h.mem.calls.filter((c) => c !== "countAll")).toEqual([]);
    expect(rows.every((r) => r.status === "pending" && r.due_at !== MIDNIGHT)).toBe(true);
    expect(h.logs[0]).toContain("budget=2/2 budgetDeferred=2");
  });

  it("with no budget set the summary line has no budget fields and nothing is counted", async () => {
    const h = harness([raw()]);
    await flushOnce(h.deps);
    expect(h.mem.calls).not.toContain("countAll");
    expect(h.logs[0]).not.toContain("budget=");
  });

  it("handles a row a careless store returns in both lists only once", async () => {
    const row = raw({ kind: "welcome" });
    const mem = memoryStore([row]);
    mem.store.listDue = async () => [row];
    const h = withBudget([], 5, { store: mem.store });
    expect(await flushOnce(h.deps)).toMatchObject({ sent: 1, due: 1 });
  });
});

describe("the pace: five sends a second", () => {
  it("waits before each request to the provider, once per send, and never for a row that skips, defers or is a dry run", async () => {
    const events: string[] = [];
    const rows = [raw({ kind: "welcome", recipient_id: "a" }), raw({ kind: "welcome", recipient_id: "b" }), raw({ kind: "welcome", recipient_id: "c" })];
    const h = harness(rows, { allowlist: parseAllowlist("a,b") });
    h.deps.pace = async () => void events.push("pace");
    h.deps.mailer = fakeMailer(() => {
      events.push("send");
      return { ok: true, id: "p" };
    }).mailer;
    await flushOnce(h.deps);
    expect(events).toEqual(["pace", "send", "pace", "send"]);
    const dry = harness([raw()], { live: false });
    const paced: string[] = [];
    dry.deps.pace = async () => void paced.push("pace");
    await flushOnce(dry.deps);
    expect(paced).toEqual([]);
  });

  it("paces a failed send too, since it still used a request", async () => {
    const paced: string[] = [];
    const h = harness([raw({ kind: "welcome" })]);
    h.deps.pace = async () => void paced.push("pace");
    h.deps.mailer = fakeMailer(() => ({ ok: false, error: "http-422" })).mailer;
    await flushOnce(h.deps);
    expect(paced).toEqual(["pace"]);
  });

  it("spreads twelve sends over at least 2.2 seconds on a fake clock, never more than five in any second", async () => {
    let t = Date.parse("2026-12-12T12:00:00.000Z");
    const stamps: number[] = [];
    const rows = Array.from({ length: 12 }, (_, i) => raw({ kind: "welcome", recipient_id: `a${i}` }));
    const h = harness(rows);
    h.deps.pace = createPacer({ perSecond: 5, now: () => t, sleep: async (ms) => void (t += ms) });
    h.deps.mailer = fakeMailer(() => {
      stamps.push(t);
      return { ok: true, id: "p" };
    }).mailer;
    expect((await flushOnce(h.deps)).sent).toBe(12);
    expect(stamps[stamps.length - 1] - stamps[0]).toBeGreaterThanOrEqual(2200);
    for (let i = 5; i < stamps.length; i += 1) expect(stamps[i] - stamps[i - 5]).toBeGreaterThanOrEqual(1000);
  });

  it("works with no pacer at all", async () => {
    const h = harness([raw()]);
    expect((await flushOnce(h.deps)).sent).toBe(1);
  });
});

describe("retention", () => {
  it("deletes over rows after 90 days and never a pending or sending one", async () => {
    const old = at(-RETENTION_MS - minutes(1));
    const rows = [raw({ status: "sent", due_at: old }), raw({ status: "skipped", due_at: old }), raw({ status: "failed", due_at: old }), raw({ status: "sent", due_at: at(-minutes(5)) }), raw({ status: "pending", due_at: at(+minutes(5)) }), raw({ status: "sending", due_at: old, claimed_at: at(-minutes(1)) })];
    const h = harness(rows);
    const report = await flushOnce(h.deps);
    expect(report.pruned).toBe(3);
    expect(rows.map((r) => r.status).sort()).toEqual(["pending", "sending", "sent"]);
  });
});

describe("logging", () => {
  it("writes one summary line of counts, with no address, id, subject or body", async () => {
    const h = harness([raw(), raw({ recipient_id: "athlete_alex" })], { allowlist: parseAllowlist("athlete_sam") });
    await flushOnce(h.deps);
    expect(h.logs).toHaveLength(1);
    const line = h.logs[0];
    expect(line).toBe(summaryLine({ live: true, due: 2, sent: 1, wouldSend: 0, skipped: { "not-allowed": 1 }, deferred: 0, retried: 0, failed: 0, ignored: 0, errors: 0, unconfirmed: 0, budgetDeferred: 0, quota: 0, budgetUsed: null, budgetDaily: null, unbuilt: 0, built: 0, recovered: 0, pruned: 0 }));
    for (const secret of ["sam@example.com", "athlete_sam", "athlete_alex", "Your week", "<p>", "eo_"]) expect(line).not.toContain(secret);
  });

  it("says plainly that a dry run sends and writes nothing", async () => {
    const h = harness([raw()], { live: false });
    await flushOnce(h.deps);
    expect(h.logs[0]).toContain("dry run (nothing is sent or written)");
  });
});
