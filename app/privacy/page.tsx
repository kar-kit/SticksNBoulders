import { notFound } from "next/navigation";
import { legalPagesOn } from "@/lib/marketing/flag";
import Link from "next/link";
import { COACH_CAN_SET, COACH_SEES } from "@/lib/coach/link";
import { BACKUP_WINDOW_LONG, BACKUP_WINDOW_SHORT } from "@/lib/legal/backup-window";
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
 * 2026-11-29: council fixes. The backup window is stated once, in
 * lib/legal/backup-window.ts (docs/backups.md sections 2, 3 and 3a,
 * docs/dsar-runbook.md section 4). Never call that copy offsite: see
 * 2026-12-03 below.
 * What survives erasure is the list in docs/dsar-runbook.md section 3. AI
 * coding assistants do run operator tasks on production, and every use of
 * the admin key is logged by ~/personal/snb-ops/with-snb-env.sh since
 * 2026-11-28, so the old "no standing AI-tool access" line is gone.
 *
 * 2026-12-03: B1, the health-consent gate (docs/health-consent-gate.md). The
 * health paragraphs no longer say withdrawal only records the withdrawal: it
 * now hides bodyweight, notes and video from the coach and holds them, for 90
 * days (Joey, 2026-12-03), then deletes them. The backup sentence no longer
 * says "second machine in Joey's home": the second copy is on another virtual
 * disk of the same physical server (atlas, which also runs the Appwrite VM),
 * and it no longer contradicts the Security section's "no promise of a backup".
 * Sick-day notes and clip comments are NOT gated and the policy says so; that
 * is Joey's open decision, so the wording states what happens today and
 * promises nothing about the future. The version moves to 2026-12-03
 * (PRIVACY_VERSION, HEALTH_CONSENT_VERSION): nobody holds a live consent yet.
 *
 * 2026-12-08: B1 round 2 (Joey's decisions of 8 Dec 2026). Sick-day notes and
 * your replies on a clip are now covered by the health agreement, like notes;
 * the call-in itself (that you called in sick, and the dates) and a coach's own
 * comments are not. Only a withdrawal starts the 90 days: someone who never
 * agreed, or whose agreement is to older wording, has nothing auto-deleted;
 * their health data stays hidden from the coach. The backup paragraph takes its
 * window from lib/legal/backup-window.ts and says "backups of your account";
 * the four protected whole-server archives (January 2025, May 2025, 20 and 25
 * September 2026) predate every account and are not backups of anyone's
 * account (docs/backups.md). The version moved to 2026-12-08, and to 2026-12-09 (db6ae98) after the later wording changes.
 * 2026-12-11 (Mackey review of PR #168, Joey's go): the Health information paragraph now calls only bodyweight
 * (with notes, comments and video) health information, and says sex and training figures are ordinary data the coach
 * sees once linked; the Training bullet adds self-reported maxes. PRIVACY_VERSION and HEALTH_CONSENT_VERSION moved to
 * 2026-12-11 together, because this narrows what the health agreement covers.
 *
 * 2026-12-11 (W28, Joey approved the wording): email notifications. Written in the present tense for the day they go
 * live: this text deploys together with EMAIL_NOTIFICATIONS_LIVE, which stays off until Joey flips it. Source of
 * every rule: Email Notifications Design.md sections A to E (kept outside the repo, in RubbleOS) and
 * docs/health-consent-gate.md. One statement about Resend (the processors list); the rest points to it. Comment
 * text goes through Resend (design G1, Joey 2026-12-11). Replies from an athlete go only where health agreement is
 * held (design B2, email 7a); the sender re-checks at send time. The outbox holds ids and timings, no address, name
 * or text, and is pruned after 90 days (design D0, proposal: confirm the prune ships with the flusher). PRIVACY_VERSION
 * moved to 2026-12-12 because 2026-12-11 is already live on prod (cb0d3ec): one string cannot name two texts.
 * HEALTH_CONSENT_VERSION did not move in that change; Mackey (email wiring review F1) then decided the health
 * agreement itself must say so, and it moved to 2026-12-12 with the consent copy (branch consent-copy-email).
 *
 * 2026-12-11 (privacy-email-consent-rules, after #176): the comment emails follow the health agreement. A coach's
 * comment (6) carries its text only while the athlete has agreed, else a text-free "A new comment from <first name>,
 * open the app" with no count, naming neither of two coaches; any reply in a thread (7a, 7b) is emailed only while the
 * athlete has agreed (lib/email/consent-policy.ts b2Rule). PRIVACY_VERSION stays 2026-12-12: same-day bumps are not
 * allowed and nobody holds consent on this text yet, because #177 has not been deployed to prod.
 *
 * 2026-12-11 (same branch, Wendy's fact-check and Mackey F5/F6, Joey's go): the Emails we send you section now
 * matches the code: clips are one email per 10-minute batch, thread emails batch for 15 minutes from the first item,
 * workout completed lists duration, first session and PR exercise names and says the link holds the athlete's id,
 * the weekly says "of N planned", retention counts from the due time, unsubscribe is a mail-app button plus an in-app
 * link, Reply-To is a Gmail mailbox, and the Resend gaps are replaced by Resend's own statements (research read
 * 2026-12-11, worded as "Resend states"). Only the sending region is still a Gap. The numbers on this page are pinned
 * to the code constants by app/privacy-email-claims.test.tsx. The "Last updated" date is LEGAL_UPDATED_ISO in
 * lib/marketing/config.ts (11 December), no longer derived from the version strings.
 *
 * 2026-12-11 (health consent required at sign-up, Joey's decision): the health bullet in section 3 no longer calls the
 * consent "optional"; it says it is ticked separately when creating an account, because bodyweight, notes, replies and video
 * are part of how the app works, and that it can be taken back on Me with the rest of the app still working (withdrawal
 * switches the health features off; it does not close the account). Reworded the same day: an earlier draft said the
 * "service is not offered without it", which overstated the product. PRIVACY_VERSION and HEALTH_CONSENT_VERSION NOT bumped here (same-day bumps are not allowed, 2026-12-12
 * is live, and a bump needs a Functions redeploy first); the PR says whether a bump is needed and Joey decides.
 *
 * [SME to confirm] the health wording as a whole: that explicit consent is the
 * right basis for bodyweight, notes and video; that holding withdrawn data for
 * 90 days (rather than deleting it at once) has a lawful basis once consent is
 * withdrawn, and what that basis is; that "held, readable only by you" is a
 * fair description for a service whose operator can reach all data; and that
 * the backup tail after deletion (lib/legal/backup-window.ts) is acceptable.
 *
 * 2026-12-09 (W5, Joey's words to Manager 2): the Art 13 facts Joey confirmed
 * are in. Postal address is LEGAL.address (relay address, with postcode),
 * ICO is "registration pending" (LEGAL.icoNumber = "pending"), the Appwrite
 * server is in the UK. The wording versions did not move: copy-only change.
 * Still Gaps, on purpose: the Appwrite Cloud region, and the transfer
 * mechanism for each US provider (see the processors section). Do NOT write
 * "no US provider": Vercel, Google, Apple, Cloudflare, Resend and the browser
 * push services are US companies.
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
            {/* The sign-up form: docs/early-access.md. The row's columns are appwrite/schema/index.ts, early_access_requests. */}
            <Strong>Waiting list.</Strong> When you ask for founding-coach access on our website, we store the email address you
            give, how many athletes you coach if you choose to say, which form on the site you used, the time, and the exact
            wording of the promise the form showed you when you sent it. This request record does not hold your IP address or
            your browser; our hosting providers keep ordinary logs, which the section How long we keep it covers. We also keep a
            note of whether the two emails described below reached you and, if one did not, a short code, such as an
            error number or &apos;timeout&apos;.
          </LI>
          <LI>
            {/* Apple: lib/auth/session.ts maps `apple: OAuthProvider.Apple`, shown only when
                NEXT_PUBLIC_APPLE_SIGNIN is "on" (.env.example). Not switched on at launch: Joey's words of
                2026-12-09 as read by Manager 3 [Inference], planned for the later public release. Update this
                text and the processors list before it is. */}
            <Strong>Account.</Strong> Your name, email address and password (stored scrambled, so we never see it). If you
            sign in with Google we receive your name and email. Sign in with Apple is not switched on yet; we will update this
            policy before it is. Our database records the IP address, browser and device of each sign-in session.
          </LI>
          <LI>
            <Strong>Profile.</Strong> A display name, your sex (used to work out DOTS and shown to your linked coach), your
            units, and a profile photo if you add one.
          </LI>
          <LI>
            <Strong>Training.</Strong> Sessions and sets with load, reps, RPE and flags, notes you write, estimated,
            recorded and self-reported maxes, custom exercises, bodyweight entries, and days you mark as not training, with an optional note.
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
            <Strong>Push notifications.</Strong> Coaches only. If you are a coach and turn them on, the address your browser gives
            us for push messages and your notification choices.{" "}
            <Gap>whether a label for the device (such as &ldquo;iPhone&rdquo;) is also stored</Gap>
          </LI>
          <LI>
            {/* Design D0 and E1: email_outbox holds ids and timings only; email_prefs holds the switches. */}
            <Strong>Email notifications.</Strong> Your email switches, and a short record of each email we plan to send you:
            its kind, your account id, and when it was planned, sent or skipped. The record holds no email address, no
            name and no text from the email.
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
          <Strong>Health information.</Strong> Your bodyweight is information about your body. Notes, comments and video
          can reveal injury, illness or pain if you choose to write or show it. We show all of this only to the people
          listed in section 4 and never use it for advertising. Your sex, which we use to work out DOTS, and your training
          figures (load, reps, RPE and your maxes) are ordinary profile and training data. We do not treat them as health
          information, so they are not part of the separate health agreement, and your coach can see them once you link.
        </P>
        <P>
          We treat your bodyweight, your notes on sets, sessions and days you mark as not training, your replies on clips, and your video as
          health information. You can only use them once you have agreed to that separately, and you can take your
          agreement back at any time on Me, under Privacy. The fact that you marked days as not training, with their dates, and your
          coach&apos;s own comments are not covered by that agreement: they carry on reaching you and your coach after you
          take it back. The one change is email: the text of a coach&apos;s comment is left out of the email about it unless
          you have agreed (see Emails we send you); the comment itself stays in the app.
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
            <Strong>To confirm your request and tell you when founding places open.</Strong> We email you once straight away
            to confirm we have it, and once more when founding places open. We use the address for nothing else, apart from emailing ourselves a copy so we know someone asked, and we will
            reply if you write to us. Basis: your consent, which asking for access gives. You can withdraw it at any time by
            replying to any email we send you about this, or by emailing {mail}, and we will delete your request.
          </LI>
          <LI>
            <Strong>To email you about your coaching</Strong>, as listed under Emails we send you. Basis: contract, because these
            are messages about an account you opened. They carry no promotion.{" "}
            <Gap>solicitor to confirm the basis for these emails and that they are service messages, not direct marketing</Gap>
          </LI>
          <LI>
            <Strong>To keep the service secure and working</Strong>: rate limits, checks that reject forged or malformed data,
            and fixing faults. Basis: our legitimate interest in a service that is safe to use.
          </LI>
          <LI>
            <Strong>To answer your messages.</Strong> Basis: legitimate interest, or contract if you are a customer.
          </LI>
          <LI>
            <Strong>Health information you choose to record</Strong>: your bodyweight, notes (including notes on days you mark as not training), replies
            on clips and video. Basis: your explicit consent, which is separate from the Terms. You tick it separately when you create your account, because
            bodyweight, notes, replies and video are part of how the app works. You can take it back at any time on Me, under Privacy, and the rest of the
            app keeps working. If you take it back, your coach stops seeing that information, you cannot add more, and what is already stored is held and
            then deleted, as set out under How long we keep it.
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
            shows you the same list before you link. If you turn health information off, your bodyweight, notes (including notes on days you mark as not training), replies on clips and videos stop being shown to them; that you marked days as not training, and their own comments, do not.{" "}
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
            support it. No feature of the service uses AI. I use an AI coding tool, Claude Code from Anthropic, under an Enterprise plan with training on our
            data switched off, to develop and maintain it, and while it works it can see the data it is working on, including live data it can reach through
            the admin key. Each use of the admin key is logged.{" "}
            <Gap>the data processing terms with the provider, and a solicitor to say whether the provider is a processor</Gap>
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
    id: "email",
    title: "Emails we send you",
    body: (
      <>
        {/* Rules: Email Notifications Design.md sections A1, B2, D1, E1 to E3 (RubbleOS, SticksNBoulders HQ Resources).
            Present tense on purpose: this text deploys with EMAIL_NOTIFICATIONS_LIVE, which Joey flips. */}
        <P>Besides the account emails and the waiting-list emails described above, we send these. All come through Resend, who is named under Who handles it for us.</P>
        <UL>
          <LI>
            <Strong>Sign-up with an access code.</Strong> You get a welcome email. The coach whose code you used gets a short
            note that you joined.
          </LI>
          <LI>
            <Strong>Program updated.</Strong> To an athlete, when their coach publishes or changes their program.
          </LI>
          <LI>
            <Strong>Workout completed.</Strong> To a coach, when a linked athlete finishes a session: the athlete&apos;s first
            name, the time it finished, how long the session lasted, the number of sets, the total weight lifted, whether it was the
            athlete&apos;s first session, and each new personal record with its exercise, load and reps, marked &ldquo;Estimated
            max&rdquo;, &ldquo;Heaviest yet&rdquo; or &ldquo;Rep record&rdquo;. The link in the email to
            the athlete&apos;s page contains the athlete&apos;s account id. If the athlete has agreed to share health
            information, it also says how many clips they recorded.
          </LI>
          <LI>
            <Strong>Weekly summary.</Strong> To an athlete on Sunday evening, for each week in which they finished a session:
            their sessions (with &ldquo;of N planned&rdquo;, the number of published program days that week, when we know it),
            sets, total weight lifted, the weight lifted on each day, the change on last week, personal records, their
            heaviest squat, bench and deadlift set of the week, and what is next in their program. A week with no finished session gets none.
          </LI>
          <LI>
            <Strong>Clips ready.</Strong> To a coach, when a linked athlete has added clips to a workout, as one email per
            batch of clips, naming the exercises and giving each clip&apos;s set with its load and reps. A batch is the 10 minutes after the first clip; a clip added after that
            starts the next batch, so one workout can produce more than one email. That a clip exists is itself health information, so this email is sent only if the
            athlete has agreed to share it.
          </LI>
          <LI>
            <Strong>A comment on a clip, and replies in its thread.</Strong> When a coach comments on an athlete&apos;s clip,
            the athlete gets an email, with the comment text in it only while the athlete has agreed to share health data.
            When either of them replies in that thread, the other gets an email only while the athlete has agreed to share
            health data. Comments and replies are gathered for 15 minutes after the first one and go in one email; the next one after that starts a new batch.
          </LI>
        </UL>
        <P>
          <Strong>The comment emails carry the words themselves, while you have agreed.</Strong> When an email shows text,
          it shows the latest three comments or replies, each cut to 280 characters, and says how many more there are in
          the app. The subject and the preview line never carry the text; they carry the other person&apos;s first name and,
          when the email shows text, a count. Because the text goes in the email, it also goes to Resend, and it can be
          health information if you or your coach write it. A coach&apos;s comment to an athlete includes its text only while
          the athlete has agreed to share health data. Otherwise the athlete gets an email that says only &ldquo;A new comment
          from&rdquo; the coach&apos;s first name and &ldquo;open the app&rdquo;, with no text and no count; if the batch holds comments
          from two coaches, it names neither. A reply in a thread, whether it is the coach&apos;s to the athlete or the
          athlete&apos;s to the coach, is emailed only while the athlete has agreed to share health data, and we check that
          again at the moment of sending, so taking the agreement back stops an email that has not gone yet. If the athlete
          has not agreed, replies are not emailed at all, and a batch that holds both a comment and a reply sends nothing. No email carries your bodyweight or your notes.
        </P>
        <P>
          <Strong>We cannot take an email back.</Strong> Taking back your health agreement, or deleting what we hold, does
          not reach an email already sent, the copy in the recipient&apos;s mailbox, or Resend&apos;s own record of it.
        </P>
        <P>
          <Strong>Who it comes from.</Strong> The sender is messages@sticksnboulders.co.uk. If you reply to an email, your
          reply goes to {mail}, a Gmail mailbox hosted by Google, not to your coach or your athlete. A reply can contain
          anything the person writes, and replies to that address are handled as support email. We never put one
          person&apos;s email address in a message to the other. To write to them, use the app.
        </P>
        <P>
          <Strong>Turning them off.</Strong> Every notification email carries an unsubscribe button in your mail app (one
          click) and a link to manage email notifications in the app. On Me, under Email, you can switch each
          kind off, or all of them. Every kind is on by default, the weekly summary included. We do not send a kind you have
          switched off, and we check your switches again at the moment we send, so a switch also stops an email that is
          still waiting. The welcome email has no switch, because it is sent once, before you can reach the settings.
          Password resets and other account emails always send.
        </P>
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
            <Strong>Appwrite</Strong>, our database, sign-in and file storage, currently run by us on our own servers in the UK. We plan to move to Appwrite Cloud in 2027, in{" "}
            <Gap>region</Gap>; we will update this policy first.
          </LI>
          <LI>
            <Strong>Cloudflare</Strong> sits in front of our database and carries your traffic to it, so it can see that
            traffic in transit.
          </LI>
          <LI>
            <Strong>Resend</Strong> sends our emails: account emails, such as password resets, the two waiting-list emails
            described above, and the notification emails under Emails we send you. For each email, your email address, your
            name as it appears in the email, its subject and its full text go to Resend so it can deliver it. For the
            comment and reply emails, while the athlete has agreed to share health data, that text includes the comment or reply itself, which can be health information. Resend
            states that it keeps the content and logs of what it sent for 30 days. We also email ourselves a copy of
            each request (the address, how many athletes you coach, the form and the time) so we know someone asked; Resend
            delivers that copy too, and it sits in our mailbox, hosted by Google (Gmail).{" "}
            Resend stores its account data in the United States, whatever sending region is chosen. Resend states that it
            participates in the EU-US Data Privacy Framework, including the UK Extension, and that its data processing
            agreement incorporates standard contractual clauses with the UK Addendum; we have not checked those statements
            ourselves. We cannot recall an email once it is sent. Resend will delete specific sent emails early only to help us
            answer an erasure request, and that does not recall mail already delivered.{" "}
            <Gap>which sending region we chose for messages@sticksnboulders.co.uk</Gap>
          </LI>
          <LI>
            {/* docs/push-notifications.md: coaches only; name, up to 140 characters of a reply, or the dates of days marked as not training (never the note). */}
            <Strong>Google</Strong> (sign-in with Google, and Gmail, which hosts the mailbox that holds our copy of each
            waiting-list request and the emails you send us), and the browser push services
            of <Strong>Google, Apple, Mozilla and Microsoft</Strong>, which deliver notifications. Sign in with Apple is not
            switched on yet; we will update this policy before it is. Push notifications go only to
            coaches. One can carry an athlete&apos;s display name and either up to 140 characters of their reply or the dates
            of days they marked as not training, and it shows on the coach&apos;s lock screen.
          </LI>
        </UL>
        <P>
          Several of these are US companies, so some of your personal data is processed in the US or can be reached from
          there. For Resend, the safeguards it states are set out above. We are confirming the legal safeguard for the others and will name it here before this policy is final.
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
            <Strong>Waiting-list requests</Strong> until founding places have opened and you have been invited, or for 12
            months if you are not, or until you ask us to delete the request. When you ask, we delete the request and our
            mailbox copy of it. Resend states that it keeps its record of the emails it sent for 30 days. Backups of the
            request age out on the fixed schedule in the Backups paragraph below.{" "}
            <Gap>deletion on request is by hand; automatic deletion after 12 months ships after the alpha, and until then nothing is deleted automatically</Gap>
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
            {/* lib/email/outbox.ts RETENTION_MS (90 days): the live flusher deletes sent, skipped and failed outbox rows whose
                due_at is older than that (appwrite/documents/email-outbox-admin.ts listExpired). Dry runs delete nothing. */}
            <Strong>Email records and switches.</Strong> The record of each email we plan to send you (its kind, your account id
            and the times, with no address, name or text) is deleted 90 days after the time the email was due to be sent, once it has
            been sent, skipped or has failed. Your switches stay while you have an account. Resend states that it keeps each email,
            including its text, and its logs for 30 days. We do not send an email of a kind you have switched off.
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
        {/* The hold: appwrite/documents/health-sync.ts (withdrawal), scripts/health-prune.mts (90 days, once
            written), the Privacy settings delete action (components/consent/privacy-settings.tsx). Held data is in
            the DSAR export (scripts/dsar/scope.ts, health_holds) and in the nightly dump (it is a schema table). */}
        <P>
          <Strong>Health information you have turned off.</Strong> When you take back your health consent, your coach can no
          longer see your bodyweight entries, your notes on sets, sessions and days you mark as not training, your replies on clips, or your
          video clips in the app. We do not delete them at that moment. We hold them, away from your coach, for 90 days after
          you took your consent back, and then delete them from the live service. While they are held your coach cannot read
          any of it. You can still see your own weigh-ins and replies in the app. Your notes and clips are no longer shown on
          your sets, sessions and not-training days, but they are kept where only you and the people who run the service can read
          them, and they are included if you ask us for a copy of your data. If you turn health information back on within the 90 days they come back.
          To delete them sooner, use Delete what&apos;s held now on Me, under Privacy (it appears while health information
          is off), or email us. Deleting is permanent.
        </P>
        <P>
          <Strong>If you never agreed, or the wording changed since you did.</Strong> The 90 days start only when you take
          your consent back. If you have not agreed to the current wording, any bodyweight, notes (including notes on days you mark as not training), replies
          or video you added earlier stay hidden from your coach. We do not delete them automatically yet. If you never agree, or do not agree to a new version, we plan to delete what is
          hidden 12 months after we first hid it, and we will email you 30 days before. You can delete them yourself with
          Delete what&apos;s held now, or ask us to, and if you agree they come back.{" "}
          <Gap>that deletion is not built yet: it ships after go-live and before the first hidden data turns 12 months old (October 2027); until then nothing of a never-agreed athlete is deleted automatically</Gap>{" "}
          <Gap>solicitor to confirm the basis for keeping health information that is hidden from the coach but not deleted when someone never agreed</Gap>
        </P>
        <P>
          Three things deletion does not reach. Backups of your account taken before the deletion still hold the data until
          they expire, which is {BACKUP_WINDOW_SHORT} (see below), so held data that you leave alone after taking your consent
          back is gone from the live service after 90 days and from backups of your account {BACKUP_WINDOW_SHORT} after that.
          Emails we have already sent: a reply of yours that went to your coach by email sits in their mailbox and in
          Resend&apos;s record, and taking your consent back does not recall it. And we cannot
          delete what your coach has already seen and kept, such as a screenshot or a note of their own.
        </P>
        {/* docs/backups.md sections 2, 3 and 3a: the nightly dump on the server, its replica on another virtual disk of
            the same physical server, the weekly whole-server copy and the video snapshots. The window is
            lib/legal/backup-window.ts; the four protected archives are listed in docs/backups.md 3a. The weekly
            vzdump job first runs Sunday 2026-12-13 and no weekly archive exists before then, so the text says it
            starts on that date; once the first archive is on atlas, change "starts on 13 December 2026" to "is kept". */}
        <P>
          <Strong>Backups.</Strong> We take a backup of the service every night so that we can restore it if something goes
          wrong. A second copy of it is kept on another virtual disk of the same physical server, a weekly copy of the whole
          server starts on 13 December 2026, and snapshots of our video storage are kept. Each is deleted on its own timetable. {BACKUP_WINDOW_LONG}{" "}
          Nobody uses them except to restore the service. Both copies are on servers we control, with access limited by
          network and account permissions, and the copy between them travels over encrypted SSH. Because both are on the same
          physical server, they would not survive losing it, which is why we promise no backup (see Security below).
        </P>
        <P>
          <Strong>Archives kept longer.</Strong> Yes, we keep some copies for longer than that: four
          whole-server archives, taken in January 2025, May 2025, 20 September 2026 and 25 September 2026, are protected from
          deletion and have no end date. A fifth copy, of our database and its settings, was taken on 14 September 2026 before a
          software upgrade and has no end date yet.{" "}
          <Gap>the date this fifth copy will be deleted (Joey to set)</Gap> All five were taken before the first real account was
          created. Any earlier account was a test account of mine, with no other person&apos;s data. So they hold none of your
          account&apos;s data and are not backups of your account.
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
          We take nightly backups for our own recovery (see How long we keep it), but we make no promise that a backup of your data exists,
          or that we can restore it, during the beta. A backup is not a substitute for your own copy: export your training log
          if you want one.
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
