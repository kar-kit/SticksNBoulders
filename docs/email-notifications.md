# Email notifications

Status: **foundation in progress.** Nothing here sends anything yet. Schema v34 is
in the code and **not applied** to any Appwrite instance. The design is in
`SticksNBoulders HQ Resources/Email Notifications Design.md` (Joey's local
workspace); this file is what the repo does about it, kept in step as the three
foundation PRs land.

| PR | What it adds | State |
| :-- | :-- | :-- |
| 1 `email-prefs-v34` | Schema v34 (two server-only tables), the preferences library, `/api/email-prefs`, the Email section in Me | this one |
| 2 `email-unsubscribe` | Signed token, `/unsubscribe`, one-click headers, the live footer link | stacked on PR 1 |
| 3 `email-outbox-flusher` | Outbox core and flusher engine (no producers), safety rails, forge unit files (not installed), this runbook | stacked on PR 2 |

## Schema v34 (not applied)

Two new tables, appended last, so applying it rewrites no existing row
(`appwrite/schema/plan.test.ts` pins that the plan against a v33 server is two
`create-table`s and their columns and indexes, nothing else).

- `email_prefs`: one row per user, the row id is the user id. Eight boolean
  switches (the master `email_on` and seven kinds), all optional and defaulting
  to on, so **a missing row means everything is on** and nothing is written at
  signup. Server-only: written by `/api/email-prefs` (user from the JWT) and,
  from PR 2, the unsubscribe route (user from a signed token). Stamped
  `read("user:<id>")`, so only the owner could read it from a session.
- `email_outbox`: one row per planned email to one recipient. Ids and timings
  only: no address, no name, no text. Server-only in every direction, nobody
  stamped. Written by producers and the flusher (PR 3) with the API key.

To apply, when Joey says go: `npm run appwrite:setup` (dry run first, as for
every schema version), then `npm run appwrite:audit`, then remove both tables
from `NOT_YET_APPLIED_TABLES` in `scripts/optional-tables.ts` once v34 is live
everywhere. Until then backup, the DSAR export and erasure, the orphan sweep and
the e2e purge read a missing `email_prefs` or `email_outbox` as "no rows"
instead of stopping, exactly as they do for `health_holds`.

### The upkeep a new table needs

| Where | What was added |
| :-- | :-- |
| `appwrite/documents/policy.ts` | `emailPrefsPermissions` (owner read), `emailOutboxPermissions` (none); both in `SERVER_ONLY_TABLES` |
| `appwrite/documents/provenance.ts` | stamps for both, so the audit's stored-stamp scan knows them |
| `appwrite/audit/rules.ts` and `scripts/appwrite-audit.mts` | a rule and a fixture per table; forgeries and hijack columns. **Not run**: needs v34 applied |
| `scripts/dsar/scope.ts` | erasure rules (delete, by `user_id` and `recipient_id`) and the erase order. `recipient_id` joined `PERSON_COLUMNS` so the export and the e2e prune find it |
| `scripts/optional-tables.ts` | both tables tolerated as missing until v34 is applied |
| Backup | driven by the schema; nothing to list by hand. The tolerance above covers the unapplied window |
| List guard | the new code adds no unbounded list: `readEmailPrefsRow` reads one row by id with `limit(1)` |

## Preferences

`lib/email/prefs.ts` is the pure half: the kinds, the column each lives in, the
defaults, `wants(prefs, kind)` and the merge. `wants` is the master switch AND
the kind's switch. The thank-you email (outbox kind `welcome`) has **no switch**:
it goes once, before settings exist.

| Switch (pref kind) | Who sees it in Me | Emails it covers (design A1) |
| :-- | :-- | :-- |
| `access_redeemed` | coach | 1a: an athlete joined with your code |
| `workout_completed` | coach | 3: an athlete finished a session |
| `clips_ready` | coach | 5: clips ready to review |
| `program_updated` | athlete | 2: your coach changed the program |
| `weekly_summary` | athlete | 4: Sunday summary. **On by default** (G4), skipped for a week with no finished session, no promotional line |
| `comment` | athlete | 6: your coach commented on a clip |
| `thread_reply` | both | 7a and 7b: a reply in a clip thread |

