# Profile: name, sex, units

Order 35. Small on the surface, and it fixes something larger underneath.

## The bug this ticket actually closes

**`createProfile` existed since Order 2 and was never called from anywhere.**

`fetchAthleteNames` reads the `profiles` table. So every athlete was nameless to
their coach: the coach's rail was empty, and `buildQueue` fell back to "Unnamed
athlete" for every clip in the Review Queue. The names looked like a display
problem and were a missing write.

`ensureMyProfile` is the fix, and it runs in two places:

- **`runOp`**, beside `ensureMyCircle` — the moment an athlete first writes
  something a coach will read. A set arriving from nobody is the state this
  prevents. Deliberately not awaited into the failure path: a profile that
  cannot be written must never stop a set from being logged.
- **The Me screen**, so opening Profile & Settings creates one for an account
  that has never logged anything.

Idempotent and memoised per page load, the same shape as `ensureMyCircle`. It is
seeded from the Appwrite account rather than from a form, so existing accounts
and Google sign-ins both get a row without anything standing between an athlete
and their first session.

## No server route, and why that is safe here

Every other owned table either goes through a route (`reference_maxes`,
`coach_athlete_links`) or was argued into client-writability (`set_reviews`,
`set_comments`). Profiles need neither argument:

**The row id IS the user id, and every permission on it names the owner.** So
Appwrite refuses a profile stamped for somebody else — the same stamping rule
that stopped a coach granting an athlete's read at Order 17, working in our
favour.

What it does not refuse is a row at somebody else's id stamped `read("users")`,
a role every session holds: a stranger can squat a new user's profile before
they onboard (docs/permission-audit.md, 27 Sep 2026). So `fetchProfile` only
trusts a row carrying `update("user:<user_id>")` at its own user's id, reads a
squat as absent, and the `validate-row` Function deletes it within seconds, after
which `ensureMyProfile` writes the real one. The audit asserts both.

Asserted rather than assumed: `npm run e2e:profile` tries to create a profile
under another user's id, correctly stamped, and expects to be refused.

## Sex: required by the blueprint, nullable in the schema

These genuinely conflict, and the conflict is resolved in the product rather
than in the column.

> **Blueprint:** "Sex is required, not optional, because the DOTS coefficients
> differ and there is no sensible default."
>
> **Schema:** `{ key: "sex", ... required: false }` — "Nullable: collected at
> onboarding, and an athlete may decline."

The column stays nullable. Making it required would refuse every profile
`ensureMyProfile` backfills onto an existing account — turning a missing number
into a missing athlete — and `planSchema` correctly refuses a
nullable-to-required change as a `manual-column-change` anyway.

So: **storage permits the absence, the product asks anyway, and nothing
downstream guesses.** `needsSex` is deliberately not the same predicate as
`sex === null`; the Me screen shows an unanswered sex as a question with its
reason attached, and `dotsScore` takes a non-nullable `Sex`, so a missing
answer cannot reach a coefficient set. DOTS renders a prompt back to this
screen rather than picking one of the two formulas — see `docs/dots.md`.

**Decided, 11 Dec 2026 (Joey): sex moves into onboarding.** The blueprint
wanted it asked during onboarding, and the first-run screen had left it on Me,
so an athlete who never opened Profile & Settings had no DOTS and was never told
why. An athlete is now asked at `/welcome`, in the best-lifts step
(docs/onboarding.md), with the one-line reason "Used for your DOTS score only."
Still optional: skipping leaves the column null, `needsSex` still drives the
prompt on Me, and an existing athlete gets one dismissible card on Today. The
Me row is unchanged, and the step does not ask again for a sex already stored.

The enum is untouched: `male` or `female`, the two the DOTS coefficient sets
exist for. This is not a statement about anyone's identity, and the copy says
what it is for.

**[SME to confirm]** — whether collecting sex at onboarding changes how the
Privacy Policy should describe it. The policy page currently groups sex with
"health information", while the code treats `profiles.sex` as `NOT_GATED`
(docs/health-consent-gate.md). The wording was deliberately left alone in this
change and is on the Mr. Mackey review list.

