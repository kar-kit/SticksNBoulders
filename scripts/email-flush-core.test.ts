// @vitest-environment node
import { announceBudget, runEmailFlush, type BudgetNotice, type RealPorts } from "./email-flush-core";
import { runDemo, demoScenarios } from "./email-flush-demo";
import { defaultEmailPrefs } from "../lib/email/prefs";
import type { OutboxStore } from "../lib/email/flusher";

const NOW = new Date("2026-12-13T18:05:00.000Z");

/** A store that records every call, so a test can prove a dry run touched nothing. */
function recordingStore(rows: Array<Record<string, unknown>>) {
  const calls: string[] = [];
  const note = (name: string) => async () => {
    calls.push(name);
  };
  const store: OutboxStore = {
    listDue: async () => {
      calls.push("listDue");
      return rows;
    },
    listStaleSending: async () => {
      calls.push("listStaleSending");
      return [];
    },
    claim: async () => {
      calls.push("claim");
      return true;
    },
    release: note("release"),
    finish: note("finish"),
    countSentSince: async () => 0,
    countAllSentSince: async () => {
      calls.push("countAllSentSince");
      return 0;
    },
    listExpired: async () => {
      calls.push("listExpired");
      return [];
    },
    remove: note("remove"),
  };
  return { store, calls };
}

function ports(rows: Array<Record<string, unknown>> = []) {
  const rec = recordingStore(rows);
  const mailers: string[] = [];
  const real: RealPorts = {
    store: rec.store,
    prefs: async () => defaultEmailPrefs(),
    held: async () => true,
    content: {
      facts: async () => ({ prefKind: "weekly_summary", b2: "always", consentAthleteId: null }),
      build: async () => ({ to: "sam@example.com", subject: "s", html: "h", text: "t", unsubscribe: null }),
    },
    makeMailer: (apiKey) => {
      mailers.push(apiKey);
      return async () => ({ ok: true, id: "x" });
    },
  };
  return { real, calls: rec.calls, mailers };
}

const due = () => ({ $id: `eo_${"1".repeat(30)}`, kind: "weekly_summary", recipient_id: "athlete_sam", subject_id: "w", seq: 1, status: "pending", due_at: new Date(NOW.getTime() - 60_000).toISOString(), attempts: 0 });

const run = async (argv: string[], env: Record<string, string>, p = ports([due()])) => {
  const logs: string[] = [];
  const code = await runEmailFlush({ argv, env, log: (l) => logs.push(l), real: async () => p.real, now: () => NOW });
  return { code, logs, p };
};

describe("--demo", () => {
  it("runs the real engine against a fake mailer, reads no environment and needs no ports", async () => {
    const logs: string[] = [];
    const code = await runEmailFlush({
      argv: ["--demo"],
      env: { EMAIL_NOTIFICATIONS_LIVE: "on", RESEND_API_KEY: "must-not-be-read" },
      log: (l) => logs.push(l),
      real: async () => {
        throw new Error("the demo must not build real ports");
      },
    });
    expect(code).toBe(0);
    expect(logs[0]).toContain("FAKE mailer");
    expect(logs.join("\n")).not.toContain("must-not-be-read");
  });

  it("produces every outcome the rails can, and each scenario ends where it says it should", async () => {
    const lines: string[] = [];
    const { report, sent } = await runDemo((l) => lines.push(l));
    const text = lines.join("\n");
    const expected: Array<[string, RegExp]> = [
      ["weekly summary, ordinary", /-> sent /],
      ["thank-you to a new athlete", /-> sent /],
      ["clips ready, athlete consents", /-> sent /],
      ["clips ready, athlete withheld consent", /-> skipped: no-consent/],
      ["athlete reply, consent unreadable (held: null)", /-> deferred \(attempt counted\)/],
      ["recipient switched weekly summaries off", /-> skipped: opted-out/],
      ["recipient outside the allowlist", /-> skipped: not-allowed/],
      ["weekly summary 13 hours late", /-> skipped: late/],
      ["planned for next year (the audit fixture)", /-> left pending/],
    ];
    for (const [label, outcome] of expected) {
      const line = lines.find((l) => l.includes(label));
      expect(line, label).toBeDefined();
      expect(line, label).toMatch(outcome);
    }
    expect(report).toMatchObject({ sent: 6, deferred: 1, ignored: 1 });
    expect(sent).toHaveLength(6);
    // Every address is undeliverable, every email came from the real templates, and every one carries the one-click headers, the thank-you included.
    for (const email of sent) {
      expect(email.to).toMatch(/@example\.invalid$/);
      expect(email.html.length).toBeGreaterThan(1000);
    }
    expect(sent.filter((e) => !e.headers?.["List-Unsubscribe"] || !e.headers?.["List-Unsubscribe-Post"])).toHaveLength(0);
    expect(text).toContain("Nothing is sent");
  });

  it("has a scenario for every outcome", () => {
    expect(demoScenarios().length).toBeGreaterThanOrEqual(12);
  });
});

