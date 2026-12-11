import { EMAIL_DAILY_BUDGET_ENV, SENDS_PER_SECOND, createPacer, parseDailyBudget } from "../lib/email/budget";
import { flushOnce, outboxRowOf, type ConsentPort, type ContentPort, type OutboxStore } from "../lib/email/flusher";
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

export interface RealPorts {
  store: OutboxStore;
  prefs: (userId: string) => Promise<EmailPrefs>;
  held: (athleteId: string) => Promise<boolean | null>;
  content: ContentPort;
  makeMailer: (apiKey: string) => Mailer;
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
  return report.errors > 0 || report.failed > 0 || report.unconfirmed > 0 || report.quota > 0 ? 1 : 0;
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
