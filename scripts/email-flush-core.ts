import { flushOnce, type ConsentPort, type ContentPort, type OutboxStore } from "../lib/email/flusher";
import { gateSettingFrom } from "../lib/email/consent-policy";
import type { EmailPrefs } from "../lib/email/prefs";
import { LIVE_ENV, allowlistFrom, describeAllowlist, isLive, type Env } from "../lib/email/rails";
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
 * The real content builders arrive with the producer PRs. Until then the real
 * content port throws for every row, so a row is left pending (and is skipped
 * as late after its age limit), never sent and never burned.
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
}

export const notWiredContent: ContentPort = {
  async facts() {
    throw new Error("the content builders are not wired yet (they arrive with the producer PRs)");
  },
  async build() {
    throw new Error("the content builders are not wired yet");
  },
};

const API_KEY = "RESEND_API_KEY";
const isKeyShaped = (value: string | undefined) => !!value && value.trim() !== "" && !/\s/.test(value);

/** Exit code: 0 ran, 2 refused to start. */
export async function runEmailFlush(options: RunOptions): Promise<number> {
  const { argv, env, log } = options;
  if (argv.includes("--demo")) {
    await runDemo(log);
    return 0;
  }
  const unknown = argv.filter((a) => a !== "--dry-run");
  if (unknown.length > 0) {
    log(`email-flush: unknown argument(s). Use --demo, or none.`);
    return 2;
  }

  const live = isLive(env);
  const allowlist = allowlistFrom(env);
  const gate = gateSettingFrom(env);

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
    if (missing.length > 0) {
      log(`email-flush: ${LIVE_ENV}=on but refusing to start. Missing: ${missing.join(", ")}`);
      return 2;
    }
  } else if (gate === "unset") {
    log("email-flush: note: HEALTH_CONSENT_GATE is not set, so gated emails would be held back");
  }

  log(`email-flush: ${LIVE_ENV}=${live ? "on" : "off"} consent gate=${gate} allowlist=${describeAllowlist(allowlist)}`);

  const ports = await options.real();
  const consent: ConsentPort = { gate, held: ports.held };
  await flushOnce({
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
  });
  return 0;
}
