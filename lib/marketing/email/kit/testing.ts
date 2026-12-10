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

/** Every src, href, background attribute and url() in a page. */
export function urlsIn(html: string): string[] {
  return [...html.matchAll(/(?:src|href|background)="([^"]*)"|url\(([^)]*)\)/g)].map((m) => m[1] ?? m[2]);
}
