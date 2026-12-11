import { describe, expect, it } from "vitest";
import { CONTACT_EMAIL } from "../../config";
import { HOSTILE, MANAGE_CLAIM, TEST_CTX, urlsIn, visibleText } from "../kit/testing";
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

  it("says why they got it, promises no notification control, and carries the controller details", () => {
    expect(flat(mail.text)).toContain("You are getting this because you created a Sticks N Boulders account with an early-access code.");
    expect(flat(mail.text)).not.toMatch(MANAGE_CLAIM);
    expect(urlsIn(mail.html)).not.toContain(`${TEST_CTX.appUrl}/me`);
    expect(mail.text.replace(/\s+/g, " ")).toContain("Joey Pang, a sole trader trading as Sticks N Boulders");
  });

  it("loads at most the one app picture, from our own asset directory: no pixel, no background image", () => {
    const imgs = mail.html.match(/<img\b[^>]*>/gi) ?? [];
    expect(imgs).toHaveLength(1);
    expect(imgs[0]).toContain(`src="${TEST_CTX.assetDir}/app/`);
    expect(template.render(DATA, { ...TEST_CTX, appImages: false }).html).not.toMatch(/<img\b/i);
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

describe("athlete welcome: the app picture", () => {
  const NO_PICTURES = { ...TEST_CTX, appImages: false };
  const pictureOf = (html: string) => html.match(/<img src="([^"]*\/email\/app\/[^"]*)"[^>]*alt="([^"]*)"/);
  const caption = "Example from the app, with invented data.";

  it("shows Today when a coach who can see the athlete is linked, and the mid-session Log screen otherwise", () => {
    const withCoach = pictureOf(render(DATA).html);
    expect(withCoach?.[1]).toBe(`${TEST_CTX.assetDir}/app/app-today.png`);
    expect(withCoach?.[2]).toBe("The Today screen in Sticks N Boulders: today&#39;s lifts, a note from the coach and a Start today&#39;s session button.");
    expect(pictureOf(render({ ...DATA, linkStatus: "already-linked" }).html)?.[1]).toBe(`${TEST_CTX.assetDir}/app/app-today.png`);
    for (const data of [
      { athleteName: "Sam Example", coachName: null, linkStatus: null },
      { athleteName: "Sam Example", coachName: "Rae Example", linkStatus: "linked-not-visible" },
    ] satisfies AthleteWelcomeData[]) {
      expect(pictureOf(render(data).html)?.[1], JSON.stringify(data)).toBe(`${TEST_CTX.assetDir}/app/app-log-midsession.png`);
    }
  });

  it("captions it as an example, once, and links it to Today like the button", () => {
    const html = render(DATA).html;
    expect(visibleText(html)).toContain(caption);
    expect(html.split(caption)).toHaveLength(2);
    expect(urlsIn(html).filter((u) => u === `${TEST_CTX.appUrl}/today`).length).toBeGreaterThanOrEqual(2);
  });

  it("is whole without the picture: same words, same plain text, no picture", () => {
    for (const data of [DATA, { athleteName: "Sam Example", coachName: null, linkStatus: null } satisfies AthleteWelcomeData]) {
      const full = render(data);
      const bare = template.render(data, NO_PICTURES);
      expect(bare.html).not.toContain("/email/app/");
      expect(bare.text).toBe(full.text);
      expect(flat(visibleText(bare.html))).toBe(flat(visibleText(full.html).replace(caption, "")));
      expect(full.text).not.toContain(caption);
    }
  });
});