## The rest of the screen

Only two of the three fields are ordinary. Name is what a coach sees, trimmed
and whitespace-collapsed so a rail never shows `Joey    Pang`, and capped at the
column's 64. Units are a **display preference only** — everything is stored in
kilograms, so switching never changes a logged number, and the screen says so.

Until 11 Oct 2026 nothing read that preference: an athlete who picked Pounds and
typed 225 stored 225 kg (test audit 9 Oct 2026, B3). It is now applied at the
screen boundary and nowhere else, through `UnitsProvider`
(`lib/profile/units-context.tsx`) and the helpers in `lib/units.ts`:

- **In:** the number pad and the bodyweight field take the athlete's unit, and
  `loadFromInput` turns it into kilos before anything is stored or queued.
  Pounds are stored to the gram.
- **Out:** set rows, History, Lift Detail, the target lines on Today, My
  Program and the logger, suggestion and backoff notes, bodyweight, DOTS's
  breakdown and Coach Feedback read kilos through `loadIn`.
- **No drift:** pounds are typed and shown to one decimal, and a gram is far
  inside half a tenth of a pound, so 225 lb reads back as 225 lb, always.
- **Plates:** a weight the app derives (a percentage, a suggestion, a backoff)
  is floored to 5 lb for a pound athlete rather than to 2.5 kg
  (`LOADABLE_INCREMENT_LB`). A coach's fixed kilos are shown converted, never
  re-rounded.
- **Still kilos:** every coach screen, the prescription snapshot a logged set
  keeps (the coach reads it back), and the CSV export, whose header names the
  unit and whose rows a coach's spreadsheet formulas add up.

The unit is cached on the device per account, so a reload with no signal still
reads pounds.

Writes are optimistic and roll back on failure. A settings screen that lags
feels broken; a settings screen that claims something the server does not hold
is worse, and here a wrong sex is a wrong DOTS score later.

`fallbackName` never surfaces a raw id or a full email address: account name,
then the local part of the email, then the word "Athlete". A coach's rail
showing a hex string is bad; showing somebody's contact details to a third party
is worse.

## A latent bug fixed on the way past

`forgetCircle` has been exported since Order 9 and was never called. Both memos
are per page load and keyed to nobody, so on a shared phone the next person to
sign in would inherit whatever was cached for the last. `signOut` now clears
both — `forgetProfile` would have had the same bug, and it is worse because a
profile carries a name.

## What is not here

The blueprint's Profile page lists five features. **15** (invite code) and **16**
(redeem) already shipped. **Bodyweight** is Order 36's row. **The load-suggestion
toggle** shipped at Order 28 as a per-athlete switch on the Athlete View;
Profile carries a LOAD SUGGESTIONS note for each side — see `suggestions.md`.
Its default (direct) is still `[SME to confirm]` with Ruairi. **CSV
export** shipped at Order 39 — see `csv-export.md`. The coach-side **BILLING** section waits for something to
bill.

## Still yours to do

The ticket asks for something that is not code: *"Collect the real values from
Ruairi and the first athletes before the beta."* Sex and units are per-person
and nobody can fill them in for somebody else.

## Verified against the instance

`npm run e2e:profile` — 8 checks: an athlete creating their own profile with no
server route, the backfill case with no sex, **the coach read that makes the
rail work**, a stranger seeing nothing, the athlete answering later, the coach
being unable to edit it, the cross-user forgery being refused, and an unlinked
coach losing the name with everything else.

## Files

| File | What it holds |
| --- | --- |
| `lib/profile/profile.ts` | Pure: the two option sets, name rules, `needsSex`, fallbacks |
| `lib/profile/profile-store.ts` | `ensureMyProfile`, reads, saves |
| `components/profile/training-settings.tsx` | The TRAINING section |
| `components/profile/photo-settings.tsx` | The Photo row (docs/avatars.md) |
| `scripts/e2e-profile.mts` | The permission claims, live |