`/api/email-prefs` (JWT, rate limited): `GET` answers the caller's switches;
`PUT { on?, kinds? }` changes any subset and answers the whole state. Until v34
is applied `GET` answers the defaults with `stored: false` and `PUT` answers 503,
and Me says it could not save.

Me, "Email" (`components/profile/email-settings.tsx`, anchor `#email`): a master
switch, then one switch per kind, the coach ones only for someone who coaches.
Turning the master off disables the rest without changing them. Password resets
and account messages (Appwrite SMTP) are outside this table and always send.

## What comes next

PR 2 and PR 3 extend this file: the unsubscribe token and headers, the outbox
state machine, the safety rails (`EMAIL_NOTIFICATIONS_LIVE`,
`EMAIL_NOTIFICATIONS_ALLOWLIST`), the forge unit files and the runbook, and the
privacy wording for Joey's go.

## Producers and the weekly summary (route producers PR)

Status: **queues rows, sends nothing.** Everything here writes `email_outbox`
rows (ids and timings) and nothing else. The flusher (PR 3) is what resolves an
address and sends, and only when it is live. Schema v34 is not applied anywhere.

### The switch

`EMAIL_OUTBOX_PRODUCERS=on` (server environment only, never `NEXT_PUBLIC_`)
turns the producers below on. **Off by default.** With it off the signup and
program routes do exactly what they did before email existed: no table is
touched, so a database without v34 sees no failed write and no log line. It is a
separate switch from `EMAIL_NOTIFICATIONS_LIVE`, which gates the flusher's real
sends. Turn it on only after v34 is applied.

### Signup (emails 1a and 1b)

`app/api/signup/signup.ts` calls an optional `onCreated` hook once the account
exists and the link outcome is known. The route queues two rows, after the
response, through `after()`:

| Row | Recipient | `subject_id` | `ref_id` | When |
| :-- | :-- | :-- | :-- | :-- |
| `welcome` (1b) | the new athlete | hash of the code | the coach, when the link is `linked` or `already-linked` | every created account |
| `access_redeemed` (1a) | the coach the code was issued under | same hash | the athlete who joined | only when the link ended `linked`; never for a null coach, a failed link or `linked-not-visible` |

The code is stored only as a hash. A failure to queue is logged (ids only) and
never changes the signup result. The response body is unchanged.

### Program updated (email 2)

`app/api/program/route.ts` reads the state a write will change, runs the write,
and classifies it (`lib/email/producers/program-events.ts`):

- **publish**: `publishProgram`, `publishWeek`, `updateWeek` to published,
  `updateProgram` to published, when that really changes what is published.
- **edit**: a content write (a day, a line, an order, a removal) to a week that
  is published, in a program that is published.
- **nothing**: a draft program or week, a template, a coach programming
  themselves, unpublishing, copies and duplicates (they land as drafts), blocks,
  and the program's own name and notes.

One row per (program, athlete) at a time: `kind program_updated`, `subject_id` the
program, due 15 minutes after the latest qualifying write. A burst of edits moves
`due_at`; once the row is claimed or sent, the next write opens `seq + 1`.
**`ref_id` says which wording the flusher uses** (`programChangeOf`): null is "the
coach edited a published week", the program id is "the whole program was
published", a week id is "that week was published". A stronger change raises a
pending row's wording and a later edit never lowers it.

### Weekly summary (email 4)

`npm run email:weekly` (`scripts/email-weekly.mts`, logic in
`lib/email/weekly/`) decides who gets the Sunday summary and queues a
`weekly_summary` row for each: `recipient_id` the athlete, `subject_id` the London
Monday ("2026-12-07"), `seq` 1, due now. It does not send and does not store any
figure.

