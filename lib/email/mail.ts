import { CONTACT_EMAIL, SITE_NAME } from "@/lib/marketing/config";
import { isSafeEmail } from "@/lib/marketing/leads";
import { listUnsubscribeHeaders } from "@/lib/marketing/email/kit/headers";
import type { OutgoingEmail } from "@/lib/marketing/email/send";

/**
 * From a built email to what the mailer sends (design G2, Joey 2026-12-11).
 *
 * Sender `messages@sticksnboulders.co.uk`, shown as "Sticks N Boulders". The
 * Reply-To is Joey's own inbox (`CONTACT_EMAIL`), never a coach's or an
 * athlete's address, so no party learns the other's (design B2, last section).
 * No tracking: nothing here adds a pixel or rewrites a link.
 *
 * Pure: no env, no network. The Resend key is the mailer's business
 * (lib/marketing/email/send.ts) and is never seen here.
 */

export const NOTIFICATION_FROM_ADDRESS = "messages@sticksnboulders.co.uk";
export const NOTIFICATION_FROM = `${SITE_NAME} <${NOTIFICATION_FROM_ADDRESS}>`;
export const NOTIFICATION_REPLY_TO = CONTACT_EMAIL;

export interface BuiltEmail {
  /** The recipient's address, resolved at send time. Never stored, never logged. */
  to: string;
  subject: string;
  html: string;
  text: string;
}

/**
 * The idempotency key for one attempt of one row: the same across a crash and
 * a recovery (so the provider returns the first send), different after a
 * counted failure.
 */
export const idempotencyKeyFor = (rowId: string, attempts: number): string => `${rowId}-${attempts}`;

export type Composed = { ok: true; email: OutgoingEmail } | { ok: false; reason: "no-address" };

export function composeOutgoing(built: BuiltEmail, rowId: string, attempts: number, unsubscribeUrl: string | null): Composed {
  if (!isSafeEmail(built.to)) return { ok: false, reason: "no-address" };
  return {
    ok: true,
    email: {
      from: NOTIFICATION_FROM,
      to: built.to,
      subject: built.subject,
      html: built.html,
      text: built.text,
      replyTo: NOTIFICATION_REPLY_TO,
      ...(unsubscribeUrl ? { headers: { ...listUnsubscribeHeaders(unsubscribeUrl) } } : {}),
      idempotencyKey: idempotencyKeyFor(rowId, attempts),
    },
  };
}
