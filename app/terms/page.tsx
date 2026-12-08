import { notFound } from "next/navigation";
import { legalPagesOn } from "@/lib/marketing/flag";
import Link from "next/link";
import {
  ATHLETE_CAP,
  CONTACT_EMAIL,
  FOUNDING_PRICE,
  LEGAL,
  LEGAL_REVIEWED,
  LIST_PRICE,
  SITE_NAME,
} from "@/lib/marketing/config";
import { pageMetadata, publicViewport } from "@/lib/marketing/seo";
import { Gap, LegalPage, LI, P, Strong, UL, type LegalSection } from "@/components/marketing/legal";

export const metadata = pageMetadata({
  title: "Terms of Service",
  description: "The terms on which coaches and athletes use Sticks N Boulders: the beta, accounts, content, training risk, fees and liability.",
  path: "/terms",
  noindex: !LEGAL_REVIEWED,
});

export const viewport = publicViewport;

/**
 * Drafted against what the product does on 2026-11-27. The beta clause is
 * deliberate: a nightly backup now runs (docs/backups.md: 14 days on the
 * server, 30 days on a second copy), but it exists to restore the service, not as a
 * promise to anyone, and there is no billing. So the terms promise neither a
 * backup nor a service level. Do not tighten "we do not guarantee" into one
 * until Joey decides to offer it.
 *
 * 2026-12-08: the Ending your use paragraph states the backup retention exactly
 * (nightly: 14 days on the server, 30 days on the second copy; weekly whole-server
 * copy: two weeks; snapshots of video storage: 2 weeks), for backups of an
 * account. Because the text changed, TERMS_VERSION moves to 2026-12-08.
 *
 * 2026-11-28: Joey's decisions applied (sole trader, 18 and over confirmed by
 * a tick at sign-up with no date of birth). The age sentence is true once the
 * sign-up tick branch merges; do not turn the pages on before it does.
 */

const mail = (
  <a href={`mailto:${CONTACT_EMAIL}`} className="text-accent-fill underline underline-offset-2">
    {CONTACT_EMAIL}
  </a>
);

