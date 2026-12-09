import { CONTACT_EMAIL, SITE_URL } from "@/lib/marketing/config";
import { isSafeEmail } from "@/lib/marketing/leads";

/**
 * What the two emails need from the environment, validated once.
 *
 * Names only, here and in docs/early-access.md; a value is never printed.
 *
 *   RESEND_API_KEY            the Resend send key. Server only, never NEXT_PUBLIC_.
 *   EARLY_ACCESS_FROM         the sender, "Sticks N Boulders <hello@yourdomain>" or a bare address.
 *                             Its domain must be verified in Resend, or nothing is delivered.
 *   EARLY_ACCESS_NOTIFY_TO    where the notification to Joey goes.
 *   EARLY_ACCESS_REPLY_TO     optional. Where replies to the auto-reply go. Defaults to the
 *                             public contact address (lib/marketing/config.ts CONTACT_EMAIL).
 *   EARLY_ACCESS_ASSET_BASE   optional. The https origin the hero image is served from.
 *                             Defaults to the site's own (SITE_URL).
 *
 * Returns the problems by variable name when something is missing or malformed,
 * so a log line can say which without saying what was in it.
 */

export interface EmailConfig {
  apiKey: string;
  /** The `From` value, already checked: one line, an address or `Name <address>`. */
  from: string;
  notifyTo: string;
  replyTo: string;
  /** No trailing slash. */
  assetBase: string;
}

export type EmailConfigResult = { ok: true; config: EmailConfig } | { ok: false; missing: string[] };

const FROM = /^(?:[^<>"\r\n]{1,60} )?<([^<>\s]+)>$/;

/** `Name <addr>` or a bare address, and nothing else. */
export function isSafeFrom(value: string): boolean {
  if (isSafeEmail(value)) return true;
  const match = FROM.exec(value);
  return match !== null && isSafeEmail(match[1]);
}

/** An https origin (or path-less URL) with nothing that could break out of an attribute. */
export function normaliseAssetBase(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    const base = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
    return /^[A-Za-z0-9:/._~-]+$/.test(base) ? base : null;
  } catch {
    return null;
  }
}

export function emailConfigFromEnv(env: Record<string, string | undefined> = process.env): EmailConfigResult {
  const missing: string[] = [];
  const apiKey = (env.RESEND_API_KEY ?? "").trim();
  if (!apiKey || /[\s\r\n]/.test(apiKey)) missing.push("RESEND_API_KEY");

  const from = (env.EARLY_ACCESS_FROM ?? "").trim();
  if (!isSafeFrom(from)) missing.push("EARLY_ACCESS_FROM");

  const notifyTo = (env.EARLY_ACCESS_NOTIFY_TO ?? "").trim().toLowerCase();
  if (!isSafeEmail(notifyTo)) missing.push("EARLY_ACCESS_NOTIFY_TO");

  const replyRaw = (env.EARLY_ACCESS_REPLY_TO ?? "").trim().toLowerCase();
  const replyTo = replyRaw === "" ? CONTACT_EMAIL.toLowerCase() : replyRaw;
  if (!isSafeEmail(replyTo)) missing.push("EARLY_ACCESS_REPLY_TO");

  const baseRaw = (env.EARLY_ACCESS_ASSET_BASE ?? "").trim();
  const assetBase = normaliseAssetBase(baseRaw === "" ? SITE_URL : baseRaw);
  if (assetBase === null) missing.push("EARLY_ACCESS_ASSET_BASE");

  if (missing.length > 0 || assetBase === null) return { ok: false, missing };
  return { ok: true, config: { apiKey, from, notifyTo, replyTo, assetBase } };
}