describe("a real run with the switch off (the default)", () => {
  it("is a dry run: it reads, and claims, sends, writes and prunes nothing, and builds no mailer", async () => {
    const { code, logs, p } = await run([], {});
    expect(code).toBe(0);
    expect(p.calls).toEqual(["listDue", "listDue"]);
    expect(p.mailers).toEqual([]);
    expect(logs.join("\n")).toContain("dry run (nothing is sent or written)");
    expect(logs.join("\n")).toContain("wouldSend=1");
    expect(logs.join("\n")).toContain("EMAIL_NOTIFICATIONS_LIVE=off");
  });

  it.each(["true", "ON", "1", "yes", " on", ""])("treats %j as off", async (value) => {
    const { p } = await run([], { EMAIL_NOTIFICATIONS_LIVE: value, RESEND_API_KEY: "k".repeat(20) });
    expect(p.calls).toEqual(["listDue", "listDue"]);
    expect(p.mailers).toEqual([]);
  });

  it("notes an undeclared consent gate, and still does nothing", async () => {
    const { logs } = await run([], {});
    expect(logs.join("\n")).toContain("HEALTH_CONSENT_GATE is not set");
  });

  it("refuses an unknown argument", async () => {
    const { code, p } = await run(["--yes"], {});
    expect(code).toBe(2);
    expect(p.calls).toEqual([]);
  });
});

