import { looksLikeEmail, normaliseEmail } from "@/lib/auth/method-hint";

/**
 * A request for founding-coach access, as the public page sends it.
 *
 * Parsed here, pure, so the route stays thin and the rules are tested without
 * a server. The only field that must be right is the email; everything else is
 * optional context for deciding who to onboard first.
 */

export const ATHLETE_BANDS = ["1-5", "6-15", "16-30", "30+"] as const;
export type AthleteBand = (typeof ATHLETE_BANDS)[number];

/**
 * The promise the form makes under its button, word for word, and the version
 * id the stored consent record carries. The form renders this constant and the
 * route stores it with every request, so what a person was told and what the
 * record says cannot drift apart. Change the words and the version together:
 * a row keeps the text it was sent under (schema v32, consent_text).
 *
 * It names every email the address is used for: the confirmation sent at once,
 * and the one when founding places open. Nothing else is promised, and
 * nothing else may be sent to it without a new version of this text.
 */
export const EARLY_ACCESS_CONSENT = {
  version: "2026-12-09",
  text: "No card. We will email you to confirm this request, then once more when founding places open. No newsletter, nothing else.",
} as const;

/**
 * A stricter test than `looksLikeEmail`, applied before an address is stored or
 * put in an email. ASCII only, no quotes, brackets, commas, semicolons or
 * whitespace, so nothing in it can end a header value or open a tag, and within
 * the lengths RFC 5321 allows. An internationalised address is refused rather
 * than half-supported: the form tells the person to check it, and the email
 * fallback is one click away.
 */
const SAFE_EMAIL =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export function isSafeEmail(value: string): boolean {
  return value.length <= 254 && SAFE_EMAIL.test(value) && !value.includes("..");
}

export interface Lead {
  email: string;
  /** How many athletes they coach. Sizes video storage, so it is worth asking. */
  athletes: AthleteBand | null;
  /** Which form on the page sent it. */
  source: string;
  at: string;
}

export type ParsedLead =
  | { kind: "lead"; lead: Lead }
  /** The hidden field was filled in. Answered like a success, stored as nothing. */
  | { kind: "bot" }
  | { kind: "invalid"; field: "email" | "body" };

const SOURCE = /^[a-z][a-z-]{0,23}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function parseLead(body: unknown, now: Date = new Date()): ParsedLead {
  if (!isRecord(body)) return { kind: "invalid", field: "body" };

  // A human never sees this field. A script that fills every input does.
  if (typeof body.website === "string" && body.website.trim() !== "") return { kind: "bot" };

  const email = normaliseEmail(typeof body.email === "string" ? body.email : "");
  if (!looksLikeEmail(email) || !isSafeEmail(email)) return { kind: "invalid", field: "email" };

  // An unknown band is dropped rather than rejected: it is optional context, and
  // refusing a real coach's sign-up over a dropdown value helps nobody.
  const athletes = ATHLETE_BANDS.find((band) => band === body.athletes) ?? null;
  const source = typeof body.source === "string" && SOURCE.test(body.source) ? body.source : "site";

  return { kind: "lead", lead: { email, athletes, source, at: now.toISOString() } };
}
