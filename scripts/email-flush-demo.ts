import { flushOnce, outboxRowOf, type ContentPort, type FlushDeps, type FlushReport, type OutboxStore, type Finish, type OutboxRow } from "../lib/email/flusher";
import { b2Rule, type ThreadVariant } from "../lib/email/consent-policy";
import { defaultEmailPrefs, mergeEmailPrefs, type EmailPrefs, type PrefKind, type PrefTarget } from "../lib/email/prefs";
import { DAILY_CAP, type OutboxKind } from "../lib/email/outbox";
import { parseAllowlist } from "../lib/email/rails";
import { SITE_URL } from "../lib/marketing/config";
import { findTemplate } from "../lib/marketing/email/registry";
import type { OutgoingEmail } from "../lib/marketing/email/send";

/**
 * The flusher's demo (`npm run email:flush -- --demo`).
 *
 * It runs the REAL engine, the REAL B2 policy and the REAL templates against
 * an in-memory outbox of made-up rows and a FAKE mailer that only records what
 * it was handed. It reads no environment, opens no network connection, talks
 * to no Appwrite and no Resend, and sends nothing. Its purpose is to let
 * somebody see every outcome the rails produce before anything is switched on.
 *
 * Every address is on `.invalid`, which cannot be delivered to.
 */

const NOW = new Date("2026-12-13T18:05:00.000Z");
const MIN = 60_000;
const at = (offset: number) => new Date(NOW.getTime() + offset).toISOString();

const TEMPLATE_FOR: Record<OutboxKind, string> = {
  access_redeemed: "coach-athlete-joined",
  welcome: "athlete-welcome",
  program_updated: "program-updated",
  workout_completed: "workout-completed",
  weekly_summary: "weekly-summary",
  clips_ready: "clips-ready",
  thread: "coach-commented",
};
const PREF_FOR: Record<OutboxKind, PrefKind | null> = {
  access_redeemed: "access_redeemed",
  welcome: null,
  program_updated: "program_updated",
  workout_completed: "workout_completed",
  weekly_summary: "weekly_summary",
  clips_ready: "clips_ready",
  thread: "comment",
};
// The thank-you has no switch, but it carries the one-click header for "all" (the privacy page: every email has one).
const TARGET_FOR: Record<OutboxKind, PrefTarget | null> = { ...PREF_FOR, welcome: "all" };

interface Scenario {
  label: string;
  row: Record<string, unknown>;
  expect: string;
}

let n = 0;
const row = (over: Record<string, unknown>): Record<string, unknown> => ({
  $id: `eo_${String(++n).padStart(30, "0")}`,
  kind: "weekly_summary",
  recipient_id: "demo_athlete_1",
  subject_id: "2026-12-07",
  seq: 1,
  status: "pending",
  due_at: at(-MIN),
  attempts: 0,
  ...over,
});

/** Who consents, who has switched what off, who is outside the allowlist. */
export const DEMO_ALLOWLIST = "demo_athlete_1,demo_athlete_2,demo_athlete_3,demo_coach_1,demo_coach_2,demo_coach_3";
const OPTED_OUT = "demo_athlete_2";
const CONSENT: Record<string, boolean | null> = { demo_athlete_1: true, demo_athlete_2: true, demo_athlete_3: false, demo_athlete_4: null, demo_athlete_5: true };

export function demoScenarios(): Scenario[] {
  return [
    { label: "weekly summary, ordinary", row: row({}), expect: "sent" },
    { label: "thank-you to a new athlete", row: row({ kind: "welcome", subject_id: "demo_athlete_1" }), expect: "sent, one-click unsubscribe for all" },
    { label: "program changed", row: row({ kind: "program_updated", subject_id: "prog_1" }), expect: "sent" },
    { label: "athlete joined, to a coach", row: row({ kind: "access_redeemed", recipient_id: "demo_coach_1", subject_id: "code_1" }), expect: "sent" },
    { label: "session finished, athlete consents", row: row({ kind: "workout_completed", recipient_id: "demo_coach_1", subject_id: "session_1" }), expect: "sent with the clip line" },
    { label: "clips ready, athlete consents", row: row({ kind: "clips_ready", recipient_id: "demo_coach_1", subject_id: "session_1" }), expect: "sent" },
    { label: "clips ready, athlete withheld consent", row: row({ kind: "clips_ready", recipient_id: "demo_coach_2", subject_id: "session_9" }), expect: "skipped: no-consent" },
    { label: "athlete reply, consent unreadable (held: null)", row: row({ kind: "thread", recipient_id: "demo_coach_3", subject_id: "set_4" }), expect: "deferred, not sent" },
    { label: "recipient switched weekly summaries off", row: row({ recipient_id: OPTED_OUT, subject_id: "2026-12-07" }), expect: "skipped: opted-out" },
    { label: "recipient outside the allowlist", row: row({ recipient_id: "demo_athlete_9" }), expect: "skipped: not-allowed" },
    { label: "weekly summary 13 hours late", row: row({ recipient_id: "demo_athlete_3", due_at: at(-13 * 60 * MIN) }), expect: "skipped: late" },
    { label: "planned for next year (the audit fixture)", row: row({ due_at: at(365 * 24 * 60 * MIN), subject_id: "audit" }), expect: "left alone" },
  ];
}

