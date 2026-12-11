import type { PrefTarget } from "@/lib/email/prefs";
import { safeUrl } from "./format";

/**
 * The extra headers a notification email carries: RFC 8058 one-click
 * unsubscribe.
 *
 *   List-Unsubscribe: <https://www.sticksnboulders.co.uk/unsubscribe?t=TOKEN>
 *   List-Unsubscribe-Post: List-Unsubscribe=One-Click
 *
 * A mail client that shows an "Unsubscribe" button POSTs to that address and
 * the route (app/api/unsubscribe/route.ts) switches the kind off, once, with no
 * page in between. The address is per recipient and per kind (a signed token,
 * lib/email/unsubscribe-token.ts). That is the one deliberate exception to the
 * early-access rule "never a per-recipient link" (docs/early-access.md): it is
 * not a tracking address (no pixel, no click redirect, nothing written per
 * email), and the only write it can cause is the unsubscribe itself.
 *
 * There is no `mailto:` alternative. The inbox behind a mailto would be Joey's,
 * and a request nobody processes is worse than none (RFC 8058 needs only the
 * https form).
 *
 * Pure. The caller signs the token and builds the address; this only checks
 * and formats it, so the kit stays free of node:crypto.
 */

export interface UnsubscribeHeaders {
  "List-Unsubscribe": string;
  "List-Unsubscribe-Post": "List-Unsubscribe=One-Click";
}

/** The headers for a signed unsubscribe address. Throws on anything that is not a clean https URL. */
export function listUnsubscribeHeaders(unsubscribeUrl: string): UnsubscribeHeaders {
  const url = safeUrl(unsubscribeUrl);
  if (!url.startsWith("https://")) throw new Error("email kit: the unsubscribe address must be https");
  if (/[,<>]/.test(url)) throw new Error("email kit: the unsubscribe address must not contain a comma or angle bracket");
  return { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}

/**
 * Which pref switch a one-click unsubscribe from each template turns off. A
 * template that is absent here carries no unsubscribe header, on purpose: the
 * early-access emails and the kit gallery are not notifications.
 *
 * The thank-you (`athlete-welcome`) has no switch of its own, but the privacy
 * page says every email carries an unsubscribe link, so its one-click address
 * is `all`: the master switch, which stops every notification email.
 *
 * `coach-commented` covers a coach's opening comment and a coach's reply (design
 * email 6 and 7b). The default is the comment switch; a sender that knows the
 * email is a reply passes `thread_reply` as the `target` instead.
 */
export const UNSUBSCRIBE_TARGET: Readonly<Record<string, PrefTarget>> = {
  "athlete-welcome": "all",
  "coach-athlete-joined": "access_redeemed",
  "program-updated": "program_updated",
  "weekly-summary": "weekly_summary",
  "workout-completed": "workout_completed",
  "clips-ready": "clips_ready",
  "coach-commented": "comment",
  "athlete-replied": "thread_reply",
};

/** True when a template's emails carry the one-click headers. */
export const carriesUnsubscribe = (templateId: string): boolean => templateId in UNSUBSCRIBE_TARGET;
