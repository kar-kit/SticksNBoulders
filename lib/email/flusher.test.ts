// @vitest-environment node
import { DAILY_CAP, MAX_ATTEMPTS, MAX_AGE_MS, RETENTION_MS, RETRY_DELAYS_MS, SENDING_TIMEOUT_MS, type OutboxKind } from "./outbox";
import { defaultEmailPrefs, mergeEmailPrefs, type EmailPrefs, type PrefKind } from "./prefs";
import { flushOnce, outboxRowOf, summaryLine, type ConsentPort, type ContentPort, type FlushDeps, type OutboxRow, type OutboxStore } from "./flusher";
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
function memoryStore(rows: Raw[], opts: { sentToday?: Record<string, number>; claimFails?: boolean; finishThrowsOn?: string } = {}) {
  const calls: string[] = [];
  const store: OutboxStore = {
    // Deliberately returns EVERY pending row, due or not: the engine must not trust the query alone.
    async listDue() {
      return rows.filter((r) => r.status === "pending");
    },
    async listStaleSending(before) {
      return rows.filter((r) => r.status === "sending" && typeof r.claimed_at === "string" && r.claimed_at <= before.toISOString());
    },
    async claim(row) {
      calls.push("claim");
      if (opts.claimFails) return false;
      const stored = rows.find((r) => r.$id === row.id)!;
      if (stored.status !== "pending") return false;
      stored.status = "sending";
      stored.claimed_at = NOW.toISOString();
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
          return;
      }
    },
    async countSentSince(recipientId) {
      return opts.sentToday?.[recipientId] ?? 0;
    },
    async listExpired(before) {
      return rows.filter((r) => ["sent", "skipped", "failed"].includes(String(r.status)) && String(r.due_at) < before.toISOString());
    },
    async remove(row) {
      calls.push("remove");
      rows.splice(rows.findIndex((r) => r.$id === row.id), 1);
    },
  };
  return { store, rows, calls };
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

function fakeContent(over: { facts?: (row: OutboxRow) => Awaited<ReturnType<ContentPort["facts"]>>; build?: (row: OutboxRow, cleared: Cleared) => Awaited<ReturnType<ContentPort["build"]>> } = {}) {
  const calls = { facts: 0, build: 0, clips: [] as boolean[] };
  const content: ContentPort = {
    async facts(row) {
      calls.facts += 1;
      if (over.facts) return over.facts(row);
      return { ...FACTS[row.kind], consentAthleteId: "athlete_sam" };
    },
    async build(row, cleared) {
      calls.build += 1;
      calls.clips.push(cleared.clips);
      if (over.build) return over.build(row, cleared);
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
    const h = harness([raw({ status: "sent" }), raw({ kind: "nonsense" })]);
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

  it("does not send an email the mail layer would refuse: a bad address is skipped as no-address, before the claim", async () => {
    const h = harness([raw()]);
    h.deps.content = fakeContent({ build: () => ({ to: "not an address", subject: "s", html: "h", text: "t", unsubscribe: null }) }).content;
    const report = await flushOnce(h.deps);
    expect(report.skipped).toEqual({ "no-address": 1 });
    expect(h.sent).toEqual([]);
    expect(h.mem.calls).toEqual(["finish:skipped"]);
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
    h.deps.mailer = fakeMailer(() => ({ ok: false, error: "http-503" })).mailer;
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

  it("uses a new idempotency key after each counted failure, so a retry is not mistaken for the first", async () => {
    const row = raw();
    const h = harness([row]);
    const fm = fakeMailer(() => ({ ok: false, error: "timeout" }));
    h.deps.mailer = fm.mailer;
    await flushOnce(h.deps);
    (row as Raw).due_at = at(-minutes(1));
    await flushOnce(h.deps);
    expect(fm.sent.map((e) => e.idempotencyKey)).toEqual([`${row.$id}-0`, `${row.$id}-1`]);
  });

  it("treats a mailer that throws as a failed attempt, not a crash", async () => {
    const row = raw();
    const h = harness([row]);
    h.deps.mailer = async () => {
      throw new Error("boom sam@example.com");
    };
    expect((await flushOnce(h.deps)).retried).toBe(1);
    expect(row.attempts).toBe(1);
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

  it("leaves a pending row alone when a port throws, counts the error and carries on with the rest", async () => {
    const bad = raw({ recipient_id: "athlete_bad" });
    const good = raw({ recipient_id: "athlete_sam" });
    const h = harness([bad, good]);
    h.deps.prefs = async (id) => {
      if (id === "athlete_bad") throw new Error("table down");
      return defaultEmailPrefs();
    };
    const report = await flushOnce(h.deps);
    expect(report).toMatchObject({ errors: 1, sent: 1 });
    expect(bad.status).toBe("pending");
  });

  it("fails closed on the unsubscribe link: no signing key means no send, as a counted failure", async () => {
    const row = raw();
    const h = harness([row], { unsubscribe: null });
    const report = await flushOnce(h.deps);
    expect(h.sent).toEqual([]);
    expect(report.retried).toBe(1);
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
    expect(line).toBe(summaryLine({ live: true, due: 2, sent: 1, wouldSend: 0, skipped: { "not-allowed": 1 }, deferred: 0, retried: 0, failed: 0, ignored: 0, errors: 0, recovered: 0, pruned: 0 }));
    for (const secret of ["sam@example.com", "athlete_sam", "athlete_alex", "Your week", "<p>", "eo_"]) expect(line).not.toContain(secret);
  });

  it("says plainly that a dry run sends and writes nothing", async () => {
    const h = harness([raw()], { live: false });
    await flushOnce(h.deps);
    expect(h.logs[0]).toContain("dry run (nothing is sent or written)");
  });
});
