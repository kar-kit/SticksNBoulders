import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HOSTILE, MANAGE_CLAIM, TEST_CTX, urlsIn, visibleText, withoutBrandPictures } from "../kit/testing";
import { athleteRepliedTemplate, type AthleteRepliedData } from "./athlete-replied";

const base = athleteRepliedTemplate.samples[0].data as AthleteRepliedData;
const render = (data: AthleteRepliedData) => athleteRepliedTemplate.render(data, TEST_CTX);
// Line breaks inside a multi-line value are legitimate <br>s; every other tag must match.
const tags = (html: string) => [...html.matchAll(/<\/?[a-z][a-z0-9]*/gi)].map((m) => m[0].toLowerCase()).filter((t) => t !== "<br");
const SECRET = "ZEBRA-SENTINEL-PHRASE";
const BUBBLE = /border-radius:4px 14px 14px 14px/;
/** The base data with n replies. */
const with_ = (n: number): AthleteRepliedData => ({ ...base, replies: Array.from({ length: n }, (_, i) => `Reply number ${i + 1}.`) });

describe("athlete-replied", () => {
  it("renders every sample", () => {
    for (const s of athleteRepliedTemplate.samples) expect(render(s.data as AthleteRepliedData).html.length, s.id).toBeGreaterThan(500);
  });

  it("has real reply text in every sample, and no count or snippet field to drift from it", () => {
    for (const s of athleteRepliedTemplate.samples) {
      const d = s.data as AthleteRepliedData;
      expect(d.replies.length, s.id).toBeGreaterThan(0);
      expect(d as unknown as Record<string, unknown>, s.id).not.toHaveProperty("newCount");
      expect(d as unknown as Record<string, unknown>, s.id).not.toHaveProperty("snippet");
      expect(visibleText(render(d).html), s.id).toContain(d.replies[d.replies.length - 1].split("\n")[0].slice(0, 30));
    }
  });

  it("documents the consent rule where a producer will read it: header, note", () => {
    const src = readFileSync(path.join(import.meta.dirname, "athlete-replied.ts"), "utf8");
    expect(src).toMatch(/health-gated data/i);
    expect(src).toMatch(/CANNOT CHECK CONSENT/);
    expect(src).toMatch(/consent is held or the gate is off/);
    expect(athleteRepliedTemplate.note).toMatch(/health-gated/);
    expect(athleteRepliedTemplate.note).toMatch(/cannot check consent/i);
  });

  it("shows the reply text in the body and the plain text, in a quoted bubble", () => {
    const mail = render({ ...base, replies: [SECRET] });
    expect(visibleText(mail.html)).toContain(SECRET);
    expect(mail.html).toMatch(BUBBLE);
    expect(mail.text).toContain(`> ${SECRET}`);
  });

  it("keeps reply text out of the subject and preheader, for any number of replies", () => {
    for (const replies of [[SECRET], [SECRET, `${SECRET}-2`, `${SECRET}-3`, `${SECRET}-4`], [HOSTILE]]) {
      const d = { ...base, replies };
      const mail = render(d);
      const pre = athleteRepliedTemplate.preheader(d);
      for (const where of [mail.subject, pre]) {
        expect(where).not.toContain(SECRET);
        expect(where).not.toMatch(/[\r\n<>"]/);
        expect(where).not.toContain("attacker");
      }
      expect(mail.html.slice(0, mail.html.indexOf("<table"))).not.toContain(SECRET);
    }
  });

  it("uses singular and plural wording, with the count derived from the replies", () => {
    expect(visibleText(render(with_(1)).html)).toContain("1 new reply from Maya");
    expect(visibleText(render(with_(1)).html)).not.toContain("1 new replies");
    const three = render(with_(3));
    expect(visibleText(three.html)).toContain("3 new replies from Maya");
    expect(three.text).toContain("3 new replies");
    expect(visibleText(render(with_(6)).html)).toContain("6 new replies from Maya");
  });

  it("shows the latest three, oldest first, then 'and N more in the app'", () => {
    const replies = ["alpha-one", "bravo-two", "charlie-three", "delta-four", "echo-five"];
    const mail = render({ ...base, replies });
    const text = visibleText(mail.html);
    expect(text).not.toContain("alpha-one");
    expect(text).not.toContain("bravo-two");
    const at = ["charlie-three", "delta-four", "echo-five"].map((c) => text.indexOf(c));
    expect(at.every((i) => i > 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(text).toContain("and 2 more in the app");
    expect(mail.text).toContain("and 2 more in the app");
    expect(visibleText(render({ ...base, replies: replies.slice(0, 3) }).html)).not.toMatch(/and \d+ more/);
  });

  it("truncates a long reply to 280 characters and ends it with three full stops", () => {
    const long = "I will brace earlier and keep the bar over mid-foot on every rep. ".repeat(10);
    const mail = render({ ...base, replies: [long] });
    const start = mail.text.indexOf("> ") + 2;
    const quoted = mail.text.slice(start, mail.text.indexOf("\n\n", start)).replace(/\n> /g, " ").replace(/\n/g, " ");
    expect(quoted.endsWith("...")).toBe(true);
    expect([...quoted].length).toBeLessThanOrEqual(283);
    expect(visibleText(mail.html)).not.toContain(long.trim());
  });

  it("keeps line breaks in a reply: <br> in the html, separate quoted lines in the text", () => {
    const mail = render({ ...base, replies: ["First line.\r\nSecond line."] });
    expect(mail.html).toContain("First line.<br>Second line.");
    expect(mail.text).toMatch(/> First line\.\n> Second line\./);
  });

  it("escapes reply text: hostile strings stay inert and are never autolinked", () => {
    const harmless = render({ ...base, replies: ["plain words", "more plain words"] });
    const hostile = render({ ...base, replies: [HOSTILE, "See https://evil.example/x and mail me at a@evil.example"] });
    expect(tags(hostile.html)).toEqual(tags(harmless.html));
    expect(hostile.html).not.toContain("<script>alert(1)");
    expect(hostile.html).not.toMatch(/<img[^>]*onerror/);
    for (const url of urlsIn(hostile.html)) expect(url.startsWith(TEST_CTX.assetDir) || url.startsWith(TEST_CTX.appUrl), url).toBe(true);
    expect(hostile.html).not.toMatch(/href="[^"]*evil\.example/);
    expect(hostile.html).not.toMatch(/mailto:/);
  });

  it("keeps an empty or blank batch sane: wording for one, no bubble, no 'and 0 more'", () => {
    for (const replies of [[], ["", "  \n "]]) {
      const mail = render({ ...base, replies });
      expect(visibleText(mail.html), JSON.stringify(replies)).toContain("1 new reply from Maya");
      expect(mail.html).not.toMatch(BUBBLE);
      expect(mail.text).not.toMatch(/^> /m);
      expect(visibleText(mail.html)).not.toMatch(/and \d+ more/);
      expect(mail.html).not.toMatch(/undefined|null|NaN/);
    }
    expect(() => render({ ...base, replies: undefined } as unknown as AthleteRepliedData)).not.toThrow();
  });

  it("writes a subject of fixed words and the athlete's first name", () => {
    expect(render(base).subject).toBe("Maya replied on a clip");
    expect(render(with_(3)).subject).toBe("3 new replies from Maya on a clip");
    expect(render({ ...base, athleteName: "" }).subject).toBe("Your athlete replied on a clip");
  });

  it("keeps the exercise and set out of the subject and preheader", () => {
    const pre = athleteRepliedTemplate.preheader(base);
    for (const where of [render(base).subject, pre]) {
      expect(where).not.toContain(base.exercise);
      expect(where).not.toContain("180");
    }
  });

  it("keeps hostile names, exercise, set label and set id inert", () => {
    const harmless = render(base);
    for (const field of ["athleteName", "exercise", "setLabel", "setId"] as const) {
      const mail = render({ ...base, [field]: HOSTILE });
      expect(tags(mail.html), field).toEqual(tags(harmless.html));
      expect(mail.html, field).not.toContain("<script>alert(1)");
      expect(mail.subject, field).not.toMatch(/[\r\n<>]/);
      for (const url of urlsIn(mail.html)) expect(url, `${field}: ${url}`).not.toMatch(/["'<> \r\n]/);
    }
  });

  it("links to the coach's thread route, the same for everyone, with no token", () => {
    const mail = render(base);
    const links = urlsIn(mail.html).filter((u) => u.startsWith(TEST_CTX.appUrl));
    expect(links).toContain(`${TEST_CTX.appUrl}/coach/replies/set_example_01`);
    expect(links).not.toContain(`${TEST_CTX.appUrl}/me`);
    for (const u of links) expect(u).not.toMatch(/[?#]/);
    expect(mail.html).not.toMatch(/mailto:/);
  });

  it("carries no tracking: no pixel, no script, only fonts and the site's own addresses", () => {
    const mail = render(base);
    expect(mail.html).not.toMatch(/<script|width="1"|height="1"|\btrack/i);
    expect(withoutBrandPictures(mail.html).match(/<img\b[^>]*>/gi) ?? []).toHaveLength(0); // no app picture: Joey's review, 2026-12-11
    for (const url of urlsIn(mail.html)) expect(url.startsWith(TEST_CTX.assetDir) || url.startsWith(TEST_CTX.appUrl), url).toBe(true);
  });

  // Wendy 5, Kyle 7: whether a reply by email reaches anyone is undecided (design G3), so no template
  // says it does or does not. It says how to reply: in the app.
  it("says 'To reply, open the app' in html and text, promises no reply route, and promises no notification control", () => {
    for (const s of athleteRepliedTemplate.samples) {
      const mail = render(s.data as AthleteRepliedData);
      expect(visibleText(mail.html), s.id).toContain("To reply, open the app.");
      expect(mail.text, s.id).toContain("To reply, open the app.");
      for (const where of [visibleText(mail.html), mail.text.replace(/\s+/g, " ")]) {
        expect(where, s.id).not.toMatch(/does not reach|reach(es)? anyone|reply to this email|replying to this email/i);
        expect(where, s.id).not.toMatch(MANAGE_CLAIM);
      }
    }
    expect(athleteRepliedTemplate.note).not.toMatch(/reaches nobody|does not reach/i);
  });

  it("states the facts in the plain-text part", () => {
    const text = render(base).text;
    expect(text).toContain("Back squat");
    expect(text).toContain("Set 3, 180 kg x 1, 8 Dec 2026");
    expect(text).toContain(`${TEST_CTX.appUrl}/coach/replies/set_example_01`);
  });

  it("declares light and dark", () => {
    expect(athleteRepliedTemplate.schemes).toEqual(["light", "dark"]);
    expect(render(base).html).toContain("@media (prefers-color-scheme: dark)");
  });
});

describe("athlete replied: no app picture", () => {
  const CAPTION = "Example from the app, with invented data.";

  it("has no app picture and no example caption, in any sample", () => {
    for (const s of athleteRepliedTemplate.samples) {
      const mail = render(s.data as AthleteRepliedData);
      expect(withoutBrandPictures(mail.html), s.id).not.toMatch(/<img\b/i);
      expect(mail.html, s.id).not.toContain("/email/app/app-");
      expect(visibleText(mail.html), s.id).not.toContain(CAPTION);
    }
  });
});