- **Who.** Every user with a profile, then only those with at least one finished
  session that week. An empty week gets no row. A week is Monday to Sunday in
  Europe/London (`weekStart`), decided by calendar date, so the two clock
  changes (2027-03-28 and 2027-10-31) cannot move a session across a week
  boundary.
- **Idempotent.** The row id is deterministic (`outboxRowId`). A rerun, a retry
  and a `Persistent` catch-up of the timer create nothing new.
- **Late.** A run more than 12 hours after Sunday 18:00 London queues nothing, so
  a Monday email never says "Sunday". `weeklyRowIsLate(subjectId, now)` is the
  same test for the flusher, for a row queued on time and flushed late.
- **Figures.** `buildWeeklySummary` (`lib/email/weekly/source.ts`) builds the
  email's data from the athlete's sessions and sets with `weeklySummaryInput`.
  The flusher should call it at send time for a `weekly_summary` row, so what is
  sent is what the data says then. It reads no notes, bodyweight, comments or
  clips.
- **"Of N planned".** The number of the athlete's published program days dated
  in that Monday to Sunday, counting only days whose week and program are both
  published and whose program is the athlete's. Omitted (null) when there are
  none, and when the athlete did more sessions than were planned, because "5 of 3
  planned" is a claim the data does not support. [Unverified] that a published
  program day is a planned session: confirm with Ruairi.
- **No next-up line.** The template has an optional "next up" session; nothing
  defines one yet, so it is not shown.
- **Records.** Read against the athlete's whole history, up to 5,000 sets. Past
  that the read is marked incomplete and no record is claimed.
- **No promotion.** The email's own tests ban promotional wording; the generator
  adds none.

```
npm run email:weekly -- --dry-run          counts only, writes nothing (also the default)
npm run email:weekly -- --yes              queue the rows (still sends nothing)
npm run email:weekly -- --fixture          dry run on the built-in invented athletes, no Appwrite
npm run email:weekly -- --week 2026-12-07  a named London Monday
npm run email:weekly -- --now 2026-12-13T18:00:00Z   what a run at that moment would do (dry run only)
```

It prints counts and the week label, never a name or an address. With no Appwrite
configuration in the environment a dry run falls back to the fixture and says so
on its first line.

### The timer (not installed)

`deploy/systemd/snb-email-weekly.service` and `.timer`. The timer is
`OnCalendar=Sun *-*-* 18:00:00 Europe/London`, `Persistent=true`, which fires at
18:00 GMT in winter and 17:00 UTC in summer from one line
(`systemd-analyze calendar` on forge, 2026-12-11: Sun 2027-03-28 17:00 UTC and
Sun 2027-10-31 18:00 UTC). The service is a dry run unless
`/etc/snb/email-weekly.env` sets `SNB_EMAIL_WEEKLY_ENABLE=yes`, and it runs under
`with-snb-env.sh` like the prune. It needs no Resend key.

Install steps, **not run, Joey's go required**: copy both files to
`/etc/systemd/system`, `systemctl daemon-reload`, run the service once by hand
(`systemctl start snb-email-weekly.service`, a dry run, then read
`journalctl -u snb-email-weekly`), create `/etc/snb/email-weekly.env` with
`SNB_EMAIL_WEEKLY_ENABLE=yes` only when schema v34 is applied and
`EMAIL_OUTBOX_PRODUCERS` is on, then `systemctl enable --now
snb-email-weekly.timer`.

### What the flusher owes these producers

- Decode `program_updated` with `programChangeOf` (above) and `welcome` /
  `access_redeemed` from `ref_id` as the tables show.
- Re-check link, preferences and consent at send time, as for every kind.
- For `weekly_summary`: refuse a late row (`weeklyRowIsLate`), rebuild the data
  with `buildWeeklySummary`, and send nothing if it comes back null.
