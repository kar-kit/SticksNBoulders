import { describe, expect, it } from "vitest";
import { HOSTILE, TEST_CTX, urlsIn, visibleText } from "../kit/testing";
import { coachAthleteJoinedTemplate as template, type CoachAthleteJoinedData } from "./coach-athlete-joined";

const DATA: CoachAthleteJoinedData = { athleteName: "Sam Example", codeLabel: "Gym crew", joinedAt: "2026-12-09T18:42:00.000Z", codesLeft: 3, onRoster: true };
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

  it("summarises the athlete, the code label, when it was used in UK time, and the codes left", () => {
    expect(mail.text).toContain("Athlete: Sam Example");
    expect(mail.text).toContain("Code label: Gym crew");
    expect(mail.text).toContain("Joined: 9 Dec 2026, 18:42 UK time");
    expect(mail.text).toContain("Codes left: 3 unused codes");
  });

  it("leaves out the label and the count when there is nothing to say, and says it plainly when it was the last code", () => {
    const last = render({ ...DATA, codeLabel: null, codesLeft: 0 });
    expect(last.text).not.toContain("Code label");
    expect(last.text).toContain("Codes left: None, that was the last one");
    expect(last.text).toContain("That was your last unused code. Reply to this email if you want more.");
    const unknown = render({ ...DATA, codeLabel: "  ", codesLeft: null });
    expect(unknown.text).not.toContain("Codes left");
    expect(unknown.text).not.toContain("Code label");
    expect(render({ ...DATA, codesLeft: 1 }).text).toContain("Codes left: 1 unused code\n");
  });

  it("has a button to the roster and nothing personal in any address", () => {
    expect(mail.text).toContain(`Open your roster: ${TEST_CTX.appUrl}/coach/roster`);
    const urls = urlsIn(mail.html).filter((u) => !u.includes("fonts/"));
    expect(urls).toEqual(expect.arrayContaining([`${TEST_CTX.appUrl}/coach/roster`, `${TEST_CTX.appUrl}/me`]));
    for (const u of urls) expect(u).not.toMatch(/[?&]/);
  });

  it("does not carry the athlete's address, and has no image", () => {
    expect(visibleText(mail.html)).not.toMatch(/@/);
    expect(mail.html).not.toMatch(/<img\b/i);
    expect(mail.text).not.toMatch(/@/);
  });

  it("tells the coach honestly when the link to the roster did not complete", () => {
    const stuck = render({ ...DATA, onRoster: false });
    expect(template.preheader({ ...DATA, onRoster: false })).toBe("Their account is made. The link to your roster needs a look.");
    expect(stuck.text).toContain("the link to your roster did not complete");
    expect(stuck.text).not.toContain("they are on your roster now");
  });

  it("says why they got it, with the manage line and controller details", () => {
    expect(flat(mail.text)).toContain("You are getting this because an early-access code issued under your name was used.");
    expect(mail.text).toContain("Manage notifications:");
    expect(mail.text.replace(/\s+/g, " ")).toContain("Joey Pang, a sole trader trading as Sticks N Boulders");
  });

  it("has a light design that adapts to dark", () => {
    expect(template.schemes).toEqual(["light", "dark"]);
    expect(mail.html).toContain("@media (prefers-color-scheme: dark)");
  });

  it("makes nothing a person typed into markup, in the name or the label, and keeps the subject to one safe line", () => {
    const hostile = render({ ...DATA, athleteName: HOSTILE, codeLabel: HOSTILE });
    const benign = render({ ...DATA, athleteName: "Sam", codeLabel: "Gym" });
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

  it("never puts the code label or anything else but the first name in the subject or the inbox line", () => {
    expect(mail.subject).not.toContain("Gym");
    expect(template.preheader(DATA)).not.toContain("Sam");
    expect(template.preheader(DATA)).not.toContain("Gym");
  });
});
