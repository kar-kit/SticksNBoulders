import { describe, expect, it } from "vitest";
import { HOSTILE, MANAGE_CLAIM, TEST_CTX, urlsIn, visibleText } from "../kit/testing";
import { athleteRepliedTemplate, type AthleteRepliedData } from "./athlete-replied";

const base = athleteRepliedTemplate.samples[0].data as AthleteRepliedData;
const render = (data: AthleteRepliedData) => athleteRepliedTemplate.render(data, TEST_CTX);
// Line breaks inside a multi-line value are legitimate <br>s; every other tag must match.
const tags = (html: string) => [...html.matchAll(/<\/?[a-z][a-z0-9]*/gi)].map((m) => m[0].toLowerCase()).filter((t) => t !== "<br");
const SECRET = "ZEBRA-SENTINEL-PHRASE";

describe("athlete-replied", () => {
  it("renders every sample", () => {
    for (const s of athleteRepliedTemplate.samples) expect(render(s.data as AthleteRepliedData).html.length, s.id).toBeGreaterThan(500);
  });

  it("has no text field in its input type: a body, snippet or comment is rejected by the compiler", () => {
    const withBody: AthleteRepliedData = {
      ...base,
      // @ts-expect-error the type has no body field, so the athlete's words cannot be passed in
      body: SECRET,
    };
    const withSnippet: AthleteRepliedData = {
      ...base,
      // @ts-expect-error the type has no snippet field
      snippet: SECRET,
    };
    const withText: AthleteRepliedData = {
      ...base,
      // @ts-expect-error the type has no text field
      text: SECRET,
    };
    expect([withBody, withSnippet, withText]).toHaveLength(3);
  });

  it("never renders comment text, even if a loosely typed caller passes some", () => {
    const stray = { ...base, body: SECRET, snippet: SECRET, text: SECRET, comment: SECRET, message: SECRET } as unknown as AthleteRepliedData;
    const mail = render(stray);
    for (const [where, value] of [
      ["html", mail.html],
      ["text", mail.text],
      ["subject", mail.subject],
      ["preheader", athleteRepliedTemplate.preheader(stray)],
    ]) expect(value, where).not.toContain(SECRET);
  });

  it("uses singular and plural wording", () => {
    expect(visibleText(render({ ...base, newCount: 1 }).html)).toContain("1 new reply from Maya");
    expect(visibleText(render({ ...base, newCount: 1 }).html)).not.toContain("1 new replies");
    const three = render({ ...base, newCount: 3 });
    expect(visibleText(three.html)).toContain("3 new replies from Maya");
    expect(three.text).toContain("3 new replies");
  });

  it("keeps a bad count sane", () => {
    for (const newCount of [0, -1, Number.NaN]) expect(visibleText(render({ ...base, newCount }).html), String(newCount)).toContain("1 new reply from Maya");
  });

  it("writes a subject of fixed words and the athlete's first name", () => {
    expect(render(base).subject).toBe("Maya replied on a clip");
    expect(render({ ...base, newCount: 3 }).subject).toBe("3 new replies from Maya on a clip");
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
    expect(mail.html.match(/<img\b[^>]*>/gi) ?? []).toHaveLength(1); // the one app picture, from our asset directory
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

describe("athlete replied: the app picture", () => {
  const CAPTION = "Example from the app, with invented data.";
  const imgs = (html: string) => html.match(/<img\b[^>]*>/gi) ?? [];

  it("is app-coach-clip-thread with the manifest's alt text, captioned as an example, before the button", () => {
    const mail = render(base);
    const found = imgs(mail.html);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`src="${TEST_CTX.assetDir}/app/app-coach-clip-thread.png"`);
    expect(found[0]).toContain('alt="A clip open in the coach&#39;s dialog, with the athlete&#39;s note and the comment thread beside it."');
    expect(found[0]).toContain('width="600" height="451"');
    const text = visibleText(mail.html);
    expect(text).toContain(CAPTION);
    expect(text.indexOf(CAPTION)).toBeLessThan(text.lastIndexOf("Open the thread")); // the button, not the sentence above
  });

  it("links the picture to the same thread address as the button, with no token", () => {
    const html = render(base).html;
    const thread = urlsIn(html).filter((u) => u.startsWith(TEST_CTX.appUrl) && !u.startsWith(TEST_CTX.assetDir));
    expect(new Set(thread).size).toBe(1);
    expect(thread.length).toBeGreaterThanOrEqual(2);
    for (const u of urlsIn(html).filter((x) => x.includes("/email/app/"))) expect(u).not.toMatch(/[?#]/);
  });

  it("is whole without it, adds nothing to the plain text, and a figure in it is never the reader's", () => {
    for (const s of athleteRepliedTemplate.samples) {
      const full = athleteRepliedTemplate.render(s.data, TEST_CTX);
      const bare = athleteRepliedTemplate.render(s.data, { ...TEST_CTX, appImages: false });
      expect(imgs(bare.html), s.id).toHaveLength(0);
      expect(bare.text, s.id).toBe(full.text);
      expect(full.text).not.toContain(CAPTION);
      expect(visibleText(full.html).replace(CAPTION, "").replace(/\s+/g, " "), s.id).toBe(visibleText(bare.html).replace(/\s+/g, " "));
    }
  });
});
