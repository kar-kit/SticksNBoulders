import { notFound } from "next/navigation";
import { legalPagesOn } from "@/lib/marketing/flag";
import Link from "next/link";
import { COACH_CAN_SET, COACH_SEES } from "@/lib/coach/link";
import { CONTACT_EMAIL, LEGAL, LEGAL_REVIEWED, SITE_NAME } from "@/lib/marketing/config";
import { pageMetadata, publicViewport } from "@/lib/marketing/seo";
import { Gap, LegalPage, LI, P, Strong, UL, type LegalSection } from "@/components/marketing/legal";

export const metadata = pageMetadata({
  title: "Privacy Policy",
  description: "What Sticks N Boulders collects, why, who can see it, who processes it, how long it is kept and how to use your rights.",
  path: "/privacy",
  // An unreviewed policy should not be what a search engine shows for us.
  noindex: !LEGAL_REVIEWED,
});

export const viewport = publicViewport;

/**
 * Written against docs-level facts checked on 2026-11-27 (the data-processing
 * audit in the homepage branch notes), not against boilerplate. Each statement
 * here is true of the product today; each thing that is not yet true, or not
 * yet decided, is a Gap. Do not "improve" a sentence into a promise the
 * product cannot keep (backups, erasure times, encryption at rest, a full
 * export): those are the ones the audit flagged.
 *
 * 2026-11-28: Joey's decisions applied. Controller is a sole trader; 18 and
 * over, confirmed by a tick at sign-up (true once that branch merges);
 * retention is clips 90 days, inactive accounts 24 months, waiting list 12
 * months, audit logs as they are. None of the three deletions is built, so
 * each carries a Gap until it is.
 *
 * 2026-11-29: council fixes. Backups are 14 days on the server and 30 days
 * offsite (docs/backups.md sections 2 and 3, docs/dsar-runbook.md section 4).
 * What survives erasure is the list in docs/dsar-runbook.md section 3. AI
 * coding assistants do run operator tasks on production, and every use of
 * the admin key is logged by ~/personal/snb-ops/with-snb-env.sh since
 * 2026-11-28, so the old "no standing AI-tool access" line is gone.
 */

const mail = (
  <a href={`mailto:${CONTACT_EMAIL}`} className="text-accent-fill underline underline-offset-2">
    {CONTACT_EMAIL}
  </a>
);

