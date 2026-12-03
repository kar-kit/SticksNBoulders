# Early-access codes

New people can create an account only if they hold an early-access code. Joey
issues codes from a tailnet-only dashboard (`docs/access-code-dashboard.md`),
sees which are unclaimed, claimed, expired or revoked, and sends each code by
hand. A code works once, expires after 1 to 90 days, and can carry one coach, in
which case the person who claims it is linked to that coach straight away, with
the same result as redeeming that coach's `SNB-` invite code
(`docs/invite-codes.md`). Joey never creates accounts from the dashboard; people
create their own.

**The gate is on by default.** Every new account needs a code. Choosing "Create
account" (or arriving on `/sign-in?mode=create`) opens a popup that asks for the
code before any create-account field can be used; see "The popup" below.
`NEXT_PUBLIC_ACCESS_CODE_GATE` is only an emergency kill switch: set it to
exactly `off` and the sign-up form is the old one (Google and Apple in create
mode, `account.create` from the browser), and `POST /api/signup` and
`POST /api/signup/check` answer 404. Unset, `on`, `OFF`, `false` or anything else
leaves the gate on, so a typo can never be what opens sign-up. It is build-time,
so flipping it is an env change plus a redeploy.

## Design

**The enforcement is Appwrite's "Limit users" cap, not our code.** [Fact:
Appwrite 1.9.6 source, `account.php` and `users.php`] The cap refuses every
public way of making a user (browser `account.create`, OAuth first sign-in) and
does not apply to the admin `Users.create`. So the project cap is set to 1,
which closes public sign-up for good, and our server route is the one door
through it: it creates users with the API key. Neither the flag nor the popup
enforces anything. Gate on with the cap unset leaves the old door open (a
hand-made `account.create` call still works); cap set with the kill switch on
means nobody can sign up.

**The code is the row id.** Table `access_codes` (schema v29), server-only like
`invite_codes` but stricter: `permissions: []` and no row grants a read, not
even to the coach the code names. A code a session could list is a code it could
spend. Columns: `coach_id`, `label` (issuer note, a first name or initials,
never an email; an `@` is refused), `created_at`, `expires_at`, `status`
(`active` or `revoked`), `uses` (0 or 1, max 1), `claimed_by`, `claimed_at`.
"Claimed" and "expired" are derived, never stored, by one function
(`deriveAccessStatus`) that both the dashboard and the claim use, so a code the
dashboard calls active is one the claim accepts. Claimed wins over revoked wins
over expired, because that is the order things happened in.

**Format.** `EA-` plus 8 characters of the invite-code alphabet (30 characters,
no I, L, O, U, 0, 1): 30^8, about 6.6 * 10^11. Typed input is normalised, so
`ea 4f7k2x9m` and `EA-4F7K2X9M` are the same code.

**Code layout.** `lib/access/` holds the pure code format and the flag.
`appwrite/documents/access-code-admin.ts` is the only reader and writer
(server-only, deliberately not re-exported from the barrel); its
`checkAccessCode` is the read-only half the popup uses. The write-helper
guard test and the ESLint rule still hold: every mutation goes through
`write.ts`, and the atomic counter lives on a separate `CounterWriter`
interface so almost nothing can reach it. `app/api/signup/` is the route.
`app/api/signup/check/` is the popup's read-only check. `admin/` is the
dashboard, a separate process.

## The popup

The popup is UX. It is never the gate: the claim inside `POST /api/signup` is,
so a client that skips the popup still cannot make an account.

When someone chooses "Create account", or arrives on `/sign-in?mode=create`, a
modal dialog (the repo's `components/ui/dialog.tsx`, a native `<dialog>` opened
with `showModal()`) asks for the early-access code. It says in one sentence that
Sticks N Boulders is early access and the coach gave them a code, with a
Continue button and "I already have an account". Until a code has been accepted,
name, email, password and the submit button are disabled, and the page behind
the dialog is inert.