class MemoryStore implements OutboxStore {
  constructor(readonly rows: Array<Record<string, unknown>>) {}
  async listDue(_now?: Date, _limit?: number, kinds?: readonly string[]) {
    return this.rows.filter((r) => r.status === "pending" && (!kinds || kinds.includes(String(r.kind))));
  }
  async listStaleSending() {
    return [];
  }
  async claim(r: OutboxRow) {
    const stored = this.rows.find((x) => x.$id === r.id);
    if (!stored || stored.status !== "pending") return false;
    stored.status = "sending";
    return true;
  }
  async release() {}
  async finish(r: OutboxRow, outcome: Finish) {
    const stored = this.rows.find((x) => x.$id === r.id);
    if (!stored) return;
    if (outcome.to === "sent") Object.assign(stored, { status: "sent", provider_id: "demo" });
    else if (outcome.to === "skipped") Object.assign(stored, { status: "skipped", skip_reason: outcome.reason });
    else if (outcome.to === "failed") Object.assign(stored, { status: "failed" });
    else Object.assign(stored, { status: "pending", attempts: outcome.attempts, due_at: outcome.dueAt.toISOString() });
  }
  async countSentSince() {
    return 0;
  }
  async countAllSentSince() {
    return this.rows.filter((r) => r.status === "sent").length;
  }
  async listExpired() {
    return [];
  }
  async remove() {}
}

/** Renders each kind from its template's first sample: the real subject, page and text, fake data. */
function demoContent(): ContentPort {
  return {
    async facts(r) {
      const variant: ThreadVariant = "athlete-reply";
      const athlete = r.recipientId.startsWith("demo_coach") ? `demo_athlete_${r.recipientId.slice(-1) === "2" ? 3 : r.recipientId.slice(-1) === "3" ? 4 : 1}` : r.recipientId;
      return { prefKind: r.kind === "thread" ? "thread_reply" : PREF_FOR[r.kind], b2: b2Rule(r.kind, r.kind === "thread" ? variant : undefined), consentAthleteId: athlete };
    },
    async build(r, cleared) {
      const template = findTemplate(TEMPLATE_FOR[r.kind]);
      if (!template) return { skip: "no-content" };
      const rendered = template.render(template.samples[0].data, { assetDir: `${SITE_URL}/email`, appUrl: SITE_URL });
      void cleared;
      return { to: `${r.recipientId.replace(/_/g, "-")}@example.invalid`, subject: rendered.subject, html: rendered.html, text: rendered.text, unsubscribe: r.kind === "thread" ? "thread_reply" : TARGET_FOR[r.kind] };
    },
  };
}

export interface DemoResult {
  report: FlushReport;
  lines: string[];
  sent: OutgoingEmail[];
}

export async function runDemo(log: (line: string) => void): Promise<DemoResult> {
  n = 0;
  const scenarios = demoScenarios();
  const rows = scenarios.map((s) => s.row);
  const store = new MemoryStore(rows);
  const sent: OutgoingEmail[] = [];
  const prefsFor = (id: string): EmailPrefs => (id === OPTED_OUT ? mergeEmailPrefs(defaultEmailPrefs(), { kinds: { weekly_summary: false } }) : defaultEmailPrefs());
  const lines: string[] = [];
  const out = (line: string) => {
    lines.push(line);
    log(line);
  };
  out("DEMO: in-memory outbox, FAKE mailer, no network, no Appwrite, no Resend. Nothing is sent.");
  out(`DEMO: consent gate ON; allowlist is a fixed demo list; daily cap ${DAILY_CAP}; times are fixed at 2026-12-13 18:05 UTC.`);
  const deps: FlushDeps = {
    store,
    prefs: async (id) => prefsFor(id),
    consent: { gate: "on", held: async (id) => (id in CONSENT ? CONSENT[id] : null) },
    content: demoContent(),
    mailer: async (email) => {
      sent.push(email);
      return { ok: true, id: "demo" };
    },
    live: true,
    allowlist: parseAllowlist(DEMO_ALLOWLIST),
    unsubscribe: { keys: [{ kid: "demo", secret: "d".repeat(40) }], siteUrl: SITE_URL },
    now: () => NOW,
    log: out,
  };
  const report = await flushOnce(deps);
  out("");
  for (const s of scenarios) {
    const stored = outboxRowOf(s.row as Record<string, unknown>);
    const status = String(s.row.status);
    const reason = s.row.skip_reason ? `: ${String(s.row.skip_reason)}` : "";
    const outcome = status === "pending" && stored && Number(s.row.attempts) > 0 ? "deferred (attempt counted)" : status === "pending" ? "left pending" : `${status}${reason}`;
    out(`  ${s.label.padEnd(52)} -> ${outcome.padEnd(30)} (expected: ${s.expect})`);
  }
  out("");
  out(`DEMO: the fake mailer was handed ${sent.length} email(s); ${sent.filter((e) => e.headers?.["List-Unsubscribe"]).length} carry a one-click unsubscribe header.`);
  return { report, lines, sent };
}
