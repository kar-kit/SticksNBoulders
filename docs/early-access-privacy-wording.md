# Early-access sign-up: proposed privacy wording

**Applied on 2026-12-09 (round 10, W5), with Mr. Mackey's round 7 corrections: see "Applied wording" at the end. The sections below are the original proposal.** The consent
gate and `app/terms/page.tsx` were not touched. This is
what the sign-up flow in `docs/early-access.md` needs the policy to say once it is
live, with what each change is based on. It flags; it is not legal advice. Points
that need a solicitor are marked [SME to confirm].

## Why the policy has to change

The live draft describes a different flow. Today `app/privacy/page.tsx` says
asking for access "opens an email to us" and that the waiting-list address is used
"for that one message". The new flow is a form that stores a row, sends the
person a confirmation, sends a copy of the request to Joey, and later sends one
more email when places open. Four statements are now wrong or incomplete:

1. **What we collect** (the waiting-list bullet). It describes a mailto.
2. **Why we use it.** "That one message" is the second email, but there are now
   two: the confirmation straight away, then one when places open.
3. **Who we share it with.** Resend is named for account emails only.
4. **How long we keep it.** The 12 month line stands, but its Gap ("automatic
   deletion ships after the alpha") now has a table behind it, and there are
   copies outside the table.

The form's own consent line (stored with each request, `lib/marketing/leads.ts`
`EARLY_ACCESS_CONSENT`, version `2026-12-09`) already says the right thing: "No
card. We will email you to confirm this request, then once more when founding
places open. No newsletter, nothing else." The policy should match it word for
word in meaning.

## Proposed replacements

Wording is plain on purpose. Square brackets are decisions or facts to confirm.

### What we collect: replace the waiting-list bullet

> **Waiting list.** When you ask for founding-coach access on our website we store
> the email address you give, how many athletes you coach if you choose to say, which
> form on the site you used, the time, and the exact wording of the promise the form
> showed you when you sent it. We do not store your IP address or your browser. We
> also keep a note of whether the two emails below reached you, and, if one did not,
> a short reason such as "rejected" or "timeout".

Basis: [Fact] the table's columns (`appwrite/schema/index.ts`, `early_access_requests`);
no IP or user agent is written (the column list is closed).

### Why we use it: replace the waiting-list bullet

> **To confirm your request and tell you when founding places open.** We email you
> once straight away to confirm we have it, and once more when founding places open.
> We use the address for nothing else, and we will reply if you write to us. Basis:
> your consent, which asking for access gives. You can withdraw it at any time by
> replying to either email or writing to [contact address], and we will delete your
> request.

Add: the confirmation email carries a reply-to-remove line and a `List-Unsubscribe`
mailto header, so withdrawing is one reply. [Fact] `lib/marketing/email/deliver.ts`.

### Who we share it with: extend the Resend line

