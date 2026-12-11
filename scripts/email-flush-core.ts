import { EMAIL_DAILY_BUDGET_ENV, SENDS_PER_SECOND, createPacer, parseDailyBudget } from "../lib/email/budget";
import { flushOnce, outboxRowOf, type ConsentPort, type FlushReport, type ContentPort, type OutboxStore } from "../lib/email/flusher";
import { gateSettingFrom } from "../lib/email/consent-policy";
import type { EmailPrefs } from "../lib/email/prefs";
import { ACK_GATE_OFF_ENV, LIVE_ENV, allowlistFrom, describeAllowlist, gateOffNeedsAck, isLive, liveAllowlistProblem, type Env } from "../lib/email/rails";
import { UNSUBSCRIBE_KEYS_ENV, parseUnsubscribeKeys, type UnsubscribeKey } from "../lib/email/unsubscribe-token";
import { SITE_URL } from "../lib/marketing/config";
import type { Mailer } from "../lib/marketing/email/send";
import { runDemo } from "./email-flush-demo";

/**
 * `npm run email:flush`, the flusher's entry point (docs/email-notifications.md,
 * "Going live"). The logic is here so a test can run it without Appwrite;
 * scripts/email-flush.mts wires the real ports.
 *
 *   npm run email:flush -- --demo   in-memory outbox, FAKE mailer, no env read, nothing sent
 *   npm run email:flush             a read-only dry run unless EMAIL_NOTIFICATIONS_LIVE=on
 *
 * It sends nothing unless EMAIL_NOTIFICATIONS_LIVE is exactly "on". When it is
 * on, it refuses to start unless everything a send needs is declared, and says
 * which variable is missing by NAME (never a value):
 *
 *   RESEND_API_KEY            the send key
 *   EMAIL_UNSUBSCRIBE_KEYS    the unsubscribe signing keys
 *   HEALTH_CONSENT_GATE       "on" or "off": the SAME value the live Functions run
 *                             with. Production runs it on. Left out, the gated emails
 *                             (clips ready, athlete reply) are held back, never sent.
 *
 * A row whose content port throws is put back five minutes with its attempts untouched (never sent, never burned), and
 * ages out as `late`.
 */

/**
 * Once a UTC day, when the daily budget first defers a row, Joey hears about it on Telegram (exit stays 0: a spent budget is not a
 * failure). `has`, `mark` and `unmark` are a per-date marker in the unit's state directory; `notify` sends one line through the
 * forge notifier. Both are injected: this file reads no file and starts no process.
 */
export interface BudgetNotice {
  notify(message: string): Promise<void>;
  has(name: string): Promise<boolean>;
  mark(name: string): Promise<void>;
  unmark(name: string): Promise<void>;
}

export interface RealPorts {
  store: OutboxStore;
  prefs: (userId: string) => Promise<EmailPrefs>;
  held: (athleteId: string) => Promise<boolean | null>;
  content: ContentPort;
  makeMailer: (apiKey: string) => Mailer;
  /** Null when there is no state directory to remember the day in: then no notice is sent, since it could not be throttled. */
  budgetNotice?: BudgetNotice | null;
}

export interface RunOptions {
  argv: readonly string[];
  env: Env;
  log: (line: string) => void;
  real: () => Promise<RealPorts>;
  now?: () => Date;
  /** Awaited before each request to the provider. Default: the real 5-a-second pacer. Tests pass an instant one. */
  pace?: () => Promise<void>;
}

const API_KEY = "RESEND_API_KEY";
const isKeyShaped = (value: string | undefined) => !!value && value.trim() !== "" && !/\s/.test(value);

/** The heartbeat alerts when the oldest due row has waited this long while the flusher is live. */
export const HEARTBEAT_STALE_MS = 15 * 60_000;

/**
 * Exit code: 0 ran and everything went as planned, 1 ran but something needs a person (a port threw, a row failed for good, a
 * send is unconfirmed: the provider saw our idempotency key with a different payload, or the provider's daily quota ran out before
 * our own budget did), 2 refused to start. Rows the budget had no room for are NOT a failure: they wait for midnight UTC. The flush unit's
 * `OnFailure=` turns 1 and 2 into a Telegram line. 75 (another run holds the lock) is the unit's business and is a success.
 */
