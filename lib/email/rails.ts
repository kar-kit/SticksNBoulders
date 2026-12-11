/**
 * The two safety rails on sending (docs/email-notifications.md, "Going live").
 * Both read the environment by name and fail closed.
 *
 *   EMAIL_NOTIFICATIONS_LIVE       "on" or nothing. Any other string is off, so
 *                                  "true", "ON", "1" and " on" do not send.
 *                                  While it is off the flusher is a read-only dry run.
 *   EMAIL_NOTIFICATIONS_ALLOWLIST  comma-separated user ids, or the deliberate
 *                                  value `*` (everyone eligible).
 *                                  LIVE REFUSES TO START unless it is one of
 *                                  those (Mackey F3): an env file that lost the
 *                                  line must not widen to every account.
 *                                  In a dry run, empty or unset still reads as
 *                                  everyone, since nothing is sent.
 *   EMAIL_ACK_GATE_OFF             `yes`. Live also refuses to start when
 *                                  HEALTH_CONSENT_GATE is off unless this says
 *                                  so: a gate line that disagrees with the
 *                                  live Functions would send gated emails to
 *                                  athletes who withheld consent.
 *
 * A list that is set but holds no valid id (a stray comma, a typo that
 * mangled every entry) is not "empty": it allows nobody in a dry run, and live
 * refuses it. Widening to everyone by mistake is the failure this rail exists to stop.
 */

export const LIVE_ENV = "EMAIL_NOTIFICATIONS_LIVE";
export const ALLOWLIST_ENV = "EMAIL_NOTIFICATIONS_ALLOWLIST";
export const ACK_GATE_OFF_ENV = "EMAIL_ACK_GATE_OFF";
/** The one deliberate way to say "everyone eligible" when live. */
export const ALLOWLIST_EVERYONE = "*";

export type Env = Readonly<Record<string, string | undefined>>;

export const isLive = (env: Env): boolean => env[LIVE_ENV] === "on";

export type Allowlist = { mode: "everyone" } | { mode: "only"; ids: ReadonlySet<string> };

const USER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/;

export function parseAllowlist(raw: string | undefined | null): Allowlist {
  if (raw == null || raw.trim() === "" || raw.trim() === ALLOWLIST_EVERYONE) return { mode: "everyone" };
  const ids = new Set(
    raw
      .split(",")
      .map((part) => part.trim())
      .filter((part) => USER_ID.test(part)),
  );
  return { mode: "only", ids };
}

/**
 * Live mode needs an explicit choice: a list holding at least one valid id, or exactly `*`. Empty, unset, whitespace, or a list of
 * nothing valid is not a choice. Returns what is wrong (the variable's name, never its value), or null.
 */
export function liveAllowlistProblem(env: Env): string | null {
  const raw = env[ALLOWLIST_ENV];
  if (raw == null || raw.trim() === "") return `${ALLOWLIST_ENV} (a comma-separated list of user ids, or * for everyone eligible; empty no longer means everyone)`;
  if (raw.trim() === ALLOWLIST_EVERYONE) return null;
  const list = parseAllowlist(raw);
  if (list.mode === "only" && list.ids.size === 0) return `${ALLOWLIST_ENV} (it holds no valid user id; use a list of ids or *)`;
  return null;
}

/** Live with the consent gate declared off needs a second, deliberate word. */
export const gateOffNeedsAck = (gate: "on" | "off" | "unset", env: Env): boolean => gate === "off" && env[ACK_GATE_OFF_ENV] !== "yes";

export const allowlistFrom = (env: Env): Allowlist => parseAllowlist(env[ALLOWLIST_ENV]);

export const isAllowed = (list: Allowlist, recipientId: string): boolean => list.mode === "everyone" || list.ids.has(recipientId);

/** How the allowlist reads in a log line: a count, never an id. */
export const describeAllowlist = (list: Allowlist): string => (list.mode === "everyone" ? "everyone eligible" : `${list.ids.size} allowed recipient(s)`);