describe("a real run with the switch on refuses to start unless everything is declared", () => {
  const LIVE = { EMAIL_NOTIFICATIONS_LIVE: "on" };
  const KEYS = { EMAIL_UNSUBSCRIBE_KEYS: `1:${"u".repeat(40)}` };
  const FULL = { ...LIVE, ...KEYS, RESEND_API_KEY: "r".repeat(30), HEALTH_CONSENT_GATE: "on", EMAIL_NOTIFICATIONS_ALLOWLIST: "athlete_sam", EMAIL_DAILY_BUDGET: "100" };

  it("names the missing variable and touches nothing", async () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{ ...FULL, RESEND_API_KEY: "" }, "RESEND_API_KEY"],
      [{ ...FULL, RESEND_API_KEY: "has space" }, "RESEND_API_KEY"],
      [{ ...LIVE, RESEND_API_KEY: "r".repeat(30), HEALTH_CONSENT_GATE: "on" }, "EMAIL_UNSUBSCRIBE_KEYS"],
      [{ ...FULL, HEALTH_CONSENT_GATE: "" }, "HEALTH_CONSENT_GATE"],
    ];
    for (const [env, name] of cases) {
      const { code, logs, p } = await run([], env);
      expect(code, name).toBe(2);
      expect(logs.join("\n")).toContain(name);
      expect(p.calls, name).toEqual([]);
    }
  });

  // Mackey F3: who it may send to is chosen on purpose. Empty or unset used to mean everyone, so a lost line widened to every account.
  it.each([[undefined], [""], ["   "], [","], ["not valid,also bad"]])("refuses to start live with the allowlist %j, naming it, and touches nothing", async (value) => {
    const env: Record<string, string> = { ...FULL };
    if (value === undefined) delete env.EMAIL_NOTIFICATIONS_ALLOWLIST;
    else env.EMAIL_NOTIFICATIONS_ALLOWLIST = value;
    const { code, logs, p } = await run([], env);
    expect(code).toBe(2);
    expect(logs.join("\n")).toContain("EMAIL_NOTIFICATIONS_ALLOWLIST");
    expect(p.calls).toEqual([]);
    expect(p.mailers).toEqual([]);
    if (value) expect(logs.join("\n")).not.toContain(value);
  });

  it("starts live for a list of ids, and for the deliberate *", async () => {
    for (const value of ["athlete_sam", "athlete_sam, coach_ruairi", " * "]) {
      const { code, p } = await run([], { ...FULL, EMAIL_NOTIFICATIONS_ALLOWLIST: value });
      expect(code, value).toBe(0);
      expect(p.calls, value).toContain("claim");
    }
  });

  it("`*` sends to everyone eligible and a list sends only to its ids", async () => {
    const star = await run([], { ...FULL, EMAIL_NOTIFICATIONS_ALLOWLIST: "*" });
    expect(star.p.calls).toContain("claim");
    const other = await run([], { ...FULL, EMAIL_NOTIFICATIONS_ALLOWLIST: "athlete_someone_else" });
    expect(other.p.calls).not.toContain("claim");
  });

  it("a dry run is unchanged: an empty or missing allowlist still reads as everyone, and nothing is refused", async () => {
    for (const env of [{}, { EMAIL_NOTIFICATIONS_ALLOWLIST: "" }, { EMAIL_NOTIFICATIONS_ALLOWLIST: "*" }] as Array<Record<string, string>>) {
      const { code, logs, p } = await run([], env);
      expect(code).toBe(0);
      expect(p.calls).toEqual(["listDue", "listDue"]);
      expect(logs.join("\n")).toContain("everyone eligible");
    }
  });

  it("refuses live with HEALTH_CONSENT_GATE=off unless EMAIL_ACK_GATE_OFF=yes, and says why", async () => {
    for (const ack of [undefined, "", "true", "YES", "no", "1"]) {
      const env: Record<string, string> = { ...FULL, HEALTH_CONSENT_GATE: "off" };
      if (ack !== undefined) env.EMAIL_ACK_GATE_OFF = ack;
      const { code, logs, p } = await run([], env);
      expect(code, String(ack)).toBe(2);
      expect(logs.join("\n")).toContain("EMAIL_ACK_GATE_OFF");
      expect(p.calls, String(ack)).toEqual([]);
    }
  });

  it("starts live with the gate off once the second word is given", async () => {
    const { code, p } = await run([], { ...FULL, HEALTH_CONSENT_GATE: "off", EMAIL_ACK_GATE_OFF: "yes" });
    expect(code).toBe(0);
    expect(p.calls).toContain("claim");
  });

  it("does not ask for the acknowledgement when the gate is on, or in a dry run with the gate off", async () => {
    expect((await run([], FULL)).code).toBe(0);
    expect((await run([], { HEALTH_CONSENT_GATE: "off" })).code).toBe(0);
  });

  // The send budget: the provider's daily quota is shared with every other email the team sends, so live must say how many it may use.
  it.each([[undefined], [""], ["0"], ["-5"], ["1.5"], ["100/day"], ["unlimited"], ["1e3"], [" "]])("refuses to start live with EMAIL_DAILY_BUDGET %j, naming it, and touches nothing", async (value) => {
    const env: Record<string, string> = { ...FULL };
    if (value === undefined) delete env.EMAIL_DAILY_BUDGET;
    else env.EMAIL_DAILY_BUDGET = value;
    const { code, logs, p } = await run([], env);
    expect(code).toBe(2);
    expect(logs.join("\n")).toContain("EMAIL_DAILY_BUDGET");
    expect(p.calls).toEqual([]);
    expect(p.mailers).toEqual([]);
  });

  it("starts live with a whole-number budget, reads today's count once, and reports the budget in the summary", async () => {
    const { code, logs, p } = await run([], { ...FULL, EMAIL_DAILY_BUDGET: " 250 " });
    expect(code).toBe(0);
    expect(p.calls.filter((c) => c === "countAllSentSince")).toHaveLength(1);
    expect(logs.join("\n")).toContain("daily budget=250 pace=5/s");
    expect(logs.join("\n")).toContain("budget=1/250");
  });

  it("a dry run needs no budget, and applies one when it is given", async () => {
    const none = await run([], {});
    expect(none.code).toBe(0);
    expect(none.p.calls).not.toContain("countAllSentSince");
    expect(none.logs.join("\n")).toContain("daily budget=none");
    const some = await run([], { EMAIL_DAILY_BUDGET: "7" });
    expect(some.p.calls).toContain("countAllSentSince");
    expect(some.logs.join("\n")).toContain("budget=1/7");
  });

  it("refuses a malformed key list without echoing it", async () => {
    const { code, logs } = await run([], { ...FULL, EMAIL_UNSUBSCRIBE_KEYS: "1:short" });
    expect(code).toBe(2);
    expect(logs.join("\n")).not.toContain("short");
  });

  it("never prints a secret or an address, only names", async () => {
    const { logs } = await run([], FULL);
    const text = logs.join("\n");
    for (const secret of ["r".repeat(30), "u".repeat(40), "sam@example.com", "athlete_sam"]) expect(text).not.toContain(secret);
  });

  it("goes live when everything is declared: claims, sends through the mailer it built, records", async () => {
    const { code, p } = await run([], FULL);
    expect(code).toBe(0);
    expect(p.mailers).toEqual(["r".repeat(30)]);
    expect(p.calls).toContain("claim");
    expect(p.calls).toContain("finish");
  });

  it("applies the allowlist from the environment (again, from the list)", async () => {
    const { p } = await run([], { ...FULL, EMAIL_NOTIFICATIONS_ALLOWLIST: "athlete_someone_else" });
    expect(p.calls).not.toContain("claim");
    expect(p.calls).toContain("finish");
  });

  it("accepts an explicit off for the consent gate, as the live Functions would say if the gate were off, once acknowledged", async () => {
    const { code } = await run([], { ...FULL, HEALTH_CONSENT_GATE: "off", EMAIL_ACK_GATE_OFF: "yes" });
    expect(code).toBe(0);
  });
});