export async function runEmailFlush(options: RunOptions): Promise<number> {
  const { argv, env, log } = options;
  if (argv.includes("--demo")) {
    await runDemo(log);
    return 0;
  }
  const unknown = argv.filter((a) => a !== "--dry-run" && a !== "--heartbeat");
  if (unknown.length > 0) {
    log(`email-flush: unknown argument(s). Use --demo, --heartbeat, or none.`);
    return 2;
  }
  if (argv.includes("--heartbeat")) return runHeartbeat(options);

  const live = isLive(env);
  const allowlist = allowlistFrom(env);
  const gate = gateSettingFrom(env);
  const budget = parseDailyBudget(env[EMAIL_DAILY_BUDGET_ENV]);

  let keys: UnsubscribeKey[] = [];
  try {
    keys = parseUnsubscribeKeys(env[UNSUBSCRIBE_KEYS_ENV]);
  } catch {
    log(`email-flush: ${UNSUBSCRIBE_KEYS_ENV} is malformed`);
    if (live) return 2;
  }

  if (live) {
    const missing: string[] = [];
    if (!isKeyShaped(env[API_KEY])) missing.push(API_KEY);
    if (keys.length === 0) missing.push(UNSUBSCRIBE_KEYS_ENV);
    if (gate === "unset") missing.push("HEALTH_CONSENT_GATE (set it to on or off, the same as the live Functions)");
    // Who it may send to is a choice made on purpose (Mackey F3): a list of ids, or `*`. Empty or unset no longer means everyone.
    const allowlistProblem = liveAllowlistProblem(env);
    if (allowlistProblem) missing.push(allowlistProblem);
    // And how many it may send in a day: the provider's own daily quota is shared with every other email the team sends.
    if (budget === null) missing.push(`${EMAIL_DAILY_BUDGET_ENV} (a whole number of emails per UTC day, set below the provider's daily quota)`);
    if (missing.length > 0) {
      log(`email-flush: ${LIVE_ENV}=on but refusing to start. Missing: ${missing.join(", ")}`);
      return 2;
    }
    // A gate declared off while production runs it on would send gated emails to athletes who withheld consent. Say so twice.
    if (gateOffNeedsAck(gate, env)) {
      log(`email-flush: ${LIVE_ENV}=on but HEALTH_CONSENT_GATE=off, and ${ACK_GATE_OFF_ENV} is not yes. Refusing to start. Set the gate to match the live Functions, or ${ACK_GATE_OFF_ENV}=yes if it really is off there.`);
      return 2;
    }
  } else if (gate === "unset") {
    log("email-flush: note: HEALTH_CONSENT_GATE is not set, so gated emails would be held back");
  }

  log(`email-flush: ${LIVE_ENV}=${live ? "on" : "off"} consent gate=${gate} allowlist=${describeAllowlist(allowlist)} daily budget=${budget === null ? "none" : budget} pace=${SENDS_PER_SECOND}/s`);

  const ports = await options.real();
  const consent: ConsentPort = { gate, held: ports.held };
  const report = await flushOnce({
    store: ports.store,
    prefs: ports.prefs,
    consent,
    content: ports.content,
    mailer: live ? ports.makeMailer((env[API_KEY] as string).trim()) : null,
    live,
    allowlist,
    unsubscribe: keys.length > 0 ? { keys, siteUrl: SITE_URL } : null,
    now: options.now ?? (() => new Date()),
    log,
    budget: budget === null ? null : { daily: budget },
    pace: options.pace ?? createPacer({ perSecond: SENDS_PER_SECOND, now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }),
  });
  if (live) await announceBudget(report, (options.now ?? (() => new Date()))(), ports.budgetNotice ?? null, log);
  return report.errors > 0 || report.failed > 0 || report.unconfirmed > 0 || report.quota > 0 ? 1 : 0;
}

/**
 * The once-a-day budget line. Fires when a live run deferred a row for want of budget and no notice has been sent for this UTC date.
 * The marker is written BEFORE the message, so a slow or repeated run cannot send two; if sending fails the marker is removed and the
 * next run (a minute on) tries again. Never throws, never changes the exit code, and the message holds counts only.
 */
export async function announceBudget(report: FlushReport, now: Date, notice: BudgetNotice | null, log: (line: string) => void): Promise<void> {
  if (report.budgetDeferred === 0) return;
  if (!notice) {
    log("email-flush: budget notice not sent (no state directory to remember the day in)");
    return;
  }
  const name = `budget-notice-${now.toISOString().slice(0, 10)}`;
  try {
    if (await notice.has(name)) return;
    await notice.mark(name);
  } catch {
    log("email-flush: budget notice not sent (the state directory is not usable)");
    return;
  }
  const message = `SNB email: the daily budget of ${report.budgetDaily} is spent. ${report.budgetDeferred} email(s) wait for 00:00 UTC; nothing is lost. See: journalctl -u snb-email-flush -n 50`;
  try {
    await notice.notify(message);
  } catch {
    log("email-flush: budget notice failed, will try again next run");
    try {
      await notice.unmark(name);
    } catch {
      // The marker stays: no second message today, which is the safe way round.
    }
  }
}

/**
 * `--heartbeat`: is the flusher keeping up? Read-only, no mailer, no keys. While LIVE is on, the oldest due pending row must be
 * younger than HEARTBEAT_STALE_MS; if it is not, the flusher is down, stuck or failing every run, and the exit is 1 (the heartbeat
 * unit's `OnFailure=` alerts). With the switch off nothing is expected to move and it exits 0. Logs a count of minutes, never a row.
 */
async function runHeartbeat(options: RunOptions): Promise<number> {
  const { env, log } = options;
  if (!isLive(env)) {
    log(`email-flush heartbeat: ${LIVE_ENV} is not on, nothing is expected to move`);
    return 0;
  }
  const now = (options.now ?? (() => new Date()))();
  const ports = await options.real();
  const [raw] = await ports.store.listDue(now, 1);
  const row = raw ? outboxRowOf(raw) : null;
  if (!row) {
    log("email-flush heartbeat: nothing due, ok");
    return 0;
  }
  const waited = now.getTime() - row.dueAt.getTime();
  if (waited > HEARTBEAT_STALE_MS) {
    log(`email-flush heartbeat: STALE. The oldest due row has waited ${Math.round(waited / 60_000)} minutes (limit ${HEARTBEAT_STALE_MS / 60_000}). The flusher is down, stuck or failing.`);
    return 1;
  }
  log(`email-flush heartbeat: ok, the oldest due row has waited ${Math.max(0, Math.round(waited / 60_000))} minutes`);
  return 0;
}