- **Continue** calls `POST /api/signup/check`. Valid closes the popup and the
  form shows the code locked in, with a small "Change code" link, and the
  fields enabled. Not valid shows "That code isn't valid or has expired. Ask
  your coach for a new one." and stays in the popup. A check that could not be
  made (offline, rate limited, server error) says so instead; it is never shown
  as a wrong code.
- **Escape, a click on the backdrop, and "I already have an account"** go back
  to sign-in mode. Closing it never opens the form.
- If the code stops being good between the popup and the submit (someone else
  claimed it), the server's `invalid-code` reopens the popup with the same
  message, and what was typed in the other fields stays.
- The code field has `autocomplete="off"`, `inputmode="text"`, shows capitals,
  and is normalised on blur and on paste (`normaliseAccessCode`), so
  `ea 4f7k2x9m` becomes `EA-4F7K2X9M`.
- On a phone the popup sits near the top so its buttons are above the keyboard,
  and on the way out it blurs the field and puts the page back where it was, so
  the F24 keyboard gap does not come back. Motion is the Dialog's and respects
  `prefers-reduced-motion`.
- Google and Apple are hidden in create mode (email and password only). In
  sign-in mode they stay, for existing accounts.
- A real name is required: trimmed, not empty, no `@`. The server folds the name
  to NFKC first, so a full-width `＠` or a small commercial at is caught as well,
  and it is the folded form that is stored. The form says so inline and the
  server answers 400 `invalid-name`, so Appwrite's fallback name (the email's
  local part) can never be created through this route. The dashboard shows names,
  so an address must not get there.
- An email longer than 254 characters, or one that is not shaped like an
  address, is a 400 `invalid-email`, refused before any code is spent or any
  rate-limit budget counted.

### POST /api/signup/check

`POST { code }` answers `200 { valid: boolean }`. Unknown, malformed, expired,
revoked and already-claimed codes are all `{ valid: false }`: the same uniform
refusal as the claim. It does one point read through `checkAccessCode` and
`deriveAccessStatus`, the function the claim and the dashboard use, so valid
means "the claim would get past its filter". It never claims, releases, records
or writes, and a `true` reserves nothing.

- 400 for a body that is not JSON, not an object, or has no string `code` (or one
  over 64 characters). Spends no rate-limit budget.
- Something that cannot be a code (wrong length, characters outside the
  alphabet) is `{ valid: false }` with no database read and no budget spent.
- 429 with `Retry-After` after 20 lookups from one caller address in 10
  minutes, with its own in-memory limiter (`lib/auth/rate-limit.ts`), so per
  instance. Together with the signup route's 20 that is at most 40 guesses per
  address per window per instance, against 6.6 * 10^11 codes. [Inference]
- 500 `{ error: "failed" }` when the database is down or the schema is missing
  (a missing table or database), never `valid: false`.
- 404 for every other method, and for POST while the kill switch is set.

## Claim flow

```
browser                POST /api/signup                         Appwrite
  |  { code, email,           |                                    |
  |    password, name } ----->|                                    |
  |                           | kill switch set?     -> 404        |
  |                           | shape checks (name, email) -> 400  |
  |                           | rate limit (IP, email) -> 429      |
  |                           | normalise code; bad -> invalid-code|
  |                           | password < 8        -> weak-password
  |                           |                                    |
  |                           | 1. read code, derive status        |
  |                           |    not active    -> invalid-code   |
  |                           | 2. resolve coach (live account?)   |
  |                           | 3. increment uses, max 1  -------->| atomic
  |                           |    refused       -> invalid-code   |
  |                           | 4. Users.create  ----------------->|
  |                           |    refused: release the claim,     |
  |                           |    then email-taken / weak-password|
  |                           |    / 400 invalid-email / 500       |
  |                           |    unknown failure: look the email |
  |                           |    up, release only if no account, |
  |                           |    then 500                        |
  |                           | 5. record claimed_by, claimed_at   |
  |                           | 6. link coach (row, then circle)   |
  |<-- 200 created, linked ---|                                    |
  |                           |                                    |
  | createEmailPasswordSession (browser, as after the old sign-up) |
```

