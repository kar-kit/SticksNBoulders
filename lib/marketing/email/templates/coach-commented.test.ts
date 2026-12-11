import { describe, expect, it } from "vitest";
import { HOSTILE, MANAGE_CLAIM, TEST_CTX, urlsIn, visibleText } from "../kit/testing";
import { coachCommentedTemplate, type CoachCommentedData } from "./coach-commented";

const base = coachCommentedTemplate.samples[0].data as CoachCommentedData;
const render = (data: CoachCommentedData) => coachCommentedTemplate.render(data, TEST_CTX);
// Line breaks inside a multi-line value are legitimate <br>s; every other tag must match.
const tags = (html: string) => [...html.matchAll(/<\/?[a-z][a-z0-9]*/gi)].map((m) => m[0].toLowerCase()).filter((t) => t !== "<br");
const SECRET = "ZEBRA-SENTINEL-PHRASE";

describe("coach-commented", () => {
  it("renders every sample", () => {
    for (const s of coachCommentedTemplate.samples) expect(render(s.data as CoachCommentedData).html.length, s.id).toBeGreaterThan(500);
  });

  it("makes the content-free sample the default and the snippet one a variant", () => {
    expect(coachCommentedTemplate.samples[0].id).toBe("single-comment");
    expect((coachCommentedTemplate.samples[0].data as CoachCommentedData).snippet).toBeNull();
    // G1 is Joey's decision. Until he answers, every sample but the one variant is content-free, and so is any data with no snippet.
    for (const s of coachCommentedTemplate.samples.filter((x) => x.id !== "with-snippet")) expect((s.data as CoachCommentedData).snippet, s.id).toBeNull();
    const { snippet: _omitted, ...noSnippet } = base;
    expect(visibleText(render(noSnippet as CoachCommentedData).html)).not.toContain("Depth looks good");
    const variant = coachCommentedTemplate.samples.find((s) => s.id === "with-snippet");
    expect(typeof (variant!.data as CoachCommentedData).snippet).toBe("string");
  });

  it("uses singular and plural wording for comments and replies", () => {
    const one = render({ ...base, newCount: 1 });
    expect(visibleText(one.html)).toContain("1 new comment from Reese");
    expect(visibleText(one.html)).not.toContain("1 new comments");
    const three = render({ ...base, newCount: 3 });
    expect(visibleText(three.html)).toContain("3 new comments from Reese");
    expect(three.text).toContain("3 new comments");
    const reply = render({ ...base, kind: "reply", newCount: 1 });
    expect(visibleText(reply.html)).toContain("1 new reply from Reese");
    expect(visibleText(render({ ...base, kind: "reply", newCount: 4 }).html)).toContain("4 new replies from Reese");
  });

  it("keeps a bad count sane", () => {
    for (const newCount of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(visibleText(render({ ...base, newCount }).html), String(newCount)).toContain("1 new comment from Reese");
    }
    expect(visibleText(render({ ...base, newCount: 2.9 }).html)).toContain("2 new comments");
  });

  it("writes a subject of fixed words and the coach's first name", () => {
    expect(render(base).subject).toBe("Reese commented on your clip");
    expect(render({ ...base, kind: "reply" }).subject).toBe("Reese replied on your clip");
    expect(render({ ...base, newCount: 3 }).subject).toBe("3 new comments from Reese on your clip");
    expect(render({ ...base, kind: "reply", newCount: 2 }).subject).toBe("2 new replies from Reese on your clip");
    expect(render({ ...base, coachName: "" }).subject).toBe("Your coach commented on your clip");
    expect(render({ ...base, coachName: "", newCount: 3 }).subject).toBe("3 new comments from your coach on your clip");
  });

  it("keeps the subject and preheader free of the exercise, the set and any comment text", () => {
    const d = { ...base, snippet: SECRET };
    const mail = render(d);
    const pre = coachCommentedTemplate.preheader(d);
    for (const where of [mail.subject, pre]) {
      expect(where).not.toContain(SECRET);
      expect(where).not.toContain(base.exercise);
      expect(where).not.toContain("180");
    }
  });

  it("shows no comment text anywhere when the snippet is null, absent, empty or blank", () => {
    for (const snippet of [null, undefined, "", "   \n "]) {
      const mail = render({ ...base, snippet });
      expect(mail.html, String(snippet)).not.toMatch(/&gt;|border-radius:4px 14px 14px 14px/);
      expect(mail.text).not.toMatch(/^> /m);
    }
    // Even a stray body or text field on a loosely typed caller never reaches the page.
    const stray = { ...base, snippet: null, body: SECRET, text: SECRET, comment: SECRET } as unknown as CoachCommentedData;
    const mail = render(stray);
    for (const where of [mail.html, mail.text, mail.subject, coachCommentedTemplate.preheader(stray)]) expect(where).not.toContain(SECRET);
  });

  it("shows the snippet in the body and text only, never in the subject or preheader", () => {
    const d = { ...base, snippet: SECRET };
    const mail = render(d);
    expect(visibleText(mail.html)).toContain(SECRET);
    expect(mail.text).toContain(SECRET);
    expect(mail.subject).not.toContain(SECRET);
    expect(coachCommentedTemplate.preheader(d)).not.toContain(SECRET);
    expect(mail.html.slice(mail.html.indexOf("<body"))).toContain(`>Reese</`);
  });

  it("truncates a long snippet to 140 characters and ends it with three full stops", () => {
    const long = "Keep your chest up through the hole and drive the knees out. ".repeat(10);
    const mail = render({ ...base, snippet: long });
    // The text layout wraps long lines, so read from the quote marker to the blank line after it.
    const start = mail.text.indexOf("> ") + 2;
    const quoted = mail.text.slice(start, mail.text.indexOf("\n\n", start)).replace(/\n/g, " ");
    expect(quoted.endsWith("...")).toBe(true);
    expect([...quoted].length).toBeLessThanOrEqual(143);
    expect(visibleText(mail.html)).not.toContain(long.trim());
    const short = "Good depth.";
    expect(visibleText(render({ ...base, snippet: short }).html)).toContain(short);
  });

  it("escapes the snippet", () => {
    const harmless = render({ ...base, snippet: "plain words" });
    const hostile = render({ ...base, snippet: HOSTILE });
    expect(tags(hostile.html)).toEqual(tags(harmless.html));
    expect(hostile.html).not.toContain("<script>alert(1)");
    expect(hostile.html).not.toMatch(/<img[^>]*onerror/);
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
    expect(mail.html.match(/<img\b[^>]*>/gi) ?? []).toHaveLength(1); // the one app picture, from our asset directory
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

describe("coach commented: the app picture", () => {
  const CAPTION = "Example from the app, with invented data.";
  const imgs = (html: string) => html.match(/<img\b[^>]*>/gi) ?? [];

  it("is app-feedback with the manifest's alt text, captioned as an example, before the button", () => {
    const mail = render(base);
    const found = imgs(mail.html);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`src="${TEST_CTX.assetDir}/app/app-feedback.png"`);
    expect(found[0]).toContain('alt="Coach feedback in the app: the coach&#39;s comment on a squat clip and the athlete&#39;s reply underneath."');
    expect(found[0]).toContain('width="300" height="585"');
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
    for (const s of coachCommentedTemplate.samples) {
      const full = coachCommentedTemplate.render(s.data, TEST_CTX);
      const bare = coachCommentedTemplate.render(s.data, { ...TEST_CTX, appImages: false });
      expect(imgs(bare.html), s.id).toHaveLength(0);
      expect(bare.text, s.id).toBe(full.text);
      expect(full.text).not.toContain(CAPTION);
      expect(visibleText(full.html).replace(CAPTION, "").replace(/\s+/g, " "), s.id).toBe(visibleText(bare.html).replace(/\s+/g, " "));
    }
  });
});
