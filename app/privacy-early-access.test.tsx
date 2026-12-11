import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";

vi.stubEnv("NEXT_PUBLIC_PUBLIC_SITE", "on");

import { CONTACT_EMAIL } from "@/lib/marketing/config";
import PrivacyPage from "./privacy/page";

afterEach(cleanup);

const privacyText = () => {
  const { container } = render(<PrivacyPage />);
  return (container.textContent ?? "").replace(/\s+/g, " ");
};

describe("the privacy page's health consent bullet matches what the gate does", () => {
  it("says why the tick is asked for and that withdrawing leaves the rest of the app working, and does not claim the service is withheld", () => {
    const text = privacyText();
    expect(text).toMatch(/You tick it separately when you create your account, because bodyweight, notes, replies and video are part of how the app works\. You can take it back at any time on Me, under Privacy, and the rest of the app keeps working\. If you take it back, your coach stops seeing that information, you cannot add more, and what is already stored is held and then deleted/);
    expect(text).not.toMatch(/service is not offered/i);
    expect(text).not.toMatch(/not offered without/i);
  });
});

describe("the privacy page describes the early-access sign-up form as built (Mackey round 7, W7's wording)", () => {
  it("collects: a stored request, the form, the consent wording, and no IP or browser in the record", () => {
    const text = privacyText();
    expect(text).toMatch(/When you ask for founding-coach access on our website, we store the email address you give, how many athletes you coach if you choose to say, which form on the site you used, the time, and the exact wording of the promise the form showed you when you sent it/);
    expect(text).toMatch(/This request record does not hold your IP address or your browser; our hosting providers keep ordinary logs, which the section How long we keep it covers/);
    expect(text).not.toMatch(/We do not store your IP address/);
    expect(text).toMatch(/whether the two emails described below reached you and, if one did not, a short code, such as an error number or 'timeout'/);
  });

  it("no longer says asking for access opens an email, or that a form is planned", () => {
    const text = privacyText();
    expect(text).not.toMatch(/opens an email to us/);
    expect(text).not.toMatch(/a waiting-list form is planned/);
  });

  it("processors: Resend sends the account emails and the two waiting-list emails, keeps its record for 30 days (as Resend states), and the one open fact is a plain Gap", () => {
    const text = privacyText();
    expect(text).toMatch(/Resend sends our emails: account emails, such as password resets, the two waiting-list emails described above, and the notification emails under Emails we send you\. For each email, your email address, your name as it appears in the email, its subject and its full text go to Resend so it can deliver it\./);
    expect(text).toMatch(/Resend states that it keeps the content and logs of what it sent for 30 days\./);
    expect(text).toMatch(/We also email ourselves a copy of each request \(the address, how many athletes you coach, the form and the time\) so we know someone asked; Resend delivers that copy too, and it sits in our mailbox, hosted by Google \(Gmail\)\./);
    expect(text).toMatch(/\[To confirm: which sending region we chose for messages@sticksnboulders\.co\.uk\]/);
  });

  it("keep: the request and the mailbox copy are deleted on request, Resend's 30 days is stated, backups age out on the existing schedule without a second figure", () => {
    const text = privacyText();
    expect(text).toMatch(/Waiting-list requests until founding places have opened and you have been invited, or for 12 months if you are not, or until you ask us to delete the request\. When you ask, we delete the request and our mailbox copy of it\. Resend states that it keeps its record of the emails it sent for 30 days\. Backups of the request age out on the fixed schedule in the Backups paragraph below\./);
    expect(text).toMatch(/\[To confirm: deletion on request is by hand; automatic deletion after 12 months ships after the alpha/);
    expect(text).not.toMatch(/cleared on request/);
    // The backup window is stated once, by its own paragraph.
    expect(text.match(/within about six weeks/g)?.length ?? 0).toBeLessThanOrEqual(3);
  });

  it("no bracketed placeholder text remains: every bracket on /privacy is a rendered Gap", () => {
    const text = privacyText();
    const brackets = text.match(/\[[^\]]*\]/g) ?? [];
    expect(brackets.length).toBeGreaterThan(0);
    for (const b of brackets) expect(b).toMatch(/^\[To confirm: /);
    expect(text).not.toMatch(/\[(contact address|Resend|The copy in our mailbox|TODO|TBC)/i);
    expect(text).not.toMatch(/\{|\}|undefined|\bTODO\b/);
  });

  it("why: two emails only, consent as the basis, withdrawal by replying to any email we send about it", () => {
    const text = privacyText();
    expect(text).toMatch(/To confirm your request and tell you when founding places open\. We email you once straight away to confirm we have it, and once more when founding places open\. We use the address for nothing else, apart from emailing ourselves a copy so we know someone asked, and we will reply if you write to us\. Basis: your consent, which asking for access gives\./);
    expect(text).toMatch(/by replying to any email we send you about this, or by emailing \S+@\S+, and we will delete your request/);
    expect(text).not.toMatch(/replying to either email|that one message/);
  });

  it("processors: Google is named for hosting the mailbox that holds our copy of each request, sharing the page's existing Google and transfer wording, and the address itself is nowhere on the page for it", () => {
    const text = privacyText();
    expect(text).toMatch(/Google \(sign-in with Google, and Gmail, which hosts the mailbox that holds our copy of each waiting-list request and the emails you send us\), and the browser push services of Google, Apple, Mozilla and Microsoft/);
    // The public contact address is itself a Gmail address; any other Gmail address (the notification mailbox) must not appear.
    expect(text.match(/@gmail\.com/gi)?.length ?? 0).toBe(text.split(CONTACT_EMAIL).length - 1);
    expect(text).not.toMatch(/with our email provider/);
  });
});