> **Resend** sends account emails, such as password resets, and the two waiting-list
> emails above. When you ask for access, your email address and the text of those
> emails go to Resend so it can deliver them. Resend keeps its own record of what it
> sent. [Resend's location and how long it keeps that record.]

[Unverified] Resend's retention for send logs on this account and where it processes
data: read it from Resend's own terms and account settings. [SME to confirm] whether
Resend is a processor here (it is on the account-emails line already) and that the
data processing terms are in place.

Also true, and worth one clause because the notification is a second copy of the
address: **we email ourselves a copy of each request** (the address, the athlete band,
the form and the time) so we know someone asked. That copy sits in a mailbox, which
the retention line below has to cover.

### How long we keep it: update the waiting-list retention bullet

> **Waiting-list requests** until founding places have opened and you have been
> invited, or for 12 months, whichever comes first. If you ask us to remove you we
> delete the request. [The copy in our mailbox and in Resend's record are cleared
> on request too.]

Replace the Gap with a narrower one: *deletion on request is by hand; automatic
deletion after 12 months is not built.* [Fact] the dashboard's Delete removes the
row only; mailbox and Resend copies are not touched by it
(`docs/early-access.md`, Retention).

## Two things the proposal does not settle

- **Single opt-in.** Anyone can type someone else's address and that person gets one
  confirmation email. The email says why they got it and how to be removed, and the
  row stops a second one. Whether that is enough, or whether a confirm link is
  expected, is a call for Mr. Mackey. [SME to confirm] under PECR and UK GDPR for a
  one-off service email and for the later "places open" email.
- **Controller and legal basis wording.** The page already names a sole trader as
  controller; this proposal reuses that and adds no new claim about it.

## Checks before the wording goes live

1. Resend's data-processing terms and log retention (above).
2. That the Gap about automatic deletion is still accurate on the day.
3. That the form's consent line and the policy still agree if either is edited.
   `EARLY_ACCESS_CONSENT.version` exists so a change to the line is recorded per row.

## Applied wording (2026-12-09, `app/privacy/page.tsx`)

Mr. Mackey's round 7 (`mackey-round-7-pr155-f0a1085.md`, Major 1, Major 2, Minors 3, 4, 5) corrected the proposal in these ways, all applied:

- **Resend.** No bracketed placeholder. The page says Resend keeps its own record "for its own stated period" and shows where Resend processes the data, the route that protects it when it leaves the UK, and how long Resend keeps its record of sends as a plain Gap (renders as "[To confirm: ...]"). Joey fills it after reading Resend's data processing terms and its log-retention setting; then the Gap goes and the facts go in. [Unverified] until then. [SME to confirm] processor status and the transfer route.
- **IP and browser.** "This request record does not hold your IP address or your browser; our hosting providers keep ordinary logs", pointing to the Audit logs line in How long we keep it.
- **Withdrawal.** "replying to any email we send you about this", because only the confirmation reaches the person today.
- **Erasure.** The page promises deletion of the request and the mailbox copy only. It says Resend keeps its own record for its own stated period, and that backups of the request age out on the schedule in the Backups paragraph below; the six-week figure is not repeated.
- **Voice.** "we", as the rest of the page.
- **Gaps.** The "a waiting-list form is planned" Gap is gone (the form is built). The retention Gap is narrowed to "deletion on request is by hand; automatic deletion after 12 months ships after the alpha, and until then nothing is deleted automatically". The Resend Gap is new. Gap count on /privacy: 15 before, 15 after.
- **Version.** No bump: go-live is 2026-12-09 and the privacy label already equals it (Mackey Q4). If go-live slips past today, bump `PRIVACY_VERSION` only, to the real date.

Mr. Mackey's round 8 (`mackey-round-8-pr155-b7aa97e.md`, Minors A, B, C) added three final edits, applied the same day:

- **A.** The Why bullet says "We use the address for nothing else, apart from emailing ourselves a copy so we know someone asked, and we will reply if you write to us." The copy was only disclosed under processors before.
- **B.** The Collect bullet says a failed email leaves "a short code, such as an error number or 'timeout'", not a quoted "rejected". The row stores `http-<status>`, `timeout`, `network`, `bad-header` or `not-configured` (`lib/marketing/email/send.ts`, `deliver.ts`).
- **C.** (amended the same day) The Resend bullet says the copy "sits in our mailbox, hosted by Google (Gmail)", and the existing Google entry in Who handles it for us is extended to "Google (sign-in with Google, and Gmail, which hosts the mailbox that holds our copy of each waiting-list request and the emails you send us)". Joey confirmed the notify mailbox is a Gmail address; the address itself is not on the page. Google shares the page's existing wording on US processing and the transfer safeguard (the general paragraph under the processors list); no new Gap and no extra transfer statement. [Fact: Joey, 2026-12-09, via Manager 3] Mr. Mackey's round 9 (Minor D) added "and the emails you send us": replies, withdrawals and rights requests go to the public contact address, which is also Gmail. The first version of C said "with our email provider" because the provider was not yet named.

Resend's region is deliberately NOT stated. A sending region (Joey's screenshot shows eu-west-1) is not proof of where the whole record is processed, so the Resend Gap stays exactly as it was. Mr. Mackey asks for no further edit to `app/privacy/page.tsx` or `EARLY_ACCESS_CONSENT` after this head without her re-review, because the version label cannot tell two texts apart; record the commit SHA of the final text in the evidence file.

Tests: `app/privacy-early-access.test.tsx` pins each replaced string and fails on any bracketed text on /privacy that is not a rendered Gap.

## Applied wording: email notifications (2026-12-11, W28, Joey approved the wording)

