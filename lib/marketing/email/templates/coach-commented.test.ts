import { describe, expect, it } from "vitest";
import { HOSTILE, MANAGE_CLAIM, TEST_CTX, urlsIn, visibleText, withoutBrandPictures } from "../kit/testing";
import { coachCommentedTemplate, type CoachCommentedData } from "./coach-commented";

const base = coachCommentedTemplate.samples[0].data as CoachCommentedData;
const render = (data: CoachCommentedData) => coachCommentedTemplate.render(data, TEST_CTX);
// Line breaks inside a multi-line value are legitimate <br>s; every other tag must match.
const tags = (html: string) => [...html.matchAll(/<\/?[a-z][a-z0-9]*/gi)].map((m) => m[0].toLowerCase()).filter((t) => t !== "<br");
const SECRET = "ZEBRA-SENTINEL-PHRASE";
const BUBBLE = /border-radius:4px 14px 14px 14px/;
/** The base data with n comments. */
const with_ = (n: number): CoachCommentedData => ({ ...base, comments: Array.from({ length: n }, (_, i) => `Comment number ${i + 1}.`) });

describe("coach-commented", () => {
  it("renders every sample", () => {
    for (const s of coachCommentedTemplate.samples) expect(render(s.data as CoachCommentedData).html.length, s.id).toBeGreaterThan(500);
  });

  it("makes a single comment the default, with real comment text in every sample and no snippet field", () => {
    expect(coachCommentedTemplate.samples[0].id).toBe("single-comment");
    for (const s of coachCommentedTemplate.samples) {
      const d = s.data as CoachCommentedData;
      expect(d.comments.length, s.id).toBeGreaterThan(0);
      expect(d as unknown as Record<string, unknown>, s.id).not.toHaveProperty("snippet");
      expect(d as unknown as Record<string, unknown>, s.id).not.toHaveProperty("newCount");
      expect(visibleText(render(d).html), s.id).toContain(d.comments[d.comments.length - 1].split("\n")[0].slice(0, 30));
    }
  });

  it("uses singular and plural wording, with the count derived from the comments", () => {
    const one = render(with_(1));
    expect(visibleText(one.html)).toContain("1 new comment from Reese");
    expect(visibleText(one.html)).not.toContain("1 new comments");
    const three = render(with_(3));
    expect(visibleText(three.html)).toContain("3 new comments from Reese");
    expect(three.text).toContain("3 new comments");
    expect(visibleText(render({ ...with_(1), kind: "reply" }).html)).toContain("1 new reply from Reese");
    expect(visibleText(render({ ...with_(4), kind: "reply" }).html)).toContain("4 new replies from Reese");
    // The count is the whole batch, even when fewer bubbles show.
    expect(visibleText(render(with_(7)).html)).toContain("7 new comments from Reese");
  });

  it("keeps an empty or blank batch sane: wording for one, no bubble, no 'and 0 more'", () => {
    for (const comments of [[], ["", "   \n "]]) {
      const mail = render({ ...base, comments });
      expect(visibleText(mail.html), JSON.stringify(comments)).toContain("1 new comment from Reese");
      expect(mail.html).not.toMatch(BUBBLE);
      expect(mail.text).not.toMatch(/^> /m);
      expect(visibleText(mail.html)).not.toMatch(/and \d+ more/);
      expect(mail.html).not.toMatch(/undefined|null|NaN/);
    }
    // A loosely typed caller that forgets the field entirely.
    const missing = { ...base, comments: undefined } as unknown as CoachCommentedData;
    expect(() => render(missing)).not.toThrow();
  });

  it("writes a subject of fixed words and the coach's first name", () => {
    expect(render(base).subject).toBe("Reese commented on your clip");
    expect(render({ ...base, kind: "reply" }).subject).toBe("Reese replied on your clip");
    expect(render(with_(3)).subject).toBe("3 new comments from Reese on your clip");
    expect(render({ ...with_(2), kind: "reply" }).subject).toBe("2 new replies from Reese on your clip");
    expect(render({ ...base, coachName: "" }).subject).toBe("Your coach commented on your clip");
    expect(render({ ...with_(3), coachName: "" }).subject).toBe("3 new comments from your coach on your clip");
  });

  it("keeps comment text, the exercise and the set out of the subject and preheader", () => {
    const d = { ...base, comments: [SECRET, `${SECRET}-2`] };
    const mail = render(d);
    const pre = coachCommentedTemplate.preheader(d);
    for (const where of [mail.subject, pre]) {
      expect(where).not.toContain(SECRET);
      expect(where).not.toContain(base.exercise);
      expect(where).not.toContain("180");
    }
    // Nor in the hidden preview line inside the page.
    const head = mail.html.slice(0, mail.html.indexOf("<table"));
    expect(head).not.toContain(SECRET);
  });

  it("shows the comment text in the body and the plain text, in a quoted bubble", () => {
    const mail = render({ ...base, comments: [SECRET] });
    expect(visibleText(mail.html)).toContain(SECRET);
    expect(mail.html).toMatch(BUBBLE);
    expect(mail.text).toContain(`> ${SECRET}`);
    expect(mail.html.slice(mail.html.indexOf("<body"))).toContain(`>Reese</`);
  });

  it("shows the latest three, oldest first, then 'and N more in the app'", () => {
    const comments = ["alpha-one", "bravo-two", "charlie-three", "delta-four", "echo-five"];
    const mail = render({ ...base, comments });
    const text = visibleText(mail.html);
    expect(text).not.toContain("alpha-one");
    expect(text).not.toContain("bravo-two");
    const at = ["charlie-three", "delta-four", "echo-five"].map((c) => text.indexOf(c));
    expect(at.every((i) => i > 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(text).toContain("and 2 more in the app");
    expect(mail.text).toContain("and 2 more in the app");
    expect(visibleText(render({ ...base, comments: comments.slice(0, 3) }).html)).not.toMatch(/and \d+ more/);
  });

  it("truncates a long comment to 280 characters and ends it with three full stops", () => {
    const long = "Keep your chest up through the hole and drive the knees out. ".repeat(10);
    const mail = render({ ...base, comments: [long] });
    const start = mail.text.indexOf("> ") + 2;
    const quoted = mail.text.slice(start, mail.text.indexOf("\n\n", start)).replace(/\n> /g, " ").replace(/\n/g, " ");
    expect(quoted.endsWith("...")).toBe(true);
    expect([...quoted].length).toBeLessThanOrEqual(283);
    expect(visibleText(mail.html)).not.toContain(long.trim());
    const exact = "x".repeat(280);
    expect(visibleText(render({ ...base, comments: [exact] }).html)).toContain(exact);
    expect(visibleText(render({ ...base, comments: [`${exact}y`] }).html)).not.toContain(`${exact}y`);
    expect(visibleText(render({ ...base, comments: ["Good depth."] }).html)).toContain("Good depth.");
  });

  it("keeps line breaks in a comment: <br> in the html, separate quoted lines in the text", () => {
    const mail = render({ ...base, comments: ["First line.\r\nSecond line.\n\nThird line."] });
    expect(mail.html).toContain("First line.<br>Second line.<br><br>Third line.");
    expect(mail.text).toMatch(/> First line\.\n> Second line\.\n> \n?> Third line\./);
  });

  it("escapes comment text: hostile strings stay inert, are never autolinked, and never reach the subject or preheader", () => {
    const harmless = render({ ...base, comments: ["plain words", "more plain words"] });
    const hostile = render({ ...base, comments: [HOSTILE, "See https://evil.example/x and mail me at a@evil.example"] });
    expect(tags(hostile.html)).toEqual(tags(harmless.html));
    expect(hostile.html).not.toContain("<script>alert(1)");
    expect(hostile.html).not.toMatch(/<img[^>]*onerror/);
    // The only links are ours: the text is never turned into an anchor.
    for (const url of urlsIn(hostile.html)) expect(url.startsWith(TEST_CTX.assetDir) || url.startsWith(TEST_CTX.appUrl), url).toBe(true);
    expect(hostile.html).not.toMatch(/href="[^"]*evil\.example/);
    expect(hostile.html).not.toMatch(/mailto:/);
    const d = { ...base, comments: [HOSTILE] };
    for (const where of [hostile.subject, coachCommentedTemplate.preheader(d)]) {
      expect(where).not.toMatch(/[\r\n<>"]/);
      expect(where).not.toContain("alert(1)");
      expect(where).not.toContain("attacker");
    }
  });

  it("keeps hostile names, exercise, set label and set id inert", () => {
    const harmless = render(base);
    for (const field of ["coachName", "exercise", "setLabel", "setId"] as const) {
      const mail = render({ ...base, [field]: HOSTILE });
      expect(tags(mail.html), field).toEqual(tags(harmless.html));
      expect(mail.html, field).not.toContain("<script>alert(1)");
      expect(mail.subject, field).not.toMatch(/[\r\n<>]/);
      for (const url of urlsIn(mail.html)) expect(url, `${field}: ${url}`).not.toMatch(/["'<> \r\n]/);
    }
  });

  it("builds the same address for every recipient, to the athlete's clip, with no token", () => {
    const mail = render(base);
    const links = urlsIn(mail.html).filter((u) => u.startsWith(TEST_CTX.appUrl));
    expect(links).toContain(`${TEST_CTX.appUrl}/history/clips/set_example_01`);
    expect(links).not.toContain(`${TEST_CTX.appUrl}/me`);
    for (const u of links) expect(u).not.toMatch(/[?#]/);
    expect(render(base).html).toBe(mail.html);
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
    for (const s of coachCommentedTemplate.samples) {
      const mail = render(s.data as CoachCommentedData);
      expect(visibleText(mail.html), s.id).toContain("To reply, open the app.");
      expect(mail.text, s.id).toContain("To reply, open the app.");
      for (const where of [visibleText(mail.html), mail.text.replace(/\s+/g, " ")]) {
        expect(where, s.id).not.toMatch(/does not reach|reach(es)? anyone|reply to this email|replying to this email/i);
        expect(where, s.id).not.toMatch(MANAGE_CLAIM);
      }
    }
    expect(coachCommentedTemplate.note).not.toMatch(/reaches nobody|does not reach/i);
  });

  it("states the facts in the plain-text part", () => {
    const text = render(base).text;
    expect(text).toContain("Back squat");
    expect(text).toContain("Set 3, 180 kg x 1, 8 Dec 2026");
    expect(text).toContain(`${TEST_CTX.appUrl}/history/clips/set_example_01`);
  });

  it("declares light and dark", () => {
    expect(coachCommentedTemplate.schemes).toEqual(["light", "dark"]);
    expect(render(base).html).toContain("@media (prefers-color-scheme: dark)");
  });
});

describe("coach commented: no app picture", () => {
  const CAPTION = "Example from the app, with invented data.";

  it("has no app picture and no example caption, in any sample", () => {
    for (const s of coachCommentedTemplate.samples) {
      const mail = render(s.data as CoachCommentedData);
      expect(withoutBrandPictures(mail.html), s.id).not.toMatch(/<img\b/i);
      expect(mail.html, s.id).not.toContain("/email/app/app-");
      expect(visibleText(mail.html), s.id).not.toContain(CAPTION);
    }
  });

  it("keeps the clip card: exercise, set label and date", () => {
    const text = visibleText(render(base).html);
    expect(text).toContain("Back squat");
    expect(text).toContain("Set 3, 180 kg x 1, 8 Dec 2026");
  });

  describe("textFree (Mackey F2: email 6 degrades)", () => {
    const free = (over: Partial<CoachCommentedData> = {}): CoachCommentedData => ({ ...base, comments: [SECRET, `${SECRET}-2`, `${SECRET}-3`], textFree: true, ...over });

    it("carries no comment text and no count anywhere, even when comments are passed", () => {
      const mail = render(free());
      const pre = coachCommentedTemplate.preheader(free());
      for (const where of [mail.html, mail.text, mail.subject, pre]) {
        expect(where).not.toContain(SECRET);
        expect(where).not.toMatch(/\b[0-9]+ new (comments|replies)/);
        expect(where).not.toMatch(/and \d+ more/);
      }
      expect(mail.html).not.toMatch(BUBBLE);
    });

    it("says a coach commented, and asks them to open the app", () => {
      const mail = render(free());
      expect(mail.subject).toBe("Reese commented on your clip");
      expect(visibleText(mail.html)).toContain("A new comment from Reese");
      expect(visibleText(mail.html)).toContain("Open the app to read it.");
      expect(mail.text).toContain("Open the app to read it.");
      expect(render(free({ coachName: "" })).subject).toBe("Your coach commented on your clip");
      expect(render(free({ kind: "reply" })).subject).toBe("Reese replied on your clip");
    });

    it("renders the same with no comments at all, and the default (not textFree) is unchanged", () => {
      expect(render(free({ comments: [] })).subject).toBe(render(free()).subject);
      expect(render({ ...base, textFree: false }).html).toBe(render(base).html);
    });
  });
});