const SECTIONS: LegalSection[] = [
  {
    id: "about",
    title: "About these terms",
    body: (
      <>
        <P>
          These terms are between you and {LEGAL.entityName ?? <Gap>legal entity name</Gap>} (&ldquo;we&rdquo;). We run{" "}
          {SITE_NAME} at www.sticksnboulders.co.uk. By creating an account or using the service you agree to these terms.
          If you do not agree, do not use it.
        </P>
        <P>
          A <Strong>coach</Strong> is someone who coaches athletes through the service. An <Strong>athlete</Strong> is someone
          who joins a coach with an invite code. One person can be both. If you sign up for a business, you confirm you can
          bind it.
        </P>
      </>
    ),
  },
  {
    id: "service",
    title: "The service, and the beta",
    body: (
      <>
        <P>
          {SITE_NAME} is software for planning, logging and reviewing powerlifting training, including video attached to sets.
          We provide software. We do not coach anyone.
        </P>
        <P>
          <Strong>The service is in private beta.</Strong> Features change, and some things described on our site are not built
          yet. We do not promise the service will be uninterrupted or error-free, or that data will never be lost or corrupted.
          Export your training log to CSV if you want your own copy of it, and keep your own copy of anything you cannot afford
          to lose.
        </P>
      </>
    ),
  },
  {
    id: "accounts",
    title: "Your account",
    body: (
      <UL>
        <LI>
          You must be 18 or over. You confirm this with a tick when you sign up. We do not ask for your date of birth.
        </LI>
        <LI>Give accurate details and keep your password to yourself. You are responsible for what happens on your account.</LI>
        <LI>One account per person. Tell us straight away if someone else has used yours.</LI>
        <LI>We can suspend or close an account that breaks these terms or puts the service or other people at risk.</LI>
      </UL>
    ),
  },
  {
    id: "coaches",
    title: "Coaches and athletes",
    body: (
      <>
        <P>
          An athlete links to a coach by entering the coach&apos;s invite code and confirming. From then the coach can see what
          our Privacy Policy lists, and can write programs, comments and reviews for that athlete. The athlete can unlink at any
          time. Unlinking ends the coach&apos;s view but does not delete data; the Privacy Policy explains what each side keeps.
        </P>
        <P>
          The coaching relationship is between coach and athlete. A coach is not our employee or agent. Coaches are responsible
          for how they use athletes&apos; data, for any insurance, qualifications and safeguarding their work needs, and for their
          own legal obligations to their athletes. Athletes decide what to log, share and film.
        </P>
      </>
    ),
  },
  {
    id: "risk",
    title: "Training risk, and no advice",
    body: (
      <>
        <P>
          Powerlifting carries a risk of injury. Nothing in the service is medical, nutrition or injury advice. Suggested loads,
          estimated maxes and DOTS are calculations from numbers that were logged. They can be wrong and are not a
          prescription. You decide whether to attempt any load, and you should train within your ability, with suitable
          supervision, and see a doctor first if you are unsure.
        </P>
      </>
    ),
  },
  {
    id: "content",
    title: "Your content",
    body: (
      <>
        <P>
          You keep ownership of what you put in: logs, notes, comments, programs, photos and video. You give us a licence to
          store, process and show it to the people it is meant for (for an athlete, their linked coach) and to run, secure and
          improve the service. We do not use it for advertising and do not sell it.
        </P>
        <P>
          Only upload content you have the right to use. Clips can catch other people, such as spotters and training partners:
          get their agreement where you need it. Clips are converted to a lower-quality copy for review, and the original may be
          deleted after that.
        </P>
      </>
    ),
  },
  {
    id: "use",
    title: "Using the service properly",
    body: (
      <>
        <P>Do not:</P>
        <UL>
          <LI>break, probe or overload the service, or try to reach data that is not yours;</LI>
          <LI>write data you know is false into another person&apos;s account, or get round limits and invite-code checks;</LI>
          <LI>upload malware, unlawful content, or anything abusive about another person;</LI>
          <LI>scrape the service, or resell or sublicense it.</LI>
        </UL>
      </>
    ),
  },
  {
    id: "fees",
    title: "Fees",
    body: (
      <>
        <P>
          <Strong>Billing is not switched on yet</Strong> and nobody is charged. Athletes never pay. When billing starts,
          coaches will pay one price per coach: £{FOUNDING_PRICE} a month for founding coaches, £{LIST_PRICE} a month for coaches
          who join after founding places are gone. We will tell you the date and the price in writing before the first charge,
          and you can leave before then at no cost.
        </P>
        <UL>
          <LI>
            A founding coach&apos;s price stays at £{FOUNDING_PRICE} for as long as their subscription runs without a break.{" "}
            <Gap>confirm how the lock is recorded, and what counts as a break</Gap>
          </LI>
          <LI>
            The price covers up to {ATHLETE_CAP} athletes per coach. <Gap>confirm the cap and whether it is enforced</Gap>
          </LI>
          <LI>No VAT is added: I am not VAT registered. If that changes I will tell you before the first charge.</LI>
          <LI>
            Payment provider, cancellation and refunds: <Gap>to be written when billing is built</Gap>
          </LI>
          <LI>We can change the list price for new customers at any time.</LI>
        </UL>
      </>
    ),
  },
  {
    id: "ending",
    title: "Ending your use",
    body: (
      <>
        <P>
          You can stop using the service at any time. To delete your account and data, email {mail} and see the Privacy Policy
          for how long that takes and what is kept. Nightly backups are kept for 14 days on our server, and a second copy, on
          another virtual disk of the same physical server, is kept for 30 days. A weekly copy of the whole server is kept
          for two weeks, and snapshots of our video storage are kept for 2 weeks. Then they are deleted, so deleted data
          leaves the backups of your account within 30 days. We can end the service or your access by giving you{" "}
          <Gap>notice period, for example 30 days</Gap> notice, or immediately if you seriously break these terms.
        </P>
      </>
    ),
  },
  {
    id: "ours",
    title: "Our software and name",
    body: (
      <P>
        The software, the design and the Sticks N Boulders name and logo belong to us or our licensors. You may use the service
        as these terms allow and no more.
      </P>
    ),
  },
  {
    id: "liability",
    title: "Liability",
    body: (
      <>
        <P>
          The service is provided as it is, during a beta, and we give no warranty that it is fit for any particular purpose
          beyond those the law does not let us exclude.
        </P>
        <P>
          Nothing in these terms limits our liability for death or personal injury caused by our negligence, for fraud, or for
          anything the law does not allow us to limit. If you use the service as an athlete and are a consumer, your statutory
          rights are unaffected.
        </P>
        <P>
          Subject to that, we are not liable to a coach for loss of data, loss of profit or indirect loss, and our total
          liability to a coach in any twelve months is limited to the fees that coach paid in that period, or £100 if they paid nothing.{" "}
          <Gap>solicitor to confirm the cap and the exclusions</Gap>
        </P>
      </>
    ),
  },
  {
    id: "changes",
    title: "Changes, law and contact",
    body: (
      <>
        <P>
          We may update these terms. Before a change that matters to you takes effect we will tell you by email or in the app,
          and you can stop using the service and ask us to delete your account before it applies. Continuing to use the
          service afterwards means you accept it. Your personal data is handled as set out in our{" "}
          <Link href="/privacy" className="text-accent-fill underline underline-offset-2">
            Privacy Policy
          </Link>
          .
        </P>
        <P>
          These terms are governed by the law of {LEGAL.governingLaw}, and its courts have jurisdiction, though a consumer may
          also bring a claim where they live. Questions go to {mail}
          {LEGAL.address ? <> or {LEGAL.address}</> : <>, or by post to <Gap>postal address</Gap></>}.
        </P>
      </>
    ),
  },
];

export default function TermsPage() {
  if (!legalPagesOn()) notFound();
  return (
    <LegalPage
      title="Terms of Service"
      standfirst="The terms on which coaches and athletes use the service: what it is, what we promise and do not, who is responsible for what, and what it costs. Plain English."
      sections={SECTIONS}
    />
  );
}
