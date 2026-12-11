import { createHmac, timingSafeEqual } from "node:crypto";
import { isPrefTarget, type PrefTarget } from "./prefs";

/**
 * The signed unsubscribe token (design E3, G5).
 *
 *   t = base64url(payload) "." base64url(HMAC-SHA256(secret, "snb-unsub-v1." + base64url(payload)))
 *   payload = { v: 1, u: userId, t: target, k: kid, e: expiry in epoch seconds }
 *
 * Stateless: no row per email, no stored token, nothing to look up. The token
 * binds a user and ONE target (a single kind, or "all"), so it cannot be turned
 * into another user's switch or another kind's. It expires, so an address in an
 * old mailbox stops being a standing key to somebody's settings.
 *
 * Rotation by `kid`: the signing key is the first of the configured keys, and
 * every configured key verifies. To rotate, put the new key first and keep the
 * old one until the oldest unexpired token has gone, then drop it. A token
 * whose kid is no longer configured is refused ("unknown-key"), which is also
 * how a leaked secret is killed outright.
 *
 * The secret comes from the environment by name and is never in the repo:
 * EMAIL_UNSUBSCRIBE_KEYS="2:<secret>,1:<older secret>". Each secret is at
 * least 32 characters. Nothing here logs a token, a secret or a user id.
 *
 * Replay: a token is not single-use (the signature cannot know), but it is
 * idempotent. Using it a second time finds the switch already off and writes
 * nothing (app/api/unsubscribe/route.ts). A token that works twice can only ever do
 * the one thing it says.
 *
 * Server only (node:crypto). The kit's header builder takes the finished
 * address, so the kit itself stays pure.
 */

export const UNSUBSCRIBE_KEYS_ENV = "EMAIL_UNSUBSCRIBE_KEYS";
/** The default life of a token: a year from the send. The footer's Manage link needs no token and does not expire. */
export const UNSUBSCRIBE_TTL_MS = 365 * 24 * 60 * 60_000;
export const MIN_SECRET_LENGTH = 32;
/** A token is a few hundred characters; anything bigger is refused before it is parsed. */
export const MAX_TOKEN_LENGTH = 512;

const DOMAIN = "snb-unsub-v1.";
const KID = /^[A-Za-z0-9_-]{1,16}$/;
const USER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/;

export interface UnsubscribeKey {
  kid: string;
  secret: string;
}

/**
 * Parses "kid:secret,kid:secret". Throws on a malformed list WITHOUT putting
 * any part of a secret in the message, because a deploy mistake should be loud
 * and a log line should still be safe. An empty or missing value is "no keys".
 */
export function parseUnsubscribeKeys(raw: string | undefined | null): UnsubscribeKey[] {
  if (raw == null || raw.trim() === "") return [];
  const keys: UnsubscribeKey[] = [];
  const seen = new Set<string>();
  for (const [index, part] of raw.split(",").entries()) {
    const at = part.indexOf(":");
    const kid = at < 0 ? "" : part.slice(0, at).trim();
    const secret = at < 0 ? "" : part.slice(at + 1).trim();
    if (!KID.test(kid)) throw new Error(`${UNSUBSCRIBE_KEYS_ENV}: entry ${index + 1} has no valid key id (1 to 16 letters, digits, hyphen or underscore)`);
    if (secret.length < MIN_SECRET_LENGTH || /\s/.test(secret)) {
      throw new Error(`${UNSUBSCRIBE_KEYS_ENV}: the secret for key ${kid} must be at least ${MIN_SECRET_LENGTH} characters with no spaces`);
    }
    if (seen.has(kid)) throw new Error(`${UNSUBSCRIBE_KEYS_ENV}: key id ${kid} appears twice`);
    seen.add(kid);
    keys.push({ kid, secret });
  }
  return keys;
}

export function unsubscribeKeysFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): UnsubscribeKey[] {
  return parseUnsubscribeKeys(env[UNSUBSCRIBE_KEYS_ENV]);
}

const b64 = (value: Buffer | string) => Buffer.from(value).toString("base64url");
const sign = (secret: string, payloadB64: string) => createHmac("sha256", secret).update(`${DOMAIN}${payloadB64}`).digest();

export interface SignOptions {
  keys: readonly UnsubscribeKey[];
  userId: string;
  target: PrefTarget;
  now?: Date;
  ttlMs?: number;
}

export function signUnsubscribeToken({ keys, userId, target, now = new Date(), ttlMs = UNSUBSCRIBE_TTL_MS }: SignOptions): string {
  const key = keys[0];
  if (!key) throw new Error(`${UNSUBSCRIBE_KEYS_ENV} is not set: cannot sign an unsubscribe token`);
  if (!USER_ID.test(userId)) throw new Error("unsubscribe token: not a user id");
  if (!isPrefTarget(target)) throw new Error("unsubscribe token: not an unsubscribe target");
  const payload = b64(JSON.stringify({ v: 1, u: userId, t: target, k: key.kid, e: Math.floor((now.getTime() + ttlMs) / 1000) }));
  return `${payload}.${b64(sign(key.secret, payload))}`;
}

export type VerifyFailure = "no-keys" | "malformed" | "unknown-key" | "bad-signature" | "expired";
export type Verified = { ok: true; userId: string; target: PrefTarget; kid: string } | { ok: false; reason: VerifyFailure };

/**
 * Checks a token. The reason is for tests and the route's status code, never
 * for a message to the visitor (they all read as "not valid").
 */
export function verifyUnsubscribeToken(keys: readonly UnsubscribeKey[], token: unknown, now: Date = new Date()): Verified {
  if (keys.length === 0) return { ok: false, reason: "no-keys" };
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: "malformed" };
  const parts = token.split(".");
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return { ok: false, reason: "malformed" };
  const [payloadB64, sigB64] = parts;

  let claims: { v?: unknown; u?: unknown; t?: unknown; k?: unknown; e?: unknown };
  try {
    claims = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) return { ok: false, reason: "malformed" };
  if (claims.v !== 1 || typeof claims.k !== "string" || typeof claims.u !== "string" || typeof claims.e !== "number") return { ok: false, reason: "malformed" };

  const key = keys.find((candidate) => candidate.kid === claims.k);
  if (!key) return { ok: false, reason: "unknown-key" };

  // The signature first, then everything the payload says: a forged payload
  // must not get as far as being believed about its user, target or expiry.
  const expected = sign(key.secret, payloadB64);
  const given = Buffer.from(sigB64, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: "bad-signature" };

  if (!isPrefTarget(claims.t) || !USER_ID.test(claims.u) || !Number.isFinite(claims.e)) return { ok: false, reason: "malformed" };
  if (now.getTime() >= claims.e * 1000) return { ok: false, reason: "expired" };
  return { ok: true, userId: claims.u, target: claims.t, kid: key.kid };
}

/** `https://<site>/unsubscribe?t=<token>`: the address in the header and the one a person can open. */
export function unsubscribeUrl(siteUrl: string, token: string): string {
  return `${siteUrl.replace(/\/+$/, "")}/unsubscribe?t=${token}`;
}
