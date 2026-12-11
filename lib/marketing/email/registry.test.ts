import { describe, expect, it } from "vitest";
import { escapeHtml } from "./escape";
import { AUDIENCES, MANAGE_NOTIFICATIONS_LIVE, MANAGE_PATH } from "./kit";
import { MANAGE_CLAIM, PROMOTIONAL, TEST_CTX, urlsIn, visibleText } from "./kit/testing";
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

// Not built on the kit footer: the two early-access emails (lib/marketing/email/notification.ts, auto-reply.ts).
const LEGACY_NO_MANAGE = new Set(["auto-reply", "notification"]);

const flat = (t: string) => t.replace(/\s+/g, " ");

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

/** Every ISO instant (with a time of day) anywhere in the data of a sample. */
function instantsIn(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (typeof value === "string") {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) into.add(value);
  } else if (Array.isArray(value)) {
    for (const v of value) instantsIn(v, into);
  } else if (value !== null && typeof value === "object") {
    for (const v of Object.values(value)) instantsIn(v, into);
  }
  return into;
}

// Two templates that claim the same instant for the same fixture person read as one fact when the
// dashboard samples are looked at side by side, and they can contradict (3 clips here, 1 there).
// The comment pair is one thread by design: a coach comment and the athlete reply on the same set.
const SHARED_THREAD = new Set(["athlete-replied", "coach-commented"]);

describe("sample timestamps", () => {
  it("no two templates share an instant, apart from the two halves of one comment thread", () => {
    const owners = new Map<string, Set<string>>();
    for (const t of EMAIL_TEMPLATES) {
      for (const sample of t.samples) {
        for (const instant of instantsIn(sample.data)) owners.set(instant, (owners.get(instant) ?? new Set()).add(t.id));
      }
    }
    for (const [instant, ids] of owners) {
      if (ids.size > 1 && [...ids].every((id) => SHARED_THREAD.has(id))) continue;
      expect(ids.size, `${instant} is claimed by ${[...ids].join(", ")}`).toBe(1);
    }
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
    // wrap() keeps a word longer than the width whole, so a long address on its own line is allowed to pass 72.
    for (const line of mail.text.split("\n")) if (line.includes(" ")) expect(line.length, line).toBeLessThanOrEqual(72);
  });

  // The control exists now (Email in Me, /me/email, signed one-click unsubscribe), so the footer may say so
  // and must say it the same way everywhere: one link to MANAGE_PATH in the page and in the text. The
  // subject and preheader still promise nothing, and the footer line is the only place that says so.
  it("carries one manage line to the settings page (kit templates), and promises nothing in the subject or preheader", () => {
    expect(MANAGE_NOTIFICATIONS_LIVE).toBe(true);
    const manage = `${TEST_CTX.appUrl}${MANAGE_PATH}`;
    if (LEGACY_NO_MANAGE.has(t.id)) {
      // The early-access path predates the kit and sends its own footer. It is not a notification email.
      expect(urlsIn(mail.html)).not.toContain(manage);
    } else {
      expect(urlsIn(mail.html).filter((u) => u === manage)).toHaveLength(1);
      expect(mail.text.split(manage)).toHaveLength(2);
      expect(visible).toContain("Manage email notifications");
    }
    for (const where of [mail.subject, t.preheader(s.data)]) expect(where).not.toMatch(MANAGE_CLAIM);
  });

  it("renders through the preview in both schemes it allows", () => {
    const preview = renderPreview(t.id, scheme, s.id);
    expect(preview.html.length).toBeGreaterThan(500);
    // The dashboard shows the same footer a recipient gets, link included.
    expect(preview.html.includes(`${PREVIEW_CONTEXT.appUrl}${MANAGE_PATH}`)).toBe(!LEGACY_NO_MANAGE.has(t.id));
    expect(urlsIn(preview.html).filter((u) => u.startsWith(PREVIEW_CONTEXT.assetDir) || u.startsWith("mailto:") || u.startsWith(PREVIEW_CONTEXT.appUrl)).length).toBe(urlsIn(preview.html).length);
  });
});

/**
 * Service messages must stay service messages (design E4, Mackey 7): a weekly digest or a
 * welcome that sells, invites a friend or announces a feature is direct marketing under PECR
 * and needs consent. These are the two the council named. Add an id here when another
 * template is scheduled or unsolicited. A link may go to the app or a mailto, nowhere else.
 */
const SERVICE_ONLY = ["athlete-welcome", "weekly-summary"] as const;

describe("service-only templates carry no promotional phrasing or link", () => {
  it("names templates that exist (the weekly joins when its branch is merged)", () => {
    expect(EMAIL_TEMPLATES.some((t) => t.id === "athlete-welcome")).toBe(true);
    for (const id of SERVICE_ONLY) {
      const t = findTemplate(id);
      if (t === undefined) continue;
      expect(t.id).toBe(id);
    }
  });

  it("the PROMOTIONAL list catches what it is for, so an empty match is not a broken pattern", () => {
    for (const phrase of ["Upgrade to Pro", "Refer a friend", "Invite a friend", "A special offer", "10% discount", "Try our new feature", "Sign up for the newsletter", "Limited time"]) {
      expect(phrase, phrase).toMatch(PROMOTIONAL);
    }
    for (const phrase of ["Heaviest set", "Open your week", "You did 3 sessions", "Tell us what you find"]) expect(phrase, phrase).not.toMatch(PROMOTIONAL);
  });

  for (const id of SERVICE_ONLY) {
    const t = findTemplate(id);
    if (t === undefined) continue;
    for (const s of t.samples) {
      for (const scheme of t.schemes) {
        it(`${id} / ${s.id} / ${scheme}`, () => {
          const mail = t.render(s.data, TEST_CTX);
          for (const where of [visibleText(mail.html), flat(mail.text), mail.subject, t.preheader(s.data)]) expect(where).not.toMatch(PROMOTIONAL);
          for (const url of urlsIn(mail.html).filter((u) => !u.startsWith(TEST_CTX.assetDir))) {
            expect(url.startsWith(TEST_CTX.appUrl) || url.startsWith("mailto:"), url).toBe(true);
          }
        });
      }
    }
  }
});
