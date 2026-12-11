import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderAutoReply } from "./auto-reply";
import { AUTO_REPLY, NOTIFICATION, bandLabel } from "./copy";
import { renderNotification, ukTime, type NotificationLead } from "./notification";
import { PREVIEW_TEMPLATES, forceScheme, renderPreview } from "./previews";
import { COLOUR, FONT_FILES, MONO, SANS } from "./tokens";
import { wrap } from "./text";

const ASSET_DIR = "https://www.sticksnboulders.co.uk/email";
const REPLY_TO = "joey@example.com";
const ROOT = join(__dirname, "..", "..", "..");

const reply = renderAutoReply({ assetDir: ASSET_DIR, replyTo: REPLY_TO });

const LEAD: NotificationLead = {
  email: "coach@example.com",
  athletes: "6-15",
  source: "hero",
  createdAt: "2026-12-09T18:42:00.000Z",
  consentVersion: "2026-12-09",
};

const urlsIn = (html: string) => [...html.matchAll(/(?:src|href)="([^"]*)"|url\(([^)]*)\)/g)].map((m) => m[1] ?? m[2]);

describe("auto-reply: what it must never be", () => {
  it("carries nothing a person typed: no address, no band, no form name", () => {
    const other = renderAutoReply({ assetDir: ASSET_DIR, replyTo: REPLY_TO });
    expect(other.html).toBe(reply.html);
    expect(reply.html).not.toMatch(/coach@example\.com/);
  });

  it("has one image, the hero, and no tracking pixel or script", () => {
    const images = [...reply.html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
    expect(images).toHaveLength(1);
    expect(images[0]).toContain(`src="${ASSET_DIR}/hero.gif"`);
    expect(reply.html).not.toMatch(/<script|<iframe|<form|<link\b|@import|<video|<object|<embed/i);
    expect(reply.html).not.toMatch(/width="1"|height="1"|1x1|\btrack/i);
  });

  it("loads nothing from outside our own asset directory: images, fonts and links", () => {
    const external = urlsIn(reply.html).filter((u) => /^(https?:)?\/\//.test(u) && !u.startsWith(ASSET_DIR));
    expect(external).toEqual([]);
    // The only other link is the mailto behind the button, and it carries no per-person token.
    const mailto = urlsIn(reply.html).filter((u) => u.startsWith("mailto:"));
    expect(mailto).toEqual([`mailto:${REPLY_TO}?subject=Sticks%20N%20Boulders`]);
    expect(reply.html).not.toMatch(/fonts\.googleapis|fonts\.gstatic|typekit|cdn\./i);
  });
});

describe("auto-reply: built for the worst client first", () => {
  it("is a table layout with the content width in an attribute and a fluid max-width, plus a ghost table for Outlook", () => {
    expect(reply.html).toMatch(/<!--\[if mso\]><table role="presentation" width="600"/);
    expect(reply.html).toMatch(/max-width:600px/);
    expect(reply.html).not.toMatch(/display:\s*(flex|grid)|position:\s*(absolute|fixed)|float:/i);
  });

  it("puts every colour and font inline, so a client that drops <style> still shows the design", () => {
    const body = reply.html.slice(reply.html.indexOf("<body"));
    for (const tag of body.matchAll(/<(p|h1)\b([^>]*)>/g)) expect(tag[2], tag[0]).toMatch(/style="[^"]*font-family:/);
    expect(body).toMatch(new RegExp(`bgcolor="${COLOUR.background}"`));
    expect(body).toContain(`background-color:${COLOUR.background}`);
    expect(body).toContain(`color:${COLOUR.foreground}`);
  });

  it("is a dark-only design that tells clients not to invert it", () => {
    expect(reply.html).toContain('<meta name="color-scheme" content="dark only">');
    expect(reply.html).toContain('<meta name="supported-color-schemes" content="dark">');
    expect(reply.html).not.toContain("prefers-color-scheme");
  });

  it("keeps web fonts and animation in a block Outlook never reads, behind reduced motion", () => {
    const enhancement = reply.html.slice(reply.html.indexOf("<!--[if !mso]><!-->"), reply.html.indexOf("<!--<![endif]-->"));
    expect(enhancement).toContain(`url(${ASSET_DIR}/${FONT_FILES.archivo})`);
    expect(enhancement).toContain(`url(${ASSET_DIR}/${FONT_FILES.plexMono})`);
    expect(enhancement).toMatch(/@media \(prefers-reduced-motion: no-preference\)\s*\{[^]*@keyframes ea-rise/);
    // Nothing outside that block animates or loads a font.
    const rest = reply.html.replace(enhancement, "");
    expect(rest).not.toMatch(/@keyframes|@font-face|animation:/);
    // Outlook is pinned to Arial so it never falls back to Times New Roman.
    expect(reply.html).toMatch(/<!--\[if mso\]>[^]*font-family: Arial/);
  });

  it("falls back to system faces after the brand fonts, in both stacks", () => {
    expect(SANS).toMatch(/^'Archivo',.*Helvetica.*Arial,sans-serif$/);
    expect(MONO).toMatch(/^'IBM Plex Mono',.*monospace$/);
    expect(reply.html).toContain(`font-family:${SANS}`);
  });

  it("describes the hero in its alt text and states the hero's size", () => {
    expect(reply.html).toContain(`alt="${AUTO_REPLY.heroAlt}"`);
    expect(reply.html).toMatch(/<img[^>]*width="600" height="260"/);
  });

  it("has a hidden preheader, a lang, a title and a role, and a bulletproof button with a text link", () => {
    expect(reply.html).toContain(AUTO_REPLY.preheader);
    expect(reply.html).toMatch(/<html lang="en-GB"/);
    expect(reply.html).toContain(`<title>${AUTO_REPLY.subject}</title>`);
    expect(reply.html).toMatch(/<td bgcolor="#bc8c5e"[^>]*>\s*<a href="mailto:/);
  });

  it("states a readable contrast for body text: foreground and muted on the dark background", () => {
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: string, b: string) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    expect(ratio(COLOUR.foreground, COLOUR.background)).toBeGreaterThan(7);
    expect(ratio(COLOUR.muted, COLOUR.background)).toBeGreaterThan(4.5);
    expect(ratio(COLOUR.muted2, COLOUR.background)).toBeGreaterThan(4.5);
    expect(ratio(COLOUR.muted2, COLOUR.surface)).toBeGreaterThan(4.5);
    expect(ratio(COLOUR.onAccent, COLOUR.accentFill)).toBeGreaterThan(4.5);
  });
});

describe("auto-reply: plain text", () => {
  it("is a real alternative: the same message, no markup, wrapped for a terminal", () => {
    expect(reply.text).toContain(AUTO_REPLY.heading);
    expect(reply.text).toContain("Status: On the list");
    expect(reply.text).toContain("Next email: When founding places open");
    expect(reply.text).not.toMatch(/<[a-z/][^>]*>/i);
    for (const line of reply.text.split("\n")) expect(line.length).toBeLessThanOrEqual(72);
  });
});

describe("the copy keeps inside what the form promised", () => {
  const everything = [
    ...Object.values(AUTO_REPLY).flatMap((v) => (typeof v === "string" ? [v] : v.flatMap((r) => [r.label, r.value]))),
    ...Object.values(NOTIFICATION),
    ...["1-5", "6-15", "16-30", "30+", null].map(bandLabel),
  ].join("\n");

  it("never states a price, an athlete cap or a date", () => {
    expect(everything).not.toMatch(/[£$€]|\bGBP\b|\bpence\b|\bper month\b|\/mo\b|\bprice\b|\bfree\b|\bdiscount\b/i);
    expect(everything).not.toMatch(/\b(cap|capped|maximum|max)\b/i);
    expect(everything).not.toMatch(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b\s+\d|\b\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i);
    expect(everything).not.toMatch(/\b20\d\d\b/);
  });

  it("makes no scarcity claim and promises no newsletter", () => {
    expect(everything).not.toMatch(/\b(limited|few places|running out|hurry|last chance|exclusive|spots? left)\b/i);
    expect(AUTO_REPLY.promise).toMatch(/no newsletter, nothing else/);
  });

  it("uses none of the house-banned words, and no em or en dash", () => {
    const banned =
      /\b(seamless(ly)?|leverage[sd]?|elevate[sd]?|robust|delve[sd]?|navigate[sd]?|unlock(s|ed)?|showcase[sd]?|utili[sz]e[sd]?|foster(s|ed)?|cutting-edge|tapestry|moreover|furthermore|additionally|certainly|incredibly|extremely|truly|really|very)\b/i;
    expect(everything).not.toMatch(banned);
    expect(everything).not.toMatch(/[–—]/);
    expect(everything).not.toMatch(/it'?s worth noting|in conclusion|great question|i'?d be happy/i);
  });

  it("names the sole trader the way the legal pages do", () => {
    expect(AUTO_REPLY.identity).toContain("Joey Pang");
    expect(AUTO_REPLY.identity).toContain("sole trader");
  });

  it("says in the footer why they are getting it and how to be removed", () => {
    expect(AUTO_REPLY.footer).toMatch(/someone asked/);
    expect(AUTO_REPLY.footer).toMatch(/reply to this email and we will remove the address/);
  });
});

describe("brand tokens match the stylesheet", () => {
  const css = readFileSync(join(ROOT, "app", "globals.css"), "utf8");
  const token = (name: string) => new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css)?.[1]?.toLowerCase();

  it("uses the product's own colours", () => {
    expect(COLOUR.background).toBe(token("background"));
    expect(COLOUR.surface).toBe(token("surface"));
    expect(COLOUR.border).toBe(token("border"));
    expect(COLOUR.foreground).toBe(token("foreground"));
    expect(COLOUR.muted).toBe(token("muted"));
    expect(COLOUR.muted2).toBe(token("muted-2"));
    expect(COLOUR.accentFill).toBe(token("accent-fill"));
    expect(COLOUR.onAccent).toBe(token("on-accent"));
    expect(COLOUR.success).toBe(token("success"));
  });

  it("uses the product's own typefaces, Archivo for content and IBM Plex Mono for labels", () => {
    const layout = readFileSync(join(ROOT, "app", "layout.tsx"), "utf8");
    expect(layout).toMatch(/Archivo\(/);
    expect(layout).toMatch(/IBM_Plex_Mono\(/);
    expect(SANS.startsWith("'Archivo'")).toBe(true);
    expect(MONO.startsWith("'IBM Plex Mono'")).toBe(true);
  });
});

describe("notification", () => {
  const mail = renderNotification(LEAD);

  it("shows exactly the stored lead and says when it arrived in UK time", () => {
    expect(mail.text).toContain("Email: coach@example.com");
    expect(mail.text).toContain("Athletes coached: 6 to 15 athletes");
    expect(mail.text).toContain("Form: hero");
    expect(mail.text).toContain("Received: 9 Dec 2026, 18:42 UK time");
    expect(mail.text).toContain("Consent wording: Version 2026-12-09");
    expect(mail.subject).toBe("New early access request");
  });

  it("leaks nothing beyond the lead: no address of the dashboard, no network details, no counts, no image", () => {
    const all = `${mail.html}\n${mail.text}`;
    expect(all).not.toMatch(/ts\.net|tailscale|127\.0\.0\.1|localhost|:8448|:8788/i);
    expect(all).not.toMatch(/\bip\b|user.?agent|referr?er|x-forwarded|cookie/i);
    expect(all).not.toMatch(/<img|<script|<iframe|<link\b|@import|url\(/i);
    expect(urlsIn(mail.html)).toEqual([]);
    expect(all).not.toMatch(/https?:\/\//);
  });

  it("escapes everything a person could have written, in the page, an attribute and the text", () => {
    const hostile = renderNotification({
      email: `"><script>alert(1)</script>@x.co`,
      athletes: `<img src=x onerror=alert(2)>`,
      source: `'"><svg onload=alert(3)>`,
      createdAt: "2026-12-09T18:42:00.000Z",
      consentVersion: `</td><script>alert(4)</script>`,
    });
    expect(hostile.html).not.toMatch(/<(script|img|svg|iframe)\b/i);
    // No quote in a value can end an attribute: the only attributes are ours.
    expect(hostile.html).not.toMatch(/"><|'><|"\s+on\w+=/i);
    expect(hostile.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(hostile.html).toContain("Not given");
    expect(hostile.text).not.toContain("\u0000");
    expect(hostile.subject).toBe("New early access request");
  });

  it("follows the reader's scheme with a light default and a dark override", () => {
    expect(mail.html).toContain('<meta name="color-scheme" content="light dark">');
    expect(mail.html).toContain("@media (prefers-color-scheme: dark)");
    expect(mail.html).toContain("background-color:#ffffff");
  });

  it("copes with a timestamp it cannot read", () => {
    expect(ukTime("garbage")).toBe("Unknown time");
    expect(ukTime("2026-07-01T12:00:00Z")).toBe("1 Jul 2026, 13:00 UK time");
  });
});

describe("previews", () => {
  it("lists both early-access templates and says which schemes each was designed for", () => {
    // Other templates are registered too (registry.test.ts covers them all); these two are the ones this file is about.
    expect(PREVIEW_TEMPLATES.filter((t) => t.id === "auto-reply" || t.id === "notification").map((t) => [t.id, t.schemes])).toEqual([
      ["auto-reply", ["dark"]],
      ["notification", ["light", "dark"]],
    ]);
  });

  it("serves the assets from the dashboard, never the public site", () => {
    const preview = renderPreview("auto-reply");
    expect(urlsIn(preview.html).filter((u) => /^https?:/.test(u))).toEqual([]);
    expect(preview.html).toContain('src="/emails/assets/hero.gif"');
  });

  it("forces a scheme by swapping the template's own media query, and leaves a dark-only template alone", () => {
    const dark = renderPreview("notification", "dark").html;
    const light = renderPreview("notification", "light").html;
    expect(dark).toContain("@media all {");
    expect(dark).not.toContain("prefers-color-scheme");
    expect(light).toContain("@media not all {");
    expect(forceScheme("a", null)).toBe("a");
    expect(renderPreview("auto-reply", "light").html).toBe(renderPreview("auto-reply", null).html);
  });
});

describe("wrap", () => {
  it("wraps at the width and leaves a long unbroken word whole", () => {
    expect(wrap("aaa bbb ccc", 7)).toBe("aaa bbb\nccc");
    expect(wrap("x".repeat(20), 7)).toBe("x".repeat(20));
    expect(wrap("short\n\nline", 72)).toBe("short\n\nline");
  });
});
