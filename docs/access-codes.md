# Early-access codes

New people can create an account only if they hold an early-access code. Joey
issues codes from a tailnet-only dashboard (`docs/access-code-dashboard.md`),
sees which are unclaimed, claimed, expired or revoked, and sends each code by
hand. A code works once, expires after 1 to 90 days, and can carry one coach, in
which case the person who claims it is linked to that coach straight away, with
the same result as redeeming that coach's `SNB-` invite code
(`docs/invite-codes.md`). Joey never creates accounts from the dashboard; people
create their own.

The gate ships behind `NEXT_PUBLIC_ACCESS_CODE_GATE`, like the consent flow.
Unset, which is how production runs, nothing changes: the sign-up form calls
`account.create` from the browser exactly as before, and `POST /api/signup`
answers 404.

## Design

**The enforcement is Appwrite's "Limit users" cap, not our code.** [Fact:
Appwrite 1.9.6 source, `account.php` and `users.php`] The cap refuses every
public way of making a user (browser `account.create`, OAuth first sign-in) and
does not apply to the admin `Users.create`. So the project cap is set to 1,
which closes public sign-up for good, and our server route is the one door
through it: it creates users with the API key. The flag moves the form and the
route together but enforces nothing. Flag on with the cap unset leaves the old
door open; cap set with the flag off means nobody can sign up.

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
(server-only, deliberately not re-exported from the barrel). The write-helper
guard test and the ESLint rule still hold: every mutation goes through
`write.ts`, and the atomic counter lives on a separate `CounterWriter`
interface so almost nothing can reach it. `app/api/signup/` is the route.
`admin/` is the dashboard, a separate process.

## Claim flow

```
browser                POST /api/signup                         Appwrite
  |  { code, email,           |                                    |
  |    password, name } ----->|                                    |
  |                           | flag off?            -> 404        |
  |                           | shape checks         -> 400        |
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
  |                           |    fails: release the claim,       |
  |                           |    then email-taken / weak-password|
  |                           |    / 500                           |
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
- **`Users.create` fails** (taken email, refused password): the claim is
  released, so a typo does not burn a code. Release only touches a claim with no
  `claimed_by`, so a recorded claim is never handed to a second person. Any
  other failure also releases, then returns 500.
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
- **Database down:** thrown as 500, never turned into `invalid-code`, so an
  outage is not mistaken for a wrong code.
- **Rate limits:** 20 attempts per caller address and 5 per email in 10 minutes,
  checked before the code is looked up. The limiter is in memory
  (`lib/auth/rate-limit.ts`), so on a multi-instance deploy each instance counts
  alone. [Inference] Even diluted a hundredfold that is nowhere near a search of
  6.6 * 10^11 codes with a handful live.
- **Flag off:** the route answers 404 to every method; the form, the error
  mapping (`user_count_exceeded` stays a generic failure) and the bundle's
  behaviour are as before. The flag-off bundle still contains the gated branch as
  dead code; behaviour, not bytes, is what is unchanged.
- **New accounts are email and password only** while the gate is on. Google and
  Apple stay for existing accounts (sign-in mode). A brand-new OAuth user is
  refused by the cap, and the form says an early-access code is needed.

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

1. **Merge and deploy with the flag unset.** Nothing changes for users.
2. **Apply schema v29 to the live project, before any deploy with the flag on.**
   `appwrite:setup` creates the `access_codes` table and indexes. Dry run first;
   it should list only `access_codes`, because `consents` v28 is already live
   [Fact: dry run on 2026-11-30 planned only `access_codes`].
3. **Console: Auth > Settings > Limit users.** As of 2026-11-30 the console
   shows 10 with 4 live users. Lower it to 4 now: it closes public sign-up, and
   the gate is not open yet. Before enabling the gate, set it to **1**. Never 0,
   which means unlimited. 4 is only a holding value: while the cap equals the
   user count, deleting one account (a DSAR erasure) opens a public slot. 1 has
   no such gap.
4. **Start the dashboard** (systemd unit and `tailscale serve` are written in
   `docs/access-code-dashboard.md`, not installed). Issue a test code.
5. **Run `npm run e2e:access-code` and `npm run appwrite:probe` once** against a
   build with the flag on. They write to the live project, so by hand only.
   They are the proof that the `max: 1` claim is atomic.
6. **Set `NEXT_PUBLIC_ACCESS_CODE_GATE=on` in Vercel and redeploy.** It is
   build-time. With the cap at 1, sign-up now works only through `/api/signup`.

Rollback, in this order: console cap back to its previous value (10 on
2026-11-30; 0 is unlimited), then unset the flag and redeploy. Cap first, then
flag: the other order leaves the form on the browser route while the cap still
refuses it. Accounts made through the gate are ordinary accounts and stay.
