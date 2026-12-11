/**
 * The two safety rails on sending (docs/email-notifications.md, "Going live").
 * Both read the environment by name and fail closed.
 *
 *   EMAIL_NOTIFICATIONS_LIVE       "on" or nothing. Any other string is off, so
 *                                  "true", "ON", "1" and " on" do not send.
 *                                  While it is off the flusher is a read-only dry run.
 *   EMAIL_NOTIFICATIONS_ALLOWLIST  comma-separated user ids. When the switch is
 *                                  on and this is non-empty, ONLY these
 *                                  recipients are ever sent to. Empty or unset
 *                                  means everyone eligible.
 *
 * A list that is set but holds no valid id (a stray comma, a typo that
 * mangled every entry) is not "empty": it allows nobody. Widening to everyone
 * by mistake is the failure this rail exists to stop.
 */

export const LIVE_ENV = "EMAIL_NOTIFICATIONS_LIVE";
export const ALLOWLIST_ENV = "EMAIL_NOTIFICATIONS_ALLOWLIST";

export type Env = Readonly<Record<string, string | undefined>>;

export const isLive = (env: Env): boolean => env[LIVE_ENV] === "on";

export type Allowlist = { mode: "everyone" } | { mode: "only"; ids: ReadonlySet<string> };

const USER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/;

export function parseAllowlist(raw: string | undefined | null): Allowlist {
  if (raw == null || raw.trim() === "") return { mode: "everyone" };
  const ids = new Set(
    raw
      .split(",")
      .map((part) => part.trim())
      .filter((part) => USER_ID.test(part)),
  );
  return { mode: "only", ids };
}

export const allowlistFrom = (env: Env): Allowlist => parseAllowlist(env[ALLOWLIST_ENV]);

export const isAllowed = (list: Allowlist, recipientId: string): boolean => list.mode === "everyone" || list.ids.has(recipientId);

/** How the allowlist reads in a log line: a count, never an id. */
export const describeAllowlist = (list: Allowlist): string => (list.mode === "everyone" ? "everyone eligible" : `${list.ids.size} allowed recipient(s)`);