Steps 1 and 2 are a cheap filter. Step 3 is what decides: `incrementRowColumn`
on `uses` with `max: 1`, so of two simultaneous requests the database refuses
the second. [Unverified: against a real Appwrite. The unit tests use a fake that
behaves as the code assumes; `npm run appwrite:probe` and `npm run
e2e:access-code` are written to prove it live and have not been run.]

## Failure modes

- **Every code failure is one answer.** Unknown, malformed, expired, revoked and
  already-claimed all return `{ status: "invalid-code" }`, so the form is not an
  oracle for which codes exist. The password-length check does not depend on the
  code, so it leaks nothing either. `email-taken` is only reachable with a valid
  unspent code.
- **`Users.create` refused** (taken email, refused password, refused address):
  Appwrite rejected the request before making an account, so the claim is
  released and a typo does not burn a code. Release only touches a claim with no
  `claimed_by`, so a recorded claim is never handed to a second person.
  `general_argument_invalid` is read by the parameter its message names:
  `password` is `weak-password`, `email` is a 400 `invalid-email`, and one that
  names neither is released and then a 500, not guessed at.
- **`Users.create` fails without saying whether it made the account** (a
  timeout, a dropped response, a 5xx): the account may exist, so the address is
  looked up first (admin Users list, email equal). If it exists the claim is
  kept, nothing is recorded (the account may be one from before), a masked
  warning is logged (no email, no whole code) and the answer is 500. The person
  signs in with the password they chose; the code shows as claimed with no
  claimant. If no account exists the claim is released and the answer is 500. If
  the lookup itself fails the code is left burned, because a burned code Joey
  can reissue and a code spent twice he cannot.
- **Recording the claimant fails:** the account exists and the code is spent,
  which is true. Logged. The cost is a blank "claimed by" on the dashboard.
- **Linking fails after the account exists:** the claim and account stay,
  response is `linked: false`, logged. If the row was written but the circle
  membership was not, the athlete is linked and the coach sees nothing yet
  (`linked-not-visible`); redeeming the coach's invite code repairs it.
- **Release itself fails, or a request dies after the increment:** the code
  stays burned, visible as claimed with no claimant. Issue another.
- **A coach whose account is gone:** the claim still succeeds and links nobody.
- **The session after sign-up fails** (dropped connection): the account exists
  and the code is spent, so the form switches to sign-in mode with a message.
- **Database down, or schema missing:** thrown as 500 and logged, never turned
  into `invalid-code`, so an outage is not mistaken for a wrong code. Only
  `row_not_found` means "no such code". Appwrite answers 404 for a missing table
  (`table_not_found`) and a missing database (`database_not_found`) as well, and
  those throw, as does any other error. [Fact: type strings read from
  `app/config/errors.php` in the Appwrite 1.9.6 container.]
- **Rate limits:** 20 attempts per caller address and 5 per email in 10 minutes,
  checked before the code is looked up. The limiter is in memory
  (`lib/auth/rate-limit.ts`), so on a multi-instance deploy each instance counts
  alone. [Inference] Even diluted a hundredfold that is nowhere near a search of
  6.6 * 10^11 codes with a handful live. Once a limiter holds more than 1000
  keys each request sweeps its expired entries (as `lib/api/v1/serve.ts` does),
  so a run of invented addresses does not grow the maps for the life of the
  process. The limits are unchanged.
