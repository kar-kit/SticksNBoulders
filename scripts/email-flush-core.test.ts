// @vitest-environment node
import { runEmailFlush, type RealPorts } from "./email-flush-core";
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
    expect(p.calls).toEqual(["listDue"]);
    expect(p.mailers).toEqual([]);
    expect(logs.join("\n")).toContain("dry run (nothing is sent or written)");
    expect(logs.join("\n")).toContain("wouldSend=1");
    expect(logs.join("\n")).toContain("EMAIL_NOTIFICATIONS_LIVE=off");
  });

  it.each(["true", "ON", "1", "yes", " on", ""])("treats %j as off", async (value) => {
    const { p } = await run([], { EMAIL_NOTIFICATIONS_LIVE: value, RESEND_API_KEY: "k".repeat(20) });
    expect(p.calls).toEqual(["listDue"]);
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
  const FULL = { ...LIVE, ...KEYS, RESEND_API_KEY: "r".repeat(30), HEALTH_CONSENT_GATE: "on" };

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

  it("applies the allowlist from the environment", async () => {
    const { p } = await run([], { ...FULL, EMAIL_NOTIFICATIONS_ALLOWLIST: "athlete_someone_else" });
    expect(p.calls).not.toContain("claim");
    expect(p.calls).toContain("finish");
  });

  it("accepts an explicit off for the consent gate, as the live Functions would say if the gate were off", async () => {
    const { code } = await run([], { ...FULL, HEALTH_CONSENT_GATE: "off" });
    expect(code).toBe(0);
  });
});

describe("a content port that throws", () => {
  it("leaves the row pending rather than sent or burned", async () => {
    const p = ports([due()]);
    p.real.content = {
      async facts() {
        throw new Error("boom");
      },
      async build() {
        throw new Error("boom");
      },
    };
    const { logs } = await run([], { EMAIL_NOTIFICATIONS_LIVE: "on", EMAIL_UNSUBSCRIBE_KEYS: `1:${"u".repeat(40)}`, RESEND_API_KEY: "r".repeat(30), HEALTH_CONSENT_GATE: "on" }, p);
    expect(p.calls).not.toContain("claim");
    expect(p.calls).not.toContain("finish");
    expect(logs.join("\n")).toContain("errors=1");
  });
});
