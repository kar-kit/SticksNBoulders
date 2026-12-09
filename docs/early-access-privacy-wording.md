# Early-access sign-up: proposed privacy wording

**A proposal for Mr. Mackey and Joey. Nothing here has been applied.** The consent
gate, `app/privacy/page.tsx` and `app/terms/page.tsx` were not touched. This is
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
