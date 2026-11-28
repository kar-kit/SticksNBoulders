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
  if (!looksLikeEmail(email)) return { kind: "invalid", field: "email" };

  // An unknown band is dropped rather than rejected: it is optional context, and
  // refusing a real coach's sign-up over a dropdown value helps nobody.
  const athletes = ATHLETE_BANDS.find((band) => band === body.athletes) ?? null;
  const source = typeof body.source === "string" && SOURCE.test(body.source) ? body.source : "site";

  return { kind: "lead", lead: { email, athletes, source, at: now.toISOString() } };
}