const LIVE_ENV = { EMAIL_NOTIFICATIONS_LIVE: "on", EMAIL_NOTIFICATIONS_ALLOWLIST: "*", EMAIL_DAILY_BUDGET: "100", EMAIL_UNSUBSCRIBE_KEYS: `1:${"u".repeat(40)}`, RESEND_API_KEY: "r".repeat(30), HEALTH_CONSENT_GATE: "on" };

describe("a content port that throws", () => {
  it("is never sent or burned: the row goes back five minutes with its attempts untouched, and the run exits 1", async () => {
    const p = ports([due()]);
    p.real.content = {
      async facts() {
        throw new Error("boom");
      },
      async build() {
        throw new Error("boom");
      },
    };
    const finishes: unknown[] = [];
    p.real.store.finish = async (_row, outcome) => {
      p.calls.push("finish");
      finishes.push(outcome);
    };
    const { code, logs } = await run([], LIVE_ENV, p);
    expect(code).toBe(1);
    expect(p.calls).not.toContain("claim");
    expect(finishes).toEqual([expect.objectContaining({ to: "retry", attempts: 0 })]);
    expect(logs.join("\n")).toContain("errors=1");
    expect(logs.join("\n")).not.toContain("boom");
  });
});

describe("exit code", () => {
  it("is 0 for a clean live run and for a dry run", async () => {
    expect((await run([], LIVE_ENV)).code).toBe(0);
    expect((await run([], {})).code).toBe(0);
  });

  it("is 1 when a send is unconfirmed (the provider answered 409 invalid_idempotent_request), and the row is never retried", async () => {
    const p = ports([due()]);
    p.real.makeMailer = () => async () => ({ ok: false, error: "http-409", detail: "invalid_idempotent_request" });
    const finishes: unknown[] = [];
    p.real.store.finish = async (_row, outcome) => {
      finishes.push(outcome);
    };
    const { code, logs } = await run([], LIVE_ENV, p);
    expect(code).toBe(1);
    expect(finishes).toEqual([expect.objectContaining({ to: "skipped", reason: "sent-unconfirmed" })]);
    expect(logs.join("\n")).toContain("unconfirmed=1");
  });

  it("is 1 when a row fails for good (the fifth definitive refusal)", async () => {
    const row = { ...due(), attempts: 4 };
    const p = ports([row]);
    p.real.makeMailer = () => async () => ({ ok: false, error: "http-422" });
    const { code, logs } = await run([], LIVE_ENV, p);
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("failed=1");
  });

  it("is 0 for a retry that will heal itself: an ambiguous failure is not an alert on its own", async () => {
    const p = ports([due()]);
    p.real.makeMailer = () => async () => ({ ok: false, error: "timeout" });
    const { code, logs } = await run([], LIVE_ENV, p);
    expect(code).toBe(0);
    expect(logs.join("\n")).toContain("retried=1");
  });
});

