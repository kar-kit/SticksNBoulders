/**
 * Every word of both emails, in one place, so the copy can be read, tested and
 * changed without touching a table layout.
 *
 * The rules this copy lives under are the form's own. The form promised an
 * email to confirm and one when founding places open, replies to anyone who
 * writes, no newsletter and nothing else (lib/marketing/leads.ts
 * EARLY_ACCESS_CONSENT). So the confirmation says what the form said and
 * stops: no prices, no athlete cap, no dates, no sales line. Plain British
 * English, first person plural for the promise, signed by the person who sends it.
 */

export const AUTO_REPLY = {
  subject: "You are on the list for Sticks N Boulders",
  preheader: "We will email you again when founding places open. Nothing else.",
  heroAlt: "Sticks N Boulders, founding coach access. A training line climbs week by week to a personal record.",
  heading: "You are on the list.",
  intro:
    "Thanks for asking for founding coach access to Sticks N Boulders, the coaching software for powerlifting. This email confirms we have your request.",
  status: [
    { label: "Status", value: "On the list" },
    { label: "Next email", value: "When founding places open" },
  ],
  promise:
    "We will email you once more, when founding places open, and we will reply if you write to us. That is all: no newsletter, nothing else.",
  help: "Got a question, or want your address taken off the list? Reply to this email. It comes straight to me.",
  button: "Reply to this email",
  buttonSubject: "Sticks N Boulders",
  signoff: "Joey",
  signoffRole: "Sticks N Boulders",
  footer:
    "You are getting this because someone asked for founding coach access at sticksnboulders.co.uk using this address. If that was not you, reply to this email and we will remove the address.",
  identity: "Sticks N Boulders, a trading name of Joey Pang, sole trader.",
  removeSubject: "Remove me from the list",
} as const;

export const NOTIFICATION = {
  subject: "New early access request",
  preheader: "Someone asked for founding coach access.",
  heading: "New early access request",
  intro: "Someone asked for founding coach access on the public site. This is everything stored about them.",
  footer: "It is in the early-access dashboard, under Requests. The confirmation to this address is sent separately.",
} as const;

/** How a stored band reads in prose: ranges as words, never a dash. */
export function bandLabel(band: string | null): string {
  switch (band) {
    case "1-5":
      return "1 to 5 athletes";
    case "6-15":
      return "6 to 15 athletes";
    case "16-30":
      return "16 to 30 athletes";
    case "30+":
      return "More than 30 athletes";
    default:
      return "Not given";
  }
}