const SECTIONS: LegalSection[] = [
  {
    id: "who",
    title: "Who we are",
    body: (
      <>
        <P>
          {SITE_NAME} is coaching software for powerlifting. This policy covers this website, the app at
          www.sticksnboulders.co.uk and the founding-coach waiting list.
        </P>
        <P>
          The controller of your personal data is{" "}
          {LEGAL.entityName ?? <Gap>legal entity name</Gap>}
          {LEGAL.icoNumber ? <>, ICO registration {LEGAL.icoNumber}</> : <>, <Gap>ICO registration number, if a data protection fee is payable</Gap></>}. Write to us
          at {mail}.
        </P>
        <P>
          Where a coach coaches an athlete through the app, the coach decides what to ask the athlete to record and what to do
          with it, and we provide the software they do it in. <Gap>Solicitor to confirm how controller and processor roles split between us and coaches</Gap>
        </P>
      </>
    ),
  },
  {
    id: "collect",
    title: "What we collect",
    body: (
      <>
        <UL>
          <LI>
            {/* What REQUEST_ACCESS_HREF in lib/marketing/config.ts opens. Change both together. */}
            <Strong>Waiting list.</Strong> For now, asking for founding-coach access opens an email to us with the subject
            &ldquo;Founding coach access&rdquo; and a body that asks for your name, how many athletes you coach and your
            federation, if any. We get the email you send: your email address and whatever you write in it.{" "}
            <Gap>a waiting-list form is planned; this changes when the table behind it exists</Gap>
          </LI>
          <LI>
            {/* Apple: lib/auth/session.ts maps `apple: OAuthProvider.Apple`, shown only when
                NEXT_PUBLIC_APPWRITE_APPLE_ENABLED is set (CLAUDE.md). */}
            <Strong>Account.</Strong> Your name, email address and password (stored scrambled, so we never see it). If you
            sign in with Google or Apple we receive your name and email (Apple may give us a private relay address instead).
            Our database records the IP address, browser and device of each sign-in session.{" "}
            <Gap>Joey to confirm Sign in with Apple is switched on for the live service</Gap>
          </LI>
          <LI>
            <Strong>Profile.</Strong> A display name, your sex (used to work out DOTS and shown to your linked coach), your
            units, and a profile photo if you add one.
          </LI>
          <LI>
            <Strong>Training.</Strong> Sessions and sets with load, reps, RPE and flags, notes you write, estimated and
            recorded maxes, custom exercises, bodyweight entries, and days you call in sick, with an optional note.
          </LI>
          <LI>
            <Strong>Video.</Strong> Clips you attach to a set. They show whoever is in the shot and can include your voice.
          </LI>
          <LI>
            <Strong>Coaching.</Strong> Programs written for you, comments, reactions and review marks on your sets, the link
            between you and your coach, and a coach&apos;s invite code.
          </LI>
          <LI>
            {/* docs/push-notifications.md: coach only; athletes get no notifications. */}
            <Strong>Notifications.</Strong> Coaches only. If you are a coach and turn them on, the address your browser gives
            us for push messages and your notification choices.{" "}
            <Gap>whether a label for the device (such as &ldquo;iPhone&rdquo;) is also stored</Gap>
          </LI>
          <LI>
            <Strong>Messages.</Strong> Anything you send to us by email.
          </LI>
        </UL>
        <P>
          We do not ask for your date of birth, address, phone number or payment details. We do not take payments yet. When
          we do, a payment provider will handle card details and we will update this policy first.
        </P>
        <P>
          <Strong>Health information.</Strong> Bodyweight, sex and training load are information about your body. Notes,
          comments and video can reveal injury, illness or pain if you choose to write or show it. We show all of this only to
          the people listed in section 4 and never use it for advertising. <Gap>Solicitor to confirm whether any of it is special category health data</Gap>
        </P>
      </>
    ),
  },
  {
    id: "why",
    title: "Why we use it",
    body: (
      <>
        <UL>
          <LI>
            <Strong>To run the service you or your coach signed up for</Strong>: your account, logging, programs, video, review
            and notifications. Basis: contract.
          </LI>
          <LI>
            <Strong>To tell you when founding places open.</Strong> We use a waiting-list address for that one message, and to
            answer you if you write. Basis: your consent, which the sign-up itself gives. You can withdraw it at any time by
            emailing us.
          </LI>
          <LI>
            <Strong>To keep the service secure and working</Strong>: rate limits, checks that reject forged or malformed data,
            and fixing faults. Basis: our legitimate interest in a service that is safe to use.
          </LI>
          <LI>
            <Strong>To answer your messages.</Strong> Basis: legitimate interest, or contract if you are a customer.
          </LI>
          <LI>
            <Strong>Health information you choose to record.</Strong> Basis: your explicit consent.{" "}
            <Gap>the consent screens are built but not yet switched on, and withdrawing health consent currently only records the withdrawal: the app does not yet stop using the data. A solicitor should say what is needed, and Joey decides before other coaches join</Gap>
          </LI>
        </UL>
        <P>
          The app suggests a load for your next set from the load, reps and RPE you have logged. It is a suggestion you and
          your coach can override, and it has no legal or similarly significant effect on you.
        </P>
      </>
    ),
  },
  {
    id: "see",
    title: "Who can see your data",
    body: (
      <>
        <UL>
          <LI>
            <Strong>You</Strong> see your own data.
          </LI>
          <LI>
            <Strong>Your coach</Strong>, once you have entered their invite code and confirmed. They can see {COACH_SEES}, and
            the replies and reactions you leave on their comments. They can also {COACH_CAN_SET}. The confirmation screen
            shows you the same list before you link.{" "}
            {/* appwrite/documents/policy.ts stamps custom exercises for the coach's circle, but
                docs/permission-audit.md does not check that read, so COACH_SEES does not claim it yet. */}
            <Gap>whether your coach can also see your custom exercises</Gap>
          </LI>
          <LI>
            <Strong>Nobody else on the service.</Strong> The shared exercise library, which any signed-in user can read,
            holds exercise names and no personal data.
          </LI>
          <LI>
            {/* The admin-key log: ~/personal/snb-ops/with-snb-env.sh writes admin-access.log, since 2026-11-28. */}
            <Strong>The people who run the service.</Strong> The operator can reach all data in order to run, secure and
            support it. Operator work on the live service, such as backups, deleting accounts on request and audits, is
            sometimes carried out with AI coding assistants, and while doing that they can see the rows they work on. Each use
            of the admin key is logged from 28 November 2026.{" "}
            <Gap>the AI provider&apos;s name, the account tier and its training setting (Joey to confirm)</Gap>{" "}
            <Gap>solicitor to say whether the AI provider is a processor</Gap>
          </LI>
        </UL>
        <P>
          <Strong>Unlinking from a coach.</Strong> You can unlink at any time. It ends your coach&apos;s view of everything listed
          above, including what you logged while linked. It does not delete anything. Your coach keeps the programs they wrote for you, which include
          your account reference and the notes they wrote, and a record that the link existed. Linking again restores their view.
        </P>
        <P>We do not sell personal data and we do not use it for advertising.</P>
      </>
    ),
  },
  {
    id: "processors",
    title: "Who handles it for us",
    body: (
      <>
        {/* 2026-11-29: a git grep of app, components, lib and package.json for analytics, advertising and
            tracking code found none. Re-run it before changing this sentence. */}
        <P>These providers process data on our behalf. We use no analytics, advertising or tracking services.</P>
        <UL>
          <LI>
            {/* vercel.json: "regions": ["lhr1"]. */}
            <Strong>Vercel</Strong> hosts this website, and the app&apos;s server code runs on Vercel in London.
          </LI>
          <LI>
            <Strong>Appwrite</Strong>, our database, sign-in and file storage, currently run by us on our own servers in{" "}
            <Gap>physical location of the server</Gap>. We plan to move to Appwrite Cloud in 2027, in{" "}
            <Gap>region</Gap>; we will update this policy first.
          </LI>
          <LI>
            <Strong>Cloudflare</Strong> sits in front of our database and carries your traffic to it, so it can see that
            traffic in transit.
          </LI>
          <LI>
            <Strong>Resend</Strong> sends account emails, such as password resets.
          </LI>
          <LI>
            {/* docs/push-notifications.md: coaches only; name, up to 140 characters of a reply, or sick-day dates (never the note). */}
            <Strong>Google</Strong> and <Strong>Apple</Strong> (sign-in with Google or Apple), and the browser push services
            of <Strong>Google, Apple, Mozilla and Microsoft</Strong>, which deliver notifications. Notifications go only to
            coaches. One can carry an athlete&apos;s display name and either up to 140 characters of their reply or the dates
            of a sick day they called in, and it shows on the coach&apos;s lock screen.
          </LI>
        </UL>
        <P>
          Several of these are US companies. Where personal data goes to the US we rely on{" "}
          <Gap>the transfer mechanism for each provider: UK extension to the Data Privacy Framework, or the UK addendum to standard clauses</Gap>.
        </P>
      </>
    ),
  },
  {
    id: "keep",
    title: "How long we keep it",
    body: (
      <>
        <UL>
          <LI>
            <Strong>Waiting-list emails</Strong> until founding places have opened and you have been invited, or for 12 months
            if you are not, or until you ask us to delete it.{" "}
            <Gap>automatic deletion after 12 months ships after the alpha; until then nothing is deleted automatically</Gap>
          </LI>
          <LI>
            <Strong>Account and training data</Strong> for as long as you use your account. If you do not sign in for 24
            months, we delete or anonymise it.{" "}
            <Gap>automatic deletion of inactive accounts ships after the alpha; until then nothing is deleted for inactivity</Gap>
          </LI>
          <LI>
            <Strong>Video</Strong> for 90 days after you upload a clip, then we delete it.{" "}
            <Gap>automatic clip deletion ships after the alpha; until then clips are kept</Gap>
          </LI>
          <LI>
            <Strong>Audit logs</Strong> in our database for about two weeks. Vercel and Cloudflare keep their own logs under
            their own policies.
          </LI>
        </UL>
        {/* The commented-set refusal: deleteSet in appwrite/documents/write.ts throws SET_HAS_COACH_COMMENTS (412),
            and the log screen blocks it first (COACH_COMMENTED in app/(athlete)/log/log-screen.tsx).
            The clip file: docs/backups.md section 6 (clips:sweep --delete, 14-day minimum age). */}
        <P>
          <Strong>Deleting things.</Strong> In the app you can delete your own sets, emptied sessions, bodyweight entries,
          custom exercises and photo. A set your coach has commented on cannot be deleted from the app; ask us. You can also
          remove a clip from a set. That takes it off the set straight away, but the file stays on our server until we clear
          out unused clips by hand, at least 14 days later.{" "}
          <Gap>how often unused clips are cleared out: there is no schedule yet</Gap>
        </P>
        {/* The one-month clock starts when the request reaches Joey (docs/dsar-runbook.md section 1).
            A solicitor should confirm that start point. */}
        <P>
          <Strong>Deleting your account.</Strong> There is no button for it yet: email us and we will delete or anonymise
          your data within one month of your request. A few things survive, because other people&apos;s records depend on
          them or we need to show what you agreed to:
        </P>
        <UL>
          <LI>
            a minimised record of the consents you gave, with your account id replaced, kept as evidence;{" "}
            <Gap>solicitor to confirm we may keep the consent record, and for how long</Gap>
          </LI>
          <LI>
            the structure of programs a coach wrote for you (exercises, sets, reps and loads), which the coach keeps without
            your name, the dates or their free-text notes;
          </LI>
          <LI>
            if you coached, the maxes you typed for your athletes, with the record of who typed them replaced by a
            placeholder.
          </LI>
        </UL>
        {/* docs/backups.md section 2 (nightly, --keep 14) and section 3 (offsite pruned to 30 days, daily at 04:45). */}
        <P>
          <Strong>Backups.</Strong> Nightly backups are kept for 14 days on our server and for 30 days on a second machine in
          Joey&apos;s home, then deleted, so data we erase leaves our backups within 30 days. Nobody uses them except to restore
          the service.{" "}
          <Gap>whether any host-level backup of the server is kept longer than 30 days</Gap>
        </P>
      </>
    ),
  },
  {
    id: "storage",
    title: "Cookies and storage on your device",
    body: (
      <>
        <P>
          We set no advertising or analytics cookies. We use only storage the app needs to work, so we show no cookie banner.
        </P>
        <UL>
          <LI>
            <Strong>Staying signed in.</Strong> Our database host sets a session cookie on its own domain (currently
            appwrite.jp-homelab.work), and the app keeps a copy of the session key in your browser&apos;s local storage.
          </LI>
          <LI>
            <Strong>Working fast and offline.</Strong> Local storage and IndexedDB hold your recent sessions, program, rest
            timer and preferences, sets not yet sent while you are offline, and a clip waiting to upload. A service worker
            caches the public app shell. It does not store your account data.
          </LI>
        </UL>
        <P>
          Signing out clears most of this. Sets queued offline and not yet sent stay on that device and are sent when you next
          sign in.
        </P>
        <P>
          <Gap>device storage audit pending: this list has not yet been checked against the code</Gap>
        </P>
      </>
    ),
  },
  {
    id: "rights",
    title: "Your rights",
    body: (
      <>
        <P>
          Under UK data protection law you can ask for a copy of your data, ask us to correct it, delete it or restrict how we
          use it, object to our use of it, ask for it in a portable form, and withdraw consent you gave. In the app, every set
          and session you have logged exports to CSV. For anything else, email {mail} and we will reply within one month.
        </P>
        <P>
          {/* Solicitor to confirm the current statutory timing for acknowledging a complaint. */}
          If you are unhappy with how we handle your data, tell us first. We will acknowledge a complaint within 30 days.
          You can then complain to the Information Commissioner&apos;s Office at ico.org.uk or on 0303 123 1113.
        </P>
      </>
    ),
  },
  {
    id: "children",
    title: "Children",
    body: (
      <P>
        The service is for people aged 18 or over. When you sign up you confirm with a tick that you are. We do not ask for
        your date of birth. If we learn that someone younger has an account we will close it.
      </P>
    ),
  },
  {
    id: "security",
    title: "Security",
    body: (
      <>
        <P>
          Each athlete&apos;s data is visible only to that athlete, a linked coach and the people who run the service, except
          that a former coach keeps the programs they wrote for that athlete. Connections between your device and our servers are encrypted. No system is perfectly secure and this service is in private beta. If a breach is likely
          to put you at risk we will tell you and the ICO, as the law requires.
        </P>
        <P>
          We make no promise that the service keeps a backup of your data during the beta. Export your training log if you want
          your own copy.
        </P>
      </>
    ),
  },
  {
    id: "changes",
    title: "Changes and contact",
    body: (
      <P>
        If we change this policy in a way that matters to you we will tell you by email or in the app before it takes effect.
        Questions, requests and complaints go to {mail}, or by post to{" "}
        {LEGAL.address ?? <Gap>postal address</Gap>}. See also our{" "}
        <Link href="/terms" className="text-accent-fill underline underline-offset-2">
          Terms of Service
        </Link>
        .
      </P>
    ),
  },
];

export default function PrivacyPage() {
  if (!legalPagesOn()) notFound();
  return (
    <LegalPage
      title="Privacy Policy"
      standfirst="What we collect, why, who can see it, who handles it for us, how long we keep it, and how to use your rights. Plain English, and checked against what the product does today."
      sections={SECTIONS}
    />
  );
}