`app/privacy/page.tsx` now has a section, Emails we send you (between Who can see your data and Who handles it for us), plus edits in What we collect, Why we use it, Who handles it for us and How long we keep it. Source of every rule: `Email Notifications Design.md` (RubbleOS, SticksNBoulders HQ Resources) sections A, B2, D0, E1 to E3, and G1, G3. The page is in the present tense and deploys with `EMAIL_NOTIFICATIONS_LIVE`, which stays off until Joey flips it.

- **One Resend statement.** The Resend bullet in Who handles it for us is the single place that says what Resend receives for each email: address, name as it appears, subject, full text. The waiting-list sentences stay as Mackey round 7 to 9 fixed them; the Resend Gap (where it processes, the transfer route, how long it keeps sends) is unchanged and still open. Joey's DPA approval is not verified here.
- **Which emails.** Welcome and coach "athlete joined" (access code), program updated, workout completed, weekly summary, clips ready, comment on a clip and replies in a thread.
- **Comment text.** The two comment emails carry the text (latest three, 280 characters each). Coach to athlete is not gated. Athlete reply to coach and clips ready send only while health consent is held (or the gate is off), checked again at send time; withheld or unknown sends nothing (B2, stricter than push).
- **Controls.** Unsubscribe link in every email, settings on Me under Email, every kind on by default including the weekly summary, no switch on the welcome email, account emails always send.
- **Sender.** `messages@sticksnboulders.co.uk`, Reply-To the support address (G3). The page prints the support address through `CONTACT_EMAIL`.
- **Retention.** Outbox rows (ids and timings, no address, name or text) deleted 90 days after sent, skipped or failed (design D0, an Inference until the flusher ships). Resend's own record is for its own stated period. Sent emails cannot be recalled by withdrawal or by deleting held data: added to the "does not reach" paragraph.
- **Versions.** `PRIVACY_VERSION` 2026-12-11 to 2026-12-12 (2026-12-11 is live on prod). `HEALTH_CONSENT_VERSION` and the consent screen text unchanged in that change; they moved separately to 2026-12-12 in branch `consent-copy-email` (Mackey F1: the consent screen now says clip and reply notifications go to the coach by email and cannot be taken back).
- **Tests.** `app/privacy-email-notifications.test.tsx` pins the section; `app/privacy-early-access.test.tsx` pins the Resend statement.

## Corrected to the code (2026-12-11, Wendy's fact-check and Mackey F5/F6, Joey's go)

The Emails we send you section, the Resend processor bullet and the retention bullet were reworded to match what the code does, and `app/privacy-email-claims.test.tsx` pins each number to its constant: the clips batch (`CLIPS_QUIET_MS`, 10 minutes from the first clip), the thread batch (`THREAD_WINDOW_MS`, 15 minutes from the first item), the snippet length (`COMMENT_MAX`, `REPLY_MAX`, 280), the outbox retention (`RETENTION_MS`, 90 days, counted from `due_at`, live runs only), and the sender and Reply-To (`lib/email/mail.ts`). The three Resend gaps became Resend's own statements (research read 2026-12-11, worded "Resend states", not as our verification): 30-day retention of content and logs, account data stored in the US whatever the sending region, DPF certification with the UK Extension, SCCs with the UK Addendum in its DPA, and deletion of specific sent emails only by asking Resend support. One Gap remains: which sending region was chosen for `messages@sticksnboulders.co.uk`. "Last updated" is now `LEGAL_UPDATED_ISO` in `lib/marketing/config.ts` (11 December 2026), not derived from the version strings, which stay 2026-12-12.

## Comment emails follow the health agreement (2026-12-11, after #176, Mackey F2)

The privacy page's comment-email wording now matches `b2Rule` (`lib/email/consent-policy.ts`): a coach's comment (6) carries its text only while the athlete has agreed to share health data, otherwise a text-free "A new comment from <first name>, open the app" with no count (and no name when two linked coaches are in one batch); a reply in a thread, 7a or 7b, is emailed only while the athlete has agreed. The page no longer says a coach's comment is emailed "whether or not the athlete has agreed". `app/privacy-email-notifications.test.tsx` pins the claim and `b2Rule`. `PRIVACY_VERSION` stays 2026-12-12 (same-day bumps are not allowed, and nobody holds consent on this text because #177 is not yet deployed to prod); the in-app statement that a coach's comments are not part of the health switch is unchanged and still true of what the app shows.