- **Kill switch set (`NEXT_PUBLIC_ACCESS_CODE_GATE=off`):** both routes answer
  404 to every method; the form (no popup, providers in create mode, browser
  `account.create`, the email's local part as a stand-in name), the error mapping
  (`user_count_exceeded` stays a generic failure) and the behaviour are as they
  were before the gate. The kill-switch bundle contains the gated branch as dead
  code and the default bundle contains the ungated one; behaviour, not bytes, is
  what is unchanged.
- **New accounts are email and password only** while the gate is on, which is
  the default. Google and Apple stay for existing accounts (sign-in mode). A
  brand-new OAuth user is refused by the cap, and the form says an early-access
  code is needed.
- **Schema v29 not applied** and the gate on: the read of `access_codes` fails
  with `table_not_found`, which throws, so sign-up fails closed with a 500 in
  the log and nobody can create an account. That is safe, and it is why the
  schema goes first (below).

## What the dashboard may show

A display name (the profile's, else the account's, with anything containing an
`@` dropped), role, coach name, account status, registered and last-accessed
times, and the code they claimed. Never an email, phone, preferences, sex,
units, avatar or training data. That is enforced twice: the Users adapter
reduces an account to five fields before anything sees it and every row read
selects named columns, then the handler copies fields by name rather than
spreading, and drops user and coach ids.

## DSAR and erasure

`access_codes` is Joey's record of who he let in, so it outlives the people it
names (`docs/dsar-runbook.md` has the table row).

- **Export:** a claimant gets their own row, label included. A coach gets codes
  issued under them with `label` and `claimed_by` replaced by `[other person]`.
  `claimed_by` is a person column, so DSAR scope finds the claimant's row.
- **Erase a claimant:** `claimed_by` becomes `_erased_user` and `label` is
  cleared. `uses`, `claimed_at` and the dates stay, so a spent code stays spent.
- **Erase a coach:** `coach_id` becomes `_erased_user`. An unspent code stays
  live and links nobody, because the claim treats an invalid id as no coach.
  Unlike the coach's invite code, which goes with them, access codes are kept.

## Rollout order

Nothing below has been done as of this commit. Each step is Joey's to run.

Because the gate is **on by default**, a deploy turns it on with no further
switch. Deploying before schema v29 is applied makes sign-up fail closed (nobody
can create an account) rather than insecurely, but it still breaks sign-up for
everyone, so apply the schema first.

1. **Apply schema v29 to the live project first.** `appwrite:setup` creates the
   `access_codes` table and indexes. Dry run first; it should list only
   `access_codes`, because `consents` v28 is already live [Fact: dry run on
   2026-11-30 planned only `access_codes`].
2. **Start the dashboard** (systemd unit and `tailscale serve` are written in
   `docs/access-code-dashboard.md`, not installed). Issue a test code.
3. **Run `npm run e2e:access-code` and `npm run appwrite:probe` once** against a
   default build (kill switch unset). They write to the live project, so by hand
   only. They are the proof that the `max: 1` claim is atomic.
4. **Console: Auth > Settings > Limit users.** As of 2026-11-30 the console
   shows 10 with 4 live users. Set it to **1**, never 0, which means unlimited.
   This is what makes the gate real: with the cap above the user count, a
   hand-made `account.create` still works. (While the cap equals the user count,
   deleting one account, a DSAR erasure for one, opens a public slot, which is
   why 1 and not the count.) Until the new build is live, a cap of 1 means
   nobody can sign up, which is the fail-closed direction.
5. **Merge and deploy**, with `NEXT_PUBLIC_ACCESS_CODE_GATE` unset in Vercel.
   The popup is live; sign-up works only through `/api/signup`.

Steps 4 and 5 can go either way round. Cap first leaves a short window where
nobody can sign up; deploy first leaves a short window where the popup is
UX-only and a hand-made `account.create` still works. Cap first is the
stricter choice.

Rollback, in this order: console cap back to its previous value (10 on
2026-11-30; 0 is unlimited), then set `NEXT_PUBLIC_ACCESS_CODE_GATE=off` in
Vercel and redeploy. Cap first, then the kill switch: the other order leaves the
form on the browser route while the cap still refuses it. Accounts made through
the gate are ordinary accounts and stay.
