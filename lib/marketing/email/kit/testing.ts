import type { EmailContext } from "./types";

/**
 * Helpers for template tests (kit.test.ts, registry.test.ts, and a template's
 * own test file). Not imported by anything that ships.
 */

export const TEST_CTX: EmailContext = {
  assetDir: "https://www.sticksnboulders.co.uk/email",
  appUrl: "https://www.sticksnboulders.co.uk",
};

/**
 * A value that breaks every context it could land in: an element, a quoted
 * attribute, a single-quoted attribute, a style, a header line and a comment.
 * Put it in every field a person can type (name, label, comment) and check it
 * comes out inert.
 */
export const HOSTILE = `"><script>alert(1)</script><img src=x onerror=alert(2)>'\`&amp;\r\nBcc: attacker@example.test`;

/** The words a person reads: no head, style, tags or entities, whitespace collapsed. */
export function visibleText(html: string): string {
  return html
    .replace(/<head[\s\S]*?<\/head>/i, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&zwnj;|&nbsp;/g, " ")
    .replace(/&#9658;/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The page without the layout's header logo (the mark, linked to the site root). Template tests about
 * "the pictures and addresses a template adds" use this, so the logo every email carries does not count.
 */
export function withoutLogo(html: string): string {
  return html.replace(/<a href="[^"]*"[^>]*><img src="[^"]*\/brand\/snb-mark\.png"[^>]*><\/a>/, "");
}

/**
 * The page without the layout's header logo and without the animated header band (`motion`): the two
 * brand pictures that are not "a picture a template adds". Template tests that say a template loads no
 * app picture, or at most one, use this.
 */
export function withoutBrandPictures(html: string): string {
  return withoutLogo(html).replace(/<img src="[^"]*\/email\/motion\/[^"]*"[^>]*>/g, "");
}

/** Every src, href, background attribute and url() in a page. */
export function urlsIn(html: string): string[] {
  return [...html.matchAll(/(?:src|href|background)="([^"]*)"|url\(([^)]*)\)/g)].map((m) => m[1] ?? m[2]);
}

/**
 * What a recipient is promised when a notification control exists. No email may say
 * any of it while MANAGE_NOTIFICATIONS_LIVE (layout.ts) is false, and the subject,
 * preheader and `reason` of every template never say it: registry.test.ts checks
 * every template and sample, kit.test.ts checks the layout itself. (The footer's
 * own line reads "Manage email notifications", which this pattern does not match.)
 */
export const MANAGE_CLAIM = /manage notifications|change which notifications|turn (it|this|these|them) off|notification settings|email settings|unsubscribe/i;

/**
 * Promotional phrasing that would turn a service email into direct marketing (design E4,
 * Mackey 7). The weekly summary and the athlete welcome must contain none of it. Add to
 * the list; do not trim it to get a template through. (The scarcity phrase is written as a
 * pattern because lib/marketing/copy-claims.test.ts scans this directory for the literal word.)
 */
export const PROMOTIONAL =
  /\b(upgrade[sd]?|upgrading|refer(?:s|red|ral|rals|ring)?|invite (?:a|your) (?:friend|mate|teammate|training partner)s?|bring a friend|offers?|discounts?|promo(?:tion|tional)?|new features?|sign(?:ing)? up for|subscribe|buy|purchase|special deal|limit(?:ed)? time|free trial|pro plan|premium|coupon|win|share (?:it|this|us)|leave a review|rate us|follow us|check out)\b/i;
