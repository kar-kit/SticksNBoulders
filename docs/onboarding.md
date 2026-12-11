# Onboarding: coach or athlete, and last-used landing

Joey, 7 Oct 2026: *"A first-time setup that asks whether you are a coach or an
athlete, and remembers where to send you every time you sign up or sign in."*

## The bug this closes

The root (`app/landing.tsx`) decided coach versus athlete from
`coach_athlete_links` alone. A brand-new coach has no links, so Ruairi's first
sign-in would have opened on an athlete's Today. The roster and the invite code
were reachable only by a "Coach mode" button on Me, and that button also needed
a link to appear. A coach with no athletes had no route to the one screen that
gets them athletes.

Separately, an athlete who linked to a coach but never logged anything or
opened Me had no `profiles` row, so the coach saw "Unnamed athlete". The welcome
screen writes the profile at minute one, which fixes that at the source.

## What is stored, and what it is not

Two keys in **Appwrite account prefs**, read and written in `lib/auth/mode.ts`:

| Key | Meaning |
| --- | --- |
| `snb_mode` | `"coach"` or `"athlete"`: the side they last used |
| `snb_chose_coach` | `true` once they have chosen or used coach mode |
| `snb_stats_prompt` | `"done"` once the best-lifts step has been finished, skipped or dismissed (see below) |

**It is a landing preference and grants nothing.** Access still comes from
`coach_athlete_links` and the circle teams, unchanged. Nothing in
`appwrite/documents`, no query and no permission reads either key. Anyone may
set their own mode to `"coach"`; what they get is an empty roster and an invite
code.

Prefs rather than a column on `profiles`, for two reasons. Prefs belong to the
account and only its own session writes them, so there is no provenance
question (a profile column would need the squat and forgery reasoning in
`docs/profile.md`). And a profile is readable by the athlete's circle, so a
column there would show a coach somebody's landing preference for no reason.

`account.updatePrefs` **replaces** the stored object (SDK 26.2: *"stored as is,
and replaces any previous value"*). `saveMode` therefore reads prefs fresh and
merges before writing. Two writes racing can still lose one; the next shell
mount rewrites it, so the loss lasts one navigation.

Prefs arrive on the `account.get()` the session already makes, so landing costs
no extra request.

## The landing table

`landingFor` in `lib/auth/mode.ts`, tested row by row:

| Mode | Links | Offline | Goes to |
| --- | --- | --- | --- |
| coach | any | any | `/coach/roster` |
| athlete | any | any | `/today` |
| none | yes | no | `/coach/roster`, and `coach` is saved silently |
| none | yes | yes | `/coach/roster`, nothing saved |
| none | no | no | `/welcome` |
| none | no | yes | `/today` |

The no-mode rows are the migration. An account from before this change that
already has athletes is a coach by every measure the app had, so it is not
asked. An offline account with no answer goes to Today: the form needs the
server, and Today works without it.

Every sign-in route goes through the root. Google and Apple used to return to
`/today`, which skipped this decision. They now return to `/sign-in/callback`,
which swaps Appwrite's OAuth token for a session and then goes to `/` (see
`lib/auth/oauth.ts` for why it is a token and not a cookie).

## Last-used wins

Joey's call: **the destination is wherever they last were.** A coach who taps
Athlete mode opens on Today next time.

The athlete layout (`AthleteProviders`) and the coach layout
(`CoachLayoutShell`) each record their side on mount, so a deep link counts the
same as the toggle. They write only on a change, and never from a session
recalled offline. A failed write is swallowed: nothing about navigating waits on
it.

That rule creates one trap, and `snb_chose_coach` exists to close it. A coach
with no athletes who looks at Athlete mode now has mode `"athlete"` and no
links, so a button gated on either would vanish. The way back is shown for
anyone with links **or** `snb_chose_coach`: a "Coach mode" chip at the top of
the athlete home screen (`/today` exactly, not Log or the other athlete screens),
and the button on Me.

## The welcome screen

`/welcome`, once. *"How will you use Sticks N Boulders?"* Coach or Athlete, and
a name pre-filled from the profile if one exists, else from the account
(`fallbackName`). Submitting writes the profile first and the mode second
(`completeWelcome`), so a failed profile write leaves no mode behind and the
question is asked again. An existing profile is renamed only if the field was
edited.

An athlete (never a coach) is then asked for their numbers, the step below.

Once both are saved, the screen offers a photo (docs/avatars.md), with "Skip
for now" beside it. It comes after the save on purpose: a declined camera or a
failed upload can never stand between someone and the app. The session learns
the saved mode only when they leave the step, so the "already answered"
redirect cannot fire halfway through it.

## Best lifts, sex and bodyweight (11 Dec 2026)

Joey, 11 Dec 2026: ask a new athlete for their highest-ever 1RM on squat, bench
and deadlift, their sex and their bodyweight, so a starting picture exists.
Everything optional and skippable; the maxes are the athlete's word and are
**never treated as proven**. That also means **no DOTS at onboarding**: a
self-reported max is excluded from DOTS (`docs/dots.md`), so a DOTS score
appears only once the lifts are proven or estimated from logged work. Sex is
asked early so it is there when that happens.

**Where.** A step in `/welcome` after the coach-or-athlete save and before the
photo step, athlete side only (`components/onboarding/stats-form.tsx`, variant
`welcome`). A coach goes straight to the photo. "Save and continue" with every
field blank is the same as "Skip this step"; neither writes a row. Both set
`snb_stats_prompt` so the card below never shows to someone who has just seen
the step. A failed read of what is already stored shows "Couldn’t load this just
now" and moves on; it never blocks.

**Each field.**

