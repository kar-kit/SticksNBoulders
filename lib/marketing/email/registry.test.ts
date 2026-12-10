import { describe, expect, it } from "vitest";
import { escapeHtml } from "./escape";
import { AUDIENCES } from "./kit";
import { TEST_CTX, urlsIn, visibleText } from "./kit/testing";
import { PREVIEW_CONTEXT, PREVIEW_GROUPS, PREVIEW_TEMPLATES, renderPreview } from "./previews";
import { EMAIL_TEMPLATES, findTemplate } from "./registry";

/**
 * The checks every registered template gets for free, in every sample and every
 * scheme it declares. A template's own test file adds what is particular to it
 * (its escaping of its own fields, its subject, its text).
 */

const BANNED_WORDS =
  /\b(seamless(ly)?|leverage[sd]?|elevate[sd]?|robust|delve[sd]?|navigate[sd]?|unlock(s|ed)?|showcase[sd]?|utili[sz]e[sd]?|foster(s|ed)?|cutting-edge|tapestry|moreover|furthermore|additionally|certainly|incredibly|extremely|truly|really|very)\b/i;
const AMERICAN = /\b(color|colors|favorite|center|analyze|organize|behavior|gray)\b/i;
// A query key that would make an address personal to one recipient.
const PERSONAL_QUERY = /[?&](token|key|sig|signature|email|uid|user|userid|session|secret|auth|code)=/i;

const cases = EMAIL_TEMPLATES.flatMap((t) => t.samples.flatMap((s) => t.schemes.map((scheme) => ({ t, s, scheme, name: `${t.id} / ${s.id} / ${scheme}` }))));

describe("the registry", () => {
  it("has unique ids and every template has at least one sample", () => {
    const ids = EMAIL_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of EMAIL_TEMPLATES) expect(t.samples.length, t.id).toBeGreaterThan(0);
  });

  it("files every template under a known audience, and the preview lists them grouped in the audience order", () => {
    const order = AUDIENCES.map((a) => a.id);
    for (const t of EMAIL_TEMPLATES) expect(order, t.id).toContain(t.audience);
    const positions = PREVIEW_TEMPLATES.map((t) => order.indexOf(t.group));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(PREVIEW_GROUPS.map((g) => g.id)).toEqual(order.filter((id) => PREVIEW_TEMPLATES.some((t) => t.group === id)));
  });

  it("is the single list the preview reads", () => {
    expect(PREVIEW_TEMPLATES.map((t) => t.id).sort()).toEqual(EMAIL_TEMPLATES.map((t) => t.id).sort());
    for (const t of PREVIEW_TEMPLATES) expect(t.samples.map((s) => s.id)).toEqual(findTemplate(t.id)!.samples.map((s) => s.id));
  });
});

describe.each(cases)("$name", ({ t, s, scheme }) => {
  const mail = t.render(s.data, TEST_CTX);
  const visible = visibleText(mail.html);

  it("has a one-line subject of sensible length, and a title and language", () => {
    expect(mail.subject).not.toMatch(/[\r\n<>]/);
    expect(mail.subject.length).toBeGreaterThan(0);
    expect([...mail.subject].length).toBeLessThanOrEqual(100);
    expect(mail.html).toContain(`<title>${escapeHtml(mail.subject)}</title>`);
    expect(mail.html).toMatch(/<html lang="en-GB"/);
  });

  it("puts the declared preheader in the page as hidden text", () => {
    expect(mail.html).toContain(escapeHtml(t.preheader(s.data)));
  });

  it("declares its schemes honestly: dark only has no scheme switch, light and dark has one", () => {
    if (t.schemes.length === 1) expect(mail.html).not.toContain("prefers-color-scheme");
    else expect(mail.html).toContain("@media (prefers-color-scheme: dark)");
    expect(["light", "dark"]).toContain(scheme);
  });

  it("carries no script, form, remote stylesheet, tracking pixel or personal address", () => {
    expect(mail.html).not.toMatch(/<script|<iframe|<form|<link\b|@import|<video|<object|<embed/i);
    expect(mail.html).not.toMatch(/width="1"|height="1"|1x1|\btrack/i);
    for (const url of urlsIn(mail.html)) {
      if (url.startsWith("mailto:")) continue;
      expect(url, url).toMatch(/^https:\/\//);
      expect(url, url).toSatisfy((u: string) => u.startsWith(TEST_CTX.assetDir) || u.startsWith(TEST_CTX.appUrl));
      expect(url, url).not.toMatch(PERSONAL_QUERY);
      expect(url, url).not.toContain("#");
    }
  });

  it("only loads images and fonts from its own asset directory or the site", () => {
    for (const img of mail.html.matchAll(/<img\b[^>]*\bsrc="([^"]*)"/g)) {
      expect(img[1].startsWith(TEST_CTX.assetDir) || img[1].startsWith(TEST_CTX.appUrl), img[1]).toBe(true);
    }
    expect(mail.html).not.toMatch(/fonts\.googleapis|fonts\.gstatic|typekit|cdn\./i);
  });

  it("every paragraph and heading carries its own font", () => {
    const part = mail.html.slice(mail.html.indexOf("<body"));
    for (const tag of part.matchAll(/<(p|h1)\b([^>]*)>/g)) expect(tag[2], tag[0]).toMatch(/style="[^"]*font-family:/);
  });

  it("follows the house copy rules: no em or en dash, no banned word, no American spelling, never 'Sick'", () => {
    for (const where of [visible, mail.text, mail.subject, t.preheader(s.data)]) {
      expect(where).not.toMatch(/[–—]/);
      expect(where).not.toMatch(BANNED_WORDS);
      expect(where).not.toMatch(AMERICAN);
      expect(where).not.toMatch(/\bsick\b/i);
      expect(where).not.toMatch(/it'?s worth noting|in conclusion|great question|i'?d be happy/i);
    }
  });

  it("has a real plain-text part: no markup, wrapped, and the footer links match the page", () => {
    expect(mail.text.length).toBeGreaterThan(20);
    expect(mail.text).not.toMatch(/<[a-z/][^>]*>/i);
    for (const line of mail.text.split("\n")) expect(line.length, line).toBeLessThanOrEqual(72);
    if (mail.html.includes("Manage notifications")) expect(mail.text).toContain("Manage notifications:");
  });

  it("renders through the preview in both schemes it allows", () => {
    const preview = renderPreview(t.id, scheme, s.id);
    expect(preview.html.length).toBeGreaterThan(500);
    expect(urlsIn(preview.html).filter((u) => u.startsWith(PREVIEW_CONTEXT.assetDir) || u.startsWith("mailto:") || u.startsWith(PREVIEW_CONTEXT.appUrl)).length).toBe(urlsIn(preview.html).length);
  });
});
