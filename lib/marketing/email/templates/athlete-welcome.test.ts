import { describe, expect, it } from "vitest";
import { CONTACT_EMAIL } from "../../config";
import { MANAGE_PATH } from "../kit";
import { HOSTILE, TEST_CTX, urlsIn, visibleText, withoutBrandPictures } from "../kit/testing";
import { athleteWelcomeTemplate as template, type AthleteWelcomeData } from "./athlete-welcome";

const DATA: AthleteWelcomeData = { athleteName: "Sam Example", coachName: "Rae Example", linkStatus: "linked" };
const render = (data: AthleteWelcomeData) => template.render(data, TEST_CTX);
const flat = (t: string) => t.replace(/\s+/g, " ");
const tagsOf = (html: string) => [...html.matchAll(/<(?!br>)[a-z!/][^>]*>/gi)].map((m) => m[0]);

describe("athlete welcome", () => {
  const mail = render(DATA);

  it("is the early-access thank-you, addressed by first name, with the three next steps", () => {
    const text = visibleText(mail.html);
    expect(text).toContain("Thank you for joining the early access programme");
    expect(text).toContain("Hi Sam, your account is ready");
    expect(mail.text).toContain("1. Open the app");
    expect(mail.text).toContain("2. Log your first session");
    expect(mail.text).toMatch(/Tap Log, then Start a session/);
    expect(mail.text).toContain("3. Tell us what you find");
  });

  it("has a fixed subject with no name in it, and a fixed preheader", () => {
    expect(mail.subject).toBe("Welcome to the Sticks N Boulders early access programme");
    for (const data of [DATA, { athleteName: HOSTILE, coachName: HOSTILE, linkStatus: "linked" as const }]) expect(render(data).subject).toBe(mail.subject);
    expect(template.preheader(DATA)).toBe("Your account is ready. Here is how to log your first session.");
    expect(template.preheader(DATA)).not.toContain("Sam");
  });

  it("links the coach by first name only when the code linked one the coach can see", () => {
    expect(flat(mail.text)).toContain("You are linked to Rae, so they can see the sessions you log.");
    expect(flat(render({ ...DATA, linkStatus: "already-linked" }).text)).toContain("You are linked to Rae, so they can see the sessions you log.");
    expect(mail.text).not.toContain("Example");
  });

  it("bolds the coach's name in the HTML only, never in the plain text, subject or preheader", () => {
    expect(mail.html).toContain('You are linked to <strong style="font-weight:700;">Rae</strong>, so they can see the sessions you log.');
    expect(mail.html.match(/<strong\b/g)).toHaveLength(1);
    expect(mail.text).toContain("You are linked to Rae, so they can see the sessions you log.");
    expect(mail.text).not.toMatch(/\*|<strong/);
    expect(mail.subject).not.toContain("Rae");
    expect(template.preheader(DATA)).not.toContain("Rae");
    for (const data of [{ ...DATA, coachName: null, linkStatus: null }, { ...DATA, linkStatus: "linked-not-visible" as const }]) expect(render(data).html).not.toContain("<strong");
  });

  it("escapes a hostile coach name inside the bold run", () => {
    const html = render({ ...DATA, coachName: '<b>x</b>&"', linkStatus: "linked" }).html;
    expect(html).not.toContain("<b>x</b>");
    expect(html).toMatch(/<strong style="font-weight:700;">[^<]*&amp;&quot;<\/strong>/);
    expect(html.match(/<strong\b/g)).toHaveLength(1);
    expect(render({ ...DATA, coachName: HOSTILE }).html).not.toContain("<script");
  });

  it("says nothing about a coach, or about Today showing a plan, for no coach or a coach who cannot see the athlete yet", () => {
    for (const data of [
      { athleteName: "Sam Example", coachName: null, linkStatus: null },
      { athleteName: "Sam Example", coachName: "Rae Example", linkStatus: "linked-not-visible" },
      { athleteName: "Sam Example", coachName: "Rae Example", linkStatus: null },
    ] satisfies AthleteWelcomeData[]) {
      const text = flat(render(data).text);
      expect(text, JSON.stringify(data)).not.toContain("You are linked to");
      expect(text).not.toContain("they can see");
      expect(text).not.toContain("Rae");
      expect(text).not.toContain("Today shows what is planned");
      expect(text).toContain("Tap Log, then Start a session, and add your first exercise.");
    }
    expect(flat(mail.text)).toContain("Today shows what is planned for you.");
  });

  it("points at Today in the app and at the support address, with no personal token in either", () => {
    const urls = urlsIn(mail.html).filter((u) => !u.includes("fonts/"));
    expect(urls).toContain(`${TEST_CTX.appUrl}/today`);
    expect(urls).toContain(`mailto:${CONTACT_EMAIL}?subject=Sticks%20N%20Boulders%20help`);
    expect(mail.text).toContain(`Open Sticks N Boulders: ${TEST_CTX.appUrl}/today`);
    expect(flat(mail.text)).toContain(`Email ${CONTACT_EMAIL} and I will reply.`);
  });

  it("says why they got it and carries the controller details", () => {
    expect(flat(mail.text)).toContain("You are getting this because you created a Sticks N Boulders account with an early-access code.");
    expect(mail.text.replace(/\s+/g, " ")).toContain("Joey Pang, a sole trader trading as Sticks N Boulders");
  });

  // Design G5: the one place the app says which emails come and how to stop them. It must match what the
  // flusher can actually send to an athlete, and name no kind that goes only to a coach.
  it("discloses which emails come and how to switch them off, in both variants", () => {
    const withCoach = flat(mail.text);
    expect(withCoach).toContain("We will email you when Rae changes your program or comments on one of your clips, and a short summary on Sunday evenings if you trained that week.");
    expect(withCoach).toContain("You can switch any of these off in the app, under Me, then Email, or with the link at the bottom of any of them.");
    const alone = flat(render({ athleteName: "Sam", coachName: null, linkStatus: null }).text);
    expect(alone).toContain("We will email you a short summary on Sunday evenings if you trained that week, and when someone replies in a clip thread.");
    expect(alone).toContain("You can switch any of these off in the app");
    expect(alone).not.toContain("changes your program");
    for (const text of [withCoach, alone]) expect(text).not.toMatch(/athlete joins|finishes a session|clips are ready/i);
  });

  it("links the settings page once, in the footer, so the disclosure adds no second link", () => {
    expect(urlsIn(mail.html).filter((u) => u === `${TEST_CTX.appUrl}${MANAGE_PATH}`)).toHaveLength(1);
  });

  it("loads no picture but the header logo: no app screenshot, no pixel, no background image", () => {
    expect(withoutBrandPictures(mail.html)).not.toMatch(/<img\b/i);
    expect(mail.html).not.toContain("/email/app/");
    expect(mail.html).not.toMatch(/background(?:-image)?[:=]/i);
  });

  it("has a light design that adapts to dark", () => {
    expect(template.schemes).toEqual(["light", "dark"]);
    expect(mail.html).toContain("@media (prefers-color-scheme: dark)");
    expect(mail.html).toContain('bgcolor="#ffffff"');
  });

  it("makes nothing a person typed into markup, in either name", () => {
    const hostile = render({ athleteName: HOSTILE, coachName: HOSTILE, linkStatus: "linked" as const });
    const benign = render({ athleteName: "Sam", coachName: "Rae", linkStatus: "linked" });
    expect(tagsOf(hostile.html).length).toBe(tagsOf(benign.html).length);
    expect(hostile.html).not.toContain("<script");
    expect(hostile.subject).not.toMatch(/[\r\n<>]/);
    expect(hostile.text).not.toContain("\r");
  });

  it("keeps a very long name from running away: the greeting uses the first name, cut at 40 characters", () => {
    const long = render({ athleteName: "x".repeat(300), coachName: "y".repeat(300), linkStatus: "linked" });
    expect(long.text).toContain(`Hi ${"x".repeat(40)}, your account is ready`);
    expect(long.text).not.toContain("x".repeat(41));
  });

  it("falls back to a neutral greeting for a name with nothing usable in it", () => {
    expect(render({ athleteName: "<>", coachName: null, linkStatus: null }).text).toContain("Hi there, your account is ready");
  });

  it("promises nothing about price, caps, dates or scarcity", () => {
    expect(mail.text).not.toMatch(/[£$€]|\bfree\b|\bprice\b|\bcap\b|\blimited\b|\bhurry\b|\b20\d\d\b/i);
  });
});

describe("athlete welcome: no app picture", () => {
  it("has no screenshot and no example caption, with or without a coach", () => {
    for (const data of [DATA, { athleteName: "Sam Example", coachName: null, linkStatus: null } satisfies AthleteWelcomeData]) {
      const html = render(data).html;
      expect(withoutBrandPictures(html)).not.toMatch(/<img\b/i);
      expect(visibleText(html)).not.toContain("Example from the app");
    }
  });
});