| Field | Asked when | Writes |
| --- | --- | --- |
| Squat, bench, deadlift max | the lift has **no `reference_maxes` row at all** (any kind, any date, anyone). A lift with a row is shown read-only, beside its marker if it is the athlete's own word | one `tested` row per lift with `source: "self_reported"`, through `POST /api/reference-max` |
| Sex (male, female) | the profile has none. One line: "Used to work out your DOTS score. Your coach can see it." | `profiles.sex`, through `saveProfile` |
| Bodyweight | the consent flow is **on** and health consent is **granted** | one weigh-in through the existing `logBodyweight`, kg, 20 to 400 |

Maxes and sex are not health-gated (`docs/health-consent-gate.md`). With the
consent flow on and health consent not granted, the bodyweight field is replaced
by "Bodyweight stays off because you have not agreed to share health data. You
can change this in Me." and sex and maxes are still asked. With the consent flow
**off** (`NEXT_PUBLIC_CONSENT_FLOW` not "on") there is no consent step, so
nothing asks bodyweight and the line is "Bodyweight is off for now. You can add
it in Me." ("you have not agreed" would be false there); the same rule applies
to the card on Today and to Me, Best lifts (`healthState` in
`lib/onboarding/stats-store.ts`). A consent that cannot be read shows the same
"off for now" line, never a field the gate would refuse. Nothing here writes a
weigh-in without consent: the write path refuses it independently.

**Units and cap.** The kg/lb toggle and parsing are `lib/units.ts`
(`loadFromInput`, `checkWeight`); a typed value is converted to kg before it is
stored. A max over 600 kg is rejected in the form and again by the server
(`MAX_PLAUSIBLE_MAX_KG`, the same rule as the coach's max editor). The unit
toggle here does not change the profile's saved unit.

**Self-reported maxes are not proven.** Stored with `source: "self_reported"`
(schema v33), worded "Reported by you, not yet proven in the app", shown with a
"self-reported" badge to the athlete and to the coach. They never set a
percentage, never count as a PR or record, and never enter DOTS. The mechanics
are in `docs/reference-maxes.md`.

**Existing athletes: one card, shown once.** Today shows a single card, "Add your
best lifts, sex and bodyweight", above the Start button (`StatsCard`). "Add them"
opens Me, Best lifts (`/me/stats`, the same form, variant `me`). Joey, 11 Dec
2026 (after Mr. Mackey's note that a repeating prompt for optional data is
excessive): **the first render is the showing.** The moment the card is shown it
records the `snb_stats_prompt` account pref (the same mechanism as `snb_mode`),
stays on screen for that visit, and never shows again; "Not now" only hides it
sooner. The Me row, Best lifts, which is always there, is the only way back. The
card:

- never shows to a coach (links, or `snb_chose_coach`), offline, or after
  `snb_stats_prompt` is set;
- records nothing when it is not shown (a coach, a failed read, nothing to add
  beyond what it already records as complete);
- renders nothing until its reads land, and nothing if a read fails (a card that
  guesses is worse than none);
- hides, and records `snb_stats_prompt`, once all three maxes, a sex and (only if
  bodyweight is askable) a bodyweight exist, so a later consent grant cannot
  bring it back;
- is not a dialog, takes no focus and never blocks navigation.

`snb_stats_prompt` is a landing-style preference and grants nothing, like
`snb_mode`. It is merged into the prefs object, never written over it, and
`recordMode` now carries it through (it used to rebuild prefs without it).

## Consent first, behind a flag (28 Nov 2026)

With `NEXT_PUBLIC_CONSENT_FLOW=on`, `/welcome` asks three things before the
coach-or-athlete question: 18+ and the Terms with the Privacy Policy
(required), health information (required to create an account: its own unticked tick, no skip; withdrawable on Me, and the rest of the app keeps working), and the
private-alpha notice. Every sign-in route already passes through the root and
so through `/welcome` for a new account, which is why the steps live there and
nowhere else. Accounts that predate the flag never see `/welcome` again; they
get the re-consent screen in the athlete and coach layouts instead, which
never shows offline, and which offers the health step (still optional and skippable for them) after the
required one the first time (docs/consent.md). With the flag unset this screen is exactly as described
above. See docs/consent.md.

## Fixed on the way past

`ensureMyProfile` could not create a profile for an account with no circle
team. The row carries a read for the circle, and Appwrite refuses a `team:` role
from a session that is not in the team. The offline runner happened to ensure
the circle first; the Me screen did not, so a brand-new account opening Me got
"Couldn't load your profile". Both profile writers now ensure the circle
themselves.

## Signing out

`forgetUser` clears the device's cached copy and nothing else. The mode lives on
the account, so signing back in, on any device, restores it.

## Files

| File | What it holds |
| --- | --- |
| `lib/auth/mode.ts` | Pure: the prefs keys, parsing, merge, the landing table, last-used |
| `lib/auth/mode-store.ts` | `saveMode`: read, merge, write |
| `lib/auth/welcome.ts`, `welcome-store.ts` | Reading the form; what submitting writes |
| `lib/auth/session-context.tsx` | Mode on the session, `recordMode`, `useRecordMode` |
| `app/welcome/` | The screen, and the flow tests that cross it (`first-run`, `onboarding-stats`) |
| `lib/onboarding/stats.ts`, `stats-store.ts` | The best-lifts step: pure reader and validators; what loading and saving touch |
| `components/onboarding/` | `StatsForm`, `StatsCard`, `SelfReportedBadge`, and `test-kit.ts` (the Appwrite fake the flow tests share) |
| `app/(athlete)/me/stats/` | Me, Best lifts: the same form after the fact |
| `components/consent/welcome-consent.tsx` | The consent steps in front of it, flag on only (docs/consent.md) |
