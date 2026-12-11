import { describe, expect, it } from "vitest";
import { HOSTILE, MANAGE_CLAIM, TEST_CTX, urlsIn, visibleText, withoutBrandPictures } from "../kit/testing";
import { coachAthleteJoinedTemplate as template, type CoachAthleteJoinedData } from "./coach-athlete-joined";

const DATA: CoachAthleteJoinedData = { athleteName: "Sam Example", joinedAt: "2026-11-23T09:10:00.000Z" };
const render = (data: CoachAthleteJoinedData) => template.render(data, TEST_CTX);
const flat = (t: string) => t.replace(/\s+/g, " ");
const tagsOf = (html: string) => [...html.matchAll(/<(?!br>)[a-z!/][^>]*>/gi)].map((m) => m[0]);

describe("coach: athlete joined", () => {
  const mail = render(DATA);

  it("names the athlete by first name in the subject and the headline", () => {
    expect(mail.subject).toBe("Sam has joined using your code");
    expect(visibleText(mail.html)).toContain("Sam has joined using your code");
    expect(template.preheader(DATA)).toBe("They are on your roster now.");
  });

  it("summarises the athlete and when the code was used, in UK time", () => {
    expect(mail.text).toContain("Athlete: Sam Example");
    expect(mail.text).toContain("Joined: 23 Nov 2026, 09:10 UK time");
  });

  it("does not disclose the code label, a count of unused codes, or offer more codes (council: Mackey 2, Wendy 6 and 8)", () => {
    expect(Object.keys(DATA).sort()).toEqual(["athleteName", "joinedAt"]);
    for (const data of [DATA, { ...DATA, codeLabel: "Gym crew", codesLeft: 0 }]) {
      const text = flat(render(data as CoachAthleteJoinedData).text);
      expect(text).not.toMatch(/code label|gym crew|codes left|unused code|last code|want more|reply to this email/i);
    }
  });

  it("has a button to the roster and nothing personal in any address", () => {
    expect(mail.text).toContain(`Open your roster: ${TEST_CTX.appUrl}/coach/roster`);
    const urls = urlsIn(mail.html).filter((u) => !u.includes("fonts/"));
    expect(urls).toContain(`${TEST_CTX.appUrl}/coach/roster`);
    expect(urls).not.toContain(`${TEST_CTX.appUrl}/me`);
    for (const u of urls) expect(u).not.toMatch(/[?&]/);
  });

  it("does not carry the athlete's address, and loads at most the one app picture", () => {
    expect(visibleText(mail.html)).not.toMatch(/@/);
    expect(withoutBrandPictures(mail.html).match(/<img\b/gi) ?? []).toHaveLength(1);
    expect(withoutBrandPictures(template.render(DATA, { ...TEST_CTX, appImages: false }).html)).not.toMatch(/<img\b/i);
    expect(mail.text).not.toMatch(/@/);
  });

  it("has no variant for a link that did not complete: the design sends nothing unless the athlete is linked", () => {
    expect(template.samples.map((x) => x.id)).toEqual(["default", "long-name"]);
    expect(flat(mail.text)).toContain("they are on your roster now");
    expect(template.note).toMatch(/only when the athlete is linked/);
    for (const x of template.samples) expect(flat(template.render(x.data, TEST_CTX).text)).not.toMatch(/did not complete|sort it out|needs a look/);
    expect(template.preheader(DATA)).toBe("They are on your roster now.");
  });

  it("says why they got it, promises no notification control, and carries the controller details", () => {
    expect(flat(mail.text)).toContain("You are getting this because an early-access code issued under your name was used.");
    expect(flat(mail.text)).not.toMatch(MANAGE_CLAIM);
    expect(mail.text.replace(/\s+/g, " ")).toContain("Joey Pang, a sole trader trading as Sticks N Boulders");
  });

  it("has a light design that adapts to dark", () => {
    expect(template.schemes).toEqual(["light", "dark"]);
    expect(mail.html).toContain("@media (prefers-color-scheme: dark)");
  });

  it("makes nothing a person typed into markup, and keeps the subject to one safe line", () => {
    const hostile = render({ ...DATA, athleteName: HOSTILE });
    const benign = render({ ...DATA, athleteName: "Sam" });
    expect(tagsOf(hostile.html).length).toBe(tagsOf(benign.html).length);
    expect(hostile.html).not.toContain("<script");
    expect(hostile.subject).not.toMatch(/[\r\n<>]/);
    expect(hostile.subject.endsWith(" has joined using your code")).toBe(true);
    expect(hostile.text).not.toContain("\r");
  });

  it("copes with a long name: the subject and headline use the first name cut at 40 characters", () => {
    const long = render({ ...DATA, athleteName: `${"x".repeat(300)} Example` });
    expect([...long.subject].length).toBeLessThanOrEqual(100);
    expect(long.subject).toBe(`${"x".repeat(40)} has joined using your code`);
  });

  it("falls back to a neutral name when none is usable", () => {
    expect(render({ ...DATA, athleteName: "<>" }).subject).toBe("A new athlete has joined using your code");
  });

  it("never puts anything but the first name in the subject, and no name in the inbox line", () => {
    expect(mail.subject).toBe("Sam has joined using your code");
    expect(template.preheader(DATA)).not.toContain("Sam");
  });
});

describe("coach: athlete joined: the app picture", () => {
  const mail = render(DATA);
  const caption = "Example from the app, with invented data.";

  it("shows the coach Roster with the manifest's alt text, captioned as an example, linked to the roster", () => {
    const html = mail.html;
    expect(html).toContain(`src="${TEST_CTX.assetDir}/app/app-coach-roster.png"`);
    expect(html).toContain('alt="The coach&#39;s Roster: who needs attention first, then every athlete&#39;s sessions, sets, bodyweight and block week."');
    expect(visibleText(html)).toContain(caption);
    expect(urlsIn(html).filter((u) => u === `${TEST_CTX.appUrl}/coach/roster`).length).toBeGreaterThanOrEqual(2);
    for (const u of urlsIn(html).filter((x) => x.includes("/email/app/"))) expect(u).not.toMatch(/[?#]/);
  });

  it("is whole without the picture: same words, same plain text, no picture", () => {
    const bare = template.render(DATA, { ...TEST_CTX, appImages: false });
    expect(bare.html).not.toContain("/email/app/");
    expect(bare.text).toBe(mail.text);
    expect(flat(visibleText(bare.html))).toBe(flat(visibleText(mail.html).replace(caption, "")));
    expect(mail.text).not.toContain("Roster:");
  });

  it("does not let the picture's invented athletes into the subject or the plain text", () => {
    expect(mail.text).not.toMatch(/Aiden|Leah|Marcus|Priya|Sofia|Tomas/);
    expect(mail.subject).toBe("Sam has joined using your code");
  });
});