describe("--heartbeat", () => {
  const dueAgo = (minutes: number) => ({ ...due(), due_at: new Date(NOW.getTime() - minutes * 60_000).toISOString() });

  it("does nothing and exits 0 while the live switch is off", async () => {
    const p = ports([dueAgo(120)]);
    const { code } = await run(["--heartbeat"], {}, p);
    expect(code).toBe(0);
    expect(p.calls).toEqual([]);
  });

  it("exits 0 when nothing is due", async () => {
    const { code, logs } = await run(["--heartbeat"], LIVE_ENV, ports([]));
    expect(code).toBe(0);
    expect(logs.join("\n")).toContain("nothing due");
  });

  it("exits 0 for a row that has waited less than fifteen minutes", async () => {
    const { code } = await run(["--heartbeat"], LIVE_ENV, ports([dueAgo(14)]));
    expect(code).toBe(0);
  });

  it("exits 1 for a row that has waited more than fifteen minutes", async () => {
    const { code, logs } = await run(["--heartbeat"], LIVE_ENV, ports([dueAgo(16)]));
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("STALE");
  });

  it("is read-only: it claims, sends and writes nothing, builds no mailer and logs no address or id", async () => {
    const p = ports([dueAgo(60)]);
    const { logs } = await run(["--heartbeat"], LIVE_ENV, p);
    expect(p.calls).toEqual(["listDue"]);
    expect(p.mailers).toEqual([]);
    const text = logs.join("\n");
    for (const secret of ["sam@example.com", "athlete_sam", "r".repeat(30), "u".repeat(40)]) expect(text).not.toContain(secret);
  });

  it("refuses an unknown argument next to it", async () => {
    expect((await run(["--heartbeat", "--nope"], LIVE_ENV)).code).toBe(2);
  });
});

