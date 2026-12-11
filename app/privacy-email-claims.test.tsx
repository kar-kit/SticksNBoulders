import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.stubEnv("NEXT_PUBLIC_PUBLIC_SITE", "on");

import { CONTACT_EMAIL } from "@/lib/marketing/config";
import { b2Rule, decide } from "@/lib/email/consent-policy";
import { NOTIFICATION_FROM_ADDRESS, NOTIFICATION_REPLY_TO } from "@/lib/email/mail";
import { RETENTION_MS, THREAD_WINDOW_MS } from "@/lib/email/outbox";
import { CLIPS_QUIET_MS } from "@/lib/email/producers/produce";
import { COMMENT_MAX } from "@/lib/marketing/email/templates/coach-commented";
import { REPLY_MAX } from "@/lib/marketing/email/templates/athlete-replied";
import { readFileSync } from "node:fs";
import PrivacyPage from "./privacy/page";

afterEach(cleanup);

/**
 * Wendy's fact-check and Mackey F5/F6 (2026-12-11): every number and rule the privacy page states about the emails
 * is pinned here to the constant that does it, so the page cannot drift from the code without a red test.
 */
const text = () => {
  const { container } = render(<PrivacyPage />);
  return (container.textContent ?? "").replace(/\s+/g, " ");
};
const minutes = (ms: number) => ms / 60_000;
const days = (ms: number) => ms / 86_400_000;

describe("the privacy page's email claims match the code constants", () => {
  it("clips: one email per batch, a fixed window from the first clip, a later clip starts the next batch", () => {
    const page = text();
    expect(page).toContain(`as one email per batch of clips, naming the exercises and giving each clip's set with its load and reps. A batch is the ${minutes(CLIPS_QUIET_MS)} minutes after the first clip; a clip added after that starts the next batch`);
    expect(page).not.toMatch(/one email per workout/);
  });

  it("comments and replies: gathered for the window after the FIRST item, not 'within N minutes of each other'", () => {
    const page = text();
    expect(page).toContain(`are gathered for ${minutes(THREAD_WINDOW_MS)} minutes after the first one and go in one email`);
    expect(page).not.toMatch(/within 15 minutes of each other/);
  });

  it("snippets: the latest three, each cut to the template's own limit", () => {
    const page = text();
    expect(COMMENT_MAX).toBe(REPLY_MAX);
    expect(page).toContain(`each cut to ${COMMENT_MAX} characters`);
    expect(page).toContain("shows the latest three comments or replies");
  });

  it("retention: counted from the due time, 90 days, for emails that are over; Resend's own 30 days is stated", () => {
    const page = text();
    expect(days(RETENTION_MS)).toBe(90);
    expect(page).toContain(`is deleted ${days(RETENTION_MS)} days after the time the email was due to be sent, once it has been sent, skipped or has failed`);
    expect(page).not.toMatch(/90 days after the email is sent, skipped or fails/);
    expect(page).toMatch(/Resend states that it keeps each email, including its text, and its logs for 30 days/);
    expect(page).toMatch(/Resend states that it keeps the content and logs of what it sent for 30 days/);
  });

  it("workout completed lists everything the email carries, and says the link holds the athlete's id", () => {
    const page = text();
    for (const part of [
      "how long the session lasted",
      "the number of sets",
      "the total weight lifted",
      "whether it was the athlete's first session",
      "the time it finished",
      "each new personal record with its exercise, load and reps, marked “Estimated max”, “Heaviest yet” or “Rep record”",
      "The link in the email to the athlete's page contains the athlete's account id",
    ]) {
      expect(page).toContain(part);
    }
  });

  it("weekly summary says 'of N planned' and where N comes from", () => {
    expect(text()).toContain("“of N planned”, the number of published program days that week, when we know it");
  });

  it("unsubscribe: a one-click button in the mail app and an in-app link; account emails always send", () => {
    const page = text();
    expect(page).toContain("Every notification email carries an unsubscribe button in your mail app (one click) and a link to manage email notifications in the app");
    expect(page).not.toMatch(/Every email has an unsubscribe link/);
    expect(page).toContain("Password resets and other account emails always send.");
  });

  it("sender and Reply-To: the page names the sender, says replies go to the Gmail mailbox and are handled as support email", () => {
    const page = text();
    expect(NOTIFICATION_REPLY_TO).toBe(CONTACT_EMAIL);
    expect(CONTACT_EMAIL).toBe("jkkpang@gmail.com");
    expect(page).toContain(`The sender is ${NOTIFICATION_FROM_ADDRESS}.`);
    expect(page).toContain(`your reply goes to ${CONTACT_EMAIL}, a Gmail mailbox hosted by Google`);
    expect(page).toContain("replies to that address are handled as support email");
  });

  it("athlete-reply rule uses the agreed wording", () => {
    expect(text()).toContain("is emailed only while the athlete has agreed to share health data, and we check that again at the moment of sending");
  });

  it("Resend: states only what the research found as fact, as Resend's statements, and leaves one Gap for the sending region", () => {
    const page = text();
    expect(page).toContain("Resend stores its account data in the United States, whatever sending region is chosen");
    expect(page).toContain("Resend states that it participates in the EU-US Data Privacy Framework, including the UK Extension");
    expect(page).toContain("incorporates standard contractual clauses with the UK Addendum; we have not checked those statements ourselves");
    expect(page).toContain("Resend will delete specific sent emails early only to help us answer an erasure request, and that does not recall mail already delivered");
    expect(page).not.toMatch(/has no setting to delete one sent email/);
    expect(page).toContain("[To confirm: which sending region we chose for messages@sticksnboulders.co.uk]");
    // The three old Resend gaps are gone, and no other claim about Resend's retention is left unstated.
    expect(page).not.toMatch(/where Resend processes this data/);
    expect(page).not.toMatch(/for its own stated period/);
  });

  it("the Last updated date is the real change date, not the version string", () => {
    expect(text()).toContain("Last updated 11 December 2026");
  });

  it("pins the field lists to the templates: the labels the page names are the ones the code writes", () => {
    const src = (f: string) => readFileSync(`lib/marketing/email/templates/${f}.ts`, "utf8");
    const workout = src("workout-completed");
    for (const label of ["Finished ", "Estimated max", "Heaviest yet", "Rep record"]) expect(workout).toContain(label);
    const weekly = src("weekly-summary");
    for (const part of ["of ${planned} planned", "on last week", "Tonnage by day", "Squat", "Bench", "Deadlift", "Next up"]) expect(weekly).toContain(part);
    expect(readFileSync("lib/email/content/port.ts", "utf8")).toMatch(/`Set \$\{[^`]*\} x \$\{/);
    const page = text();
    expect(page).toContain("sets, total weight lifted, the weight lifted on each day, the change on last week, personal records, their heaviest squat, bench and deadlift set of the week, and what is next in their program");
  });

  it("a batch with both a comment and a reply follows the gated rule, as the page says", () => {
    expect(b2Rule("thread", "coach-reply")).toBe("gated");
    expect(decide(b2Rule("thread", "coach-reply"), "withheld")).toEqual({ action: "skip", reason: "no-consent" });
    expect(text()).toContain("a batch that holds both a comment and a reply sends nothing");
  });
});
