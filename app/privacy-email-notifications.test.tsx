import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.stubEnv("NEXT_PUBLIC_PUBLIC_SITE", "on");

import { CONTACT_EMAIL } from "@/lib/marketing/config";
import { HEALTH_CONSENT_VERSION, PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal/versions";
import PrivacyPage from "./privacy/page";

afterEach(cleanup);

const privacyText = () => {
  const { container } = render(<PrivacyPage />);
  return (container.textContent ?? "").replace(/\s+/g, " ");
};

/** The new section, from its heading to the next one, so a rule cannot be satisfied by wording elsewhere. */
const emailSection = () => {
  const text = privacyText();
  // The contents list repeats the headings, so anchor on the section's first sentence and its last.
  const start = text.indexOf("Besides the account emails and the waiting-list emails");
  const last = "Password resets and other account emails always send.";
  const end = text.indexOf(last, start) + last.length;
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end);
};

describe("the privacy page describes the email notifications (Joey's approved wording, 2026-12-11; design B2, E1 to E3)", () => {
  it("lists every kind of email that is sent", () => {
    const s = emailSection();
    expect(s).toMatch(/Sign-up with an access code\. You get a welcome email\. The coach whose code you used gets a short note that you joined\./);
    expect(s).toMatch(/Program updated\. To an athlete/);
    expect(s).toMatch(/Workout completed\. To a coach/);
    expect(s).toMatch(/Weekly summary\. To an athlete on Sunday evening/);
    expect(s).toMatch(/Clips ready\. To a coach/);
    expect(s).toMatch(/A comment on a clip, and replies in its thread\./);
  });

  it("says the comment emails carry the comment text, so it goes to Resend, and that it can be health information", () => {
    const s = emailSection();
    expect(s).toMatch(/The comment emails carry the words themselves\./);
    expect(s).toMatch(/Because the text goes in the email, it also goes to Resend, and it can be health information if you or your coach write it\./);
    expect(s).toMatch(/The subject and the preview line never carry the text/);
  });

  it("gates an athlete's reply, and the clips-ready email, on the health agreement, checked again at sending (B2 rows 5 and 7a)", () => {
    const s = emailSection();
    expect(s).toMatch(/An athlete's reply to their coach is emailed only while you have agreed to share health data, and we check that again at the moment of sending/);
    expect(s).toMatch(/If you have not agreed, your replies are not emailed to your coach at all\./);
    expect(s).toMatch(/this email is sent only if the athlete has agreed to share it\./);
    expect(s).toMatch(/No email carries your bodyweight or your notes\./);
  });

  // PAGE MISMATCH (Mackey wiring review F2, 2026-12-11; app/privacy/page.tsx is Joey's to edit, not changed here).
  // The page still says a coach's comment is "emailed whether or not the athlete has agreed". The code no longer does that:
  // email 6 degrades (the comment text only while the athlete's health agreement is held or the gate is off, else a text-free
  // "open the app" email) and a coach's reply (7b) is emailed only while the agreement is held, like the athlete's reply (7a).
  // `it.fails` passes while the page is wrong and goes RED when the page is corrected: then delete `.fails` and the line below it.
  it.fails("PAGE MISMATCH: the page must say a coach's comment text, and a coach's reply, follow the health agreement (F2)", () => {
    const s = emailSection();
    expect(s).not.toMatch(/is emailed whether or not the athlete has agreed/);
  });

  it("says an email cannot be taken back, here and under deletion", () => {
    const text = privacyText();
    expect(emailSection()).toMatch(/We cannot take an email back\./);
    expect(text).toMatch(/Three things deletion does not reach\./);
    expect(text).not.toMatch(/Two things deletion does not reach/);
    expect(text).toMatch(/Emails we have already sent: a reply of yours that went to your coach by email sits in their mailbox and in Resend's record/);
  });

  it("names the sender and sends replies to the support address, never to the other party", () => {
    const s = emailSection();
    expect(s).toContain("messages@sticksnboulders.co.uk");
    expect(s).toContain(`your reply goes to ${CONTACT_EMAIL}, a Gmail mailbox hosted by Google, not to your coach or your athlete`);
    expect(CONTACT_EMAIL).toBe("jkkpang@gmail.com");
    expect(s).toMatch(/[Ww]e never put one person's email address in a message to the other/);
  });

  it("explains the unsubscribe link, the settings switches, the default, and what has no switch", () => {
    const s = emailSection();
    expect(s).toMatch(/Every notification email carries an unsubscribe button in your mail app \(one click\) and a link to manage email notifications in the app\. On Me, under Email, you can switch each kind off, or all of them\./);
    expect(s).toMatch(/Every kind is on by default, the weekly summary included\./);
    expect(s).toMatch(/We do not send a kind you have switched off, and we check your switches again at the moment we send/);
    expect(s).toMatch(/The welcome email has no switch/);
    expect(s).toMatch(/Password resets and other account emails always send\./);
  });

  it("processors and retention: one Resend statement, the 90-day outbox, and what is stored", () => {
    const text = privacyText();
    expect(text).toMatch(/For the comment and reply emails that text includes the comment or reply itself, which can be health information\./);
    expect(text).toMatch(/Email notifications\. Your email switches, and a short record of each email we plan to send you: its kind, your account id, and when it was planned, sent or skipped\. The record holds no email address, no name and no text from the email\./);
    expect(text).toMatch(/Email records and switches\. The record of each email we plan to send you \(its kind, your account id and the times, with no address, name or text\) is deleted 90 days after the time the email was due to be sent, once it has been sent, skipped or has failed\./);
    expect(text).toMatch(/Resend states that it keeps each email, including its text, and its logs for 30 days\./);
    expect(text).toMatch(/Push notifications go only to coaches\./);
    // Exactly one place says what Resend receives for each email.
    expect(text.match(/its full text go to Resend/g)?.length).toBe(1);
  });

  it("gives a basis for the emails and flags it for a solicitor; no bracket is anything but a rendered Gap; no em dash", () => {
    const text = privacyText();
    expect(text).toMatch(/To email you about your coaching, as listed under Emails we send you\. Basis: contract/);
    expect(text).toMatch(/\[To confirm: solicitor to confirm the basis for these emails and that they are service messages, not direct marketing\]/);
    for (const b of text.match(/\[[^\]]*\]/g) ?? []) expect(b).toMatch(/^\[To confirm: /);
    expect(text).not.toMatch(/—/);
  });

  it("pins the versions: the health consent wording moved to 2026-12-12 with the email sentence (Mackey F1); PRIVACY_VERSION is already 2026-12-12 and the Terms are untouched", () => {
    expect(PRIVACY_VERSION).toBe("2026-12-12");
    expect(HEALTH_CONSENT_VERSION).toBe("2026-12-12");
    expect(TERMS_VERSION).toBe("2026-12-09");
  });
});