describe("the once-a-day budget line", () => {
  const ENV = { ...LIVE_ENV, EMAIL_DAILY_BUDGET: "1" };
  // A budget of 1 leaves the weekly summary nothing (its reserve is the whole of it), so every due weekly row is deferred.
  const fakeNotice = (over: Partial<BudgetNotice> = {}) => {
    const markers = new Set<string>();
    const sent: string[] = [];
    const notice: BudgetNotice = {
      notify: async (m) => void sent.push(m),
      has: async (n) => markers.has(n),
      mark: async (n) => void markers.add(n),
      unmark: async (n) => void markers.delete(n),
      ...over,
    };
    return { notice, markers, sent };
  };
  const go = async (env: Record<string, string>, notice: BudgetNotice | null, now: Date, rows = [due()]) => {
    const p = ports(rows);
    p.real.budgetNotice = notice;
    const logs: string[] = [];
    const code = await runEmailFlush({ argv: [], env, log: (l) => logs.push(l), real: async () => p.real, now: () => now });
    return { code, logs: logs.join("\n"), p };
  };

  it("sends one line the first time a live run defers a row for budget, and the exit stays 0", async () => {
    const { notice, markers, sent } = fakeNotice();
    const { code, logs } = await go(ENV, notice, NOW);
    expect(code).toBe(0);
    expect(logs).toContain("budgetDeferred=1");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("daily budget of 1 is spent");
    expect(sent[0]).toContain("1 email(s) wait for 00:00 UTC");
    expect([...markers]).toEqual(["budget-notice-2026-12-13"]);
  });

  it("sends nothing more that UTC date, however many runs defer, and again on the next date", async () => {
    const { notice, sent } = fakeNotice();
    for (const at of ["2026-12-13T18:05:00.000Z", "2026-12-13T18:06:00.000Z", "2026-12-13T23:59:59.999Z"]) await go(ENV, notice, new Date(at));
    expect(sent).toHaveLength(1);
    await go(ENV, notice, new Date("2026-12-14T00:00:00.000Z"));
    expect(sent).toHaveLength(2);
    await go(ENV, notice, new Date("2026-12-14T09:00:00.000Z"));
    expect(sent).toHaveLength(2);
  });

  it("holds the marker before it sends, so two runs cannot both send", async () => {
    const order: string[] = [];
    const { notice } = fakeNotice({
      mark: async () => void order.push("mark"),
      notify: async () => void order.push("notify"),
    });
    await go(ENV, notice, NOW);
    expect(order).toEqual(["mark", "notify"]);
  });

  it("if sending fails it takes the marker back and tries again next run, and still exits 0", async () => {
    let fail = true;
    const { notice, markers, sent } = fakeNotice({
      notify: async (m) => {
        if (fail) throw new Error("telegram down");
        sent.push(m);
      },
    });
    const first = await go(ENV, notice, NOW);
    expect(first.code).toBe(0);
    expect(first.logs).toContain("budget notice failed");
    expect(markers.size).toBe(0);
    fail = false;
    await go(ENV, notice, new Date(NOW.getTime() + 60_000));
    expect(sent).toHaveLength(1);
    expect(markers.size).toBe(1);
  });

  it("sends nothing and exits 0 when the state directory cannot be used or there is none", async () => {
    const broken = fakeNotice({ has: async () => { throw new Error("EACCES"); } });
    const a = await go(ENV, broken.notice, NOW);
    expect(a.code).toBe(0);
    expect(broken.sent).toEqual([]);
    expect(a.logs).toContain("state directory is not usable");
    const none = await go(ENV, null, NOW);
    expect(none.code).toBe(0);
    expect(none.logs).toContain("no state directory");
  });

  it("is silent when nothing was deferred, and in a dry run", async () => {
    const quiet = fakeNotice();
    await go({ ...LIVE_ENV, EMAIL_DAILY_BUDGET: "100" }, quiet.notice, NOW);
    expect(quiet.sent).toEqual([]);
    const dry = fakeNotice();
    await go({ EMAIL_DAILY_BUDGET: "1" }, dry.notice, NOW);
    expect(dry.sent).toEqual([]);
    expect(dry.markers.size).toBe(0);
  });

  it("carries counts only: no address, no user id, no row id, no key", async () => {
    const { notice, sent } = fakeNotice();
    await go(ENV, notice, NOW);
    for (const secret of ["sam@example.com", "athlete_sam", "eo_", "r".repeat(30), "u".repeat(40)]) expect(sent.join("\n")).not.toContain(secret);
  });

  it("is a function of the report alone: nothing deferred, nothing said", async () => {
    const { notice, sent } = fakeNotice();
    const empty = { budgetDeferred: 0, budgetDaily: 10 } as never;
    await announceBudget(empty, NOW, notice, () => {});
    expect(sent).toEqual([]);
  });
});
