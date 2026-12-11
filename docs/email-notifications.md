# Email notifications

Status: **built end to end, and off by default.** Schema v34 is applied to the live
Appwrite project [Fact: SNB Manager 4, 2026-12-11, after PR #170 merged]. Every part is
merged to `dev`: preferences, unsubscribe, the flusher, the producers (the notify Function's
and the route and weekly ones) and the real content port for all nine emails. Nothing sends
until three things are switched on separately: the producers (`EMAIL_OUTBOX_PRODUCERS`,
`EMAIL_PRODUCERS`, see "The switches"), the flusher (`EMAIL_NOTIFICATIONS_LIVE=on`, which
also needs an explicit allowlist, a daily budget and a declared consent gate, below) and
the forge units, which are written but **not installed** (Joey's step). [Unverified]: which
of those switches is set in production right now; check the Vercel and forge env before
relying on "off". The design is in
`SticksNBoulders HQ Resources/Email Notifications Design.md` (Joey's local
workspace); this file is what the repo does about it.

| PR | What it adds | State |
| :-- | :-- | :-- |
| 1 `email-prefs-v34` | Schema v34 (two server-only tables), the preferences library, `/api/email-prefs`, the Email section in Me | merged (#170) |
| 2 `email-unsubscribe` | Signed token, `/unsubscribe`, one-click headers, the live footer link, the thank-you disclosure | merged (#171) |
| 3 `email-outbox-flusher` | Flusher engine, the B2 consent policy, safety rails, dry-run script and demo, forge unit files (not installed), this runbook | merged (#173) |
| 4a notify-Function producers | Workout completed, clips ready, comments and replies (`docs/email-producers.md`) | merged (#174) |
| 4b route producers and weekly | Signup and program routes, the weekly summary generator | merged (#175) |
| 4c `email-content-port` | The real content port for every kind, and the go-live fixes from the Tweek and Mackey reviews (idempotency, authorship, alerts, B2 for coach text, live rails) | merged (#176) |
| 5 consent copy | The health agreement's wording for clip and reply emails, the privacy page, `HEALTH_CONSENT_VERSION` 2026-12-12 | merged (#177) |
| 6 `email-daily-budget` | The daily send budget, the 5-a-second pace, priority for every kind over the weekly summary, and these doc corrections | merged (#179) |

## Schema v34 (applied live)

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

Applied live on 2026-12-11. `npm run appwrite:audit` passes the `email_prefs` and
`email_outbox` checks live (863 of 868 cells; the five failures are unrelated and
known), and both tables are removed from `NOT_YET_APPLIED_TABLES`
(`scripts/optional-tables.ts`): backup, the DSAR export and erasure, the orphan
sweep and the e2e purge now treat a missing email table as an error, as for any
applied table. Every outbox row the audit plans, real or
forged, is due a year ahead, so the flusher (which claims only due rows) cannot
act on one even if a run dies before teardown.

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

Me, Notifications, "Email" (`components/profile/email-settings.tsx`, `/me/notifications#email`): a master
switch, then one switch per kind, the coach ones only for someone who coaches.
Turning the master off disables the rest without changing them. Password resets
and account messages (Appwrite SMTP) are outside this table and always send.

## Unsubscribe (PR 2)

**The footer link.** Every kit email ends with "Manage email notifications",
pointing at `/me/email` (`MANAGE_PATH`). That page redirects to the Email section
of Me. The address is the same for everyone and carries no token. The kit switch
`MANAGE_NOTIFICATIONS_LIVE` is now `true`; see `docs/email-kit.md`.

**The one-click link.** Each notification kind also carries RFC 8058 headers,
`List-Unsubscribe: <https://…/unsubscribe?t=TOKEN>` and
`List-Unsubscribe-Post: List-Unsubscribe=One-Click`, so a mail client's own
Unsubscribe button works. The token is signed, binds one user and one target
(a single kind, or `all` for the master switch) and expires after a year:

| Part | Where | Notes |
| :-- | :-- | :-- |
| Token | `lib/email/unsubscribe-token.ts` | HMAC-SHA256 over a versioned payload `{ v, u, t, k, e }`. Signature checked before the claims are believed. |
| Keys | env `EMAIL_UNSUBSCRIBE_KEYS` | `kid:secret,kid:secret`. The first signs, all verify. Each secret at least 32 characters. **Joey sets this; it is not in the repo.** |
| Rotation | add a new key first, keep the old one until its last token has expired, then drop it | A token whose key id is no longer listed is refused, which is also how a leaked secret is killed. |
| Headers | `lib/marketing/email/kit/headers.ts` | `UNSUBSCRIBE_TARGET` says which switch each template's link turns off. https only; refuses a comma or angle bracket. |
| Route | `app/api/unsubscribe/route.ts`, served at `/unsubscribe` by a re-export in `app/unsubscribe/route.ts` | One handler for GET and POST (a page cannot take a POST). It sits under `app/api` because the repo keeps the admin Appwrite client out of every other route (`guard.test.ts`). |

- `GET /unsubscribe?t=…` shows a page with a button and **never writes**. Mail
  scanners and link previews open links, and an unsubscribe on GET would switch
  people off who never clicked.
- `POST /unsubscribe?t=…` turns the token's one switch off, once. A mail
  provider's one-click POST (body `List-Unsubscribe=One-Click`) gets a bare 200;
  the page's own button gets a page. A replay finds the switch already off and
  writes nothing.
- The user and the target come from the signed token alone. Every failure to
  verify (missing, malformed, tampered, wrong key, expired) answers the same
  "This link does not work" page with 400, so the response says nothing about why.
- No signing key set, or a malformed key list: 503, nothing changed. Schema v34
  not applied: 503. Rate limited to 60 POSTs per 10 minutes per address.
- The page has no script, no remote file, no cookie, `Referrer-Policy:
  no-referrer` (the token is in the address) and a closed Content Security Policy.
- No log line carries a token, a user id or an address.

This is the **one** per-recipient link in the notification emails. The rule in
`docs/early-access.md` ("never a per-recipient link") holds for the two
early-access emails and is relaxed here for the unsubscribe address only (design
G5). The flusher's content port mints the token for each email it builds, and nothing
sends until `EMAIL_NOTIFICATIONS_LIVE` is turned on (see "Going live").

**The thank-you disclosure.** `athlete-welcome` carries one paragraph saying which
emails come (program changes and comments if linked to a coach, the Sunday
summary, clip-thread replies) and how to switch them off. It names no kind that
goes only to a coach. It has no switch of its own, but it carries the one-click
header like every other email, with target `all` (the master switch), so the
privacy page's "Every notification email carries an unsubscribe button in your mail app (one click)
and a link to manage email notifications in the app" is true of it too. (The page excludes password
resets and other account emails, which the flusher does not send.)

## The flusher (PR 3)

`lib/email/flusher.ts` is the engine: one run, `flushOnce`, is policy over
injected ports (the outbox store, preferences, consent, content, the mailer), so
it knows no Appwrite, no Resend and no template, and the dry run is the same
code as the live run minus every write. `scripts/email-flush-core.ts` is the
entry point (`npm run email:flush`), `scripts/email-flush.mts` wires the real
ports, and `appwrite/documents/email-outbox-admin.ts` is the Appwrite store
(every mutation through `updateEmailOutboxRow` and `deleteEmailOutboxRow` in
`write.ts`).

**A row's path, each check made at send time.**

1. `due_at` in the future, or the row not pending: ignored, never claimed. The
   query asks only for due rows, and the engine checks again.
2. Older than its kind's limit past `due_at` (12 hours for the weekly summary,
   24 for the rest): `skipped: late`. Turning the switch on never sends a backlog.
3. Not on the allowlist: `skipped: not-allowed` (terminal, so widening the list
   later releases nothing old).
4. The content port's facts: no link, nothing left, no address: that reason.
5. Preferences, read now: master off or the kind off is `skipped: opted-out`. The
   thank-you has no switch.
6. B2 consent (below).
7. Daily cap of 20 per recipient in 24 hours: `skipped: capped`.
8. Claim (pending to sending), build, send, record. What a failed send does
   depends on how it failed, because the idempotency key decides whether a retry
   can duplicate (see "Idempotency and retries" below).
9. A row left `sending` by a crash is read as pending after ten minutes. It keeps
   its attempt count and its cutoff, so it is rebuilt to the same bytes and sent
   under the same key.

### Idempotency and retries

The key is `<row id>-<attempts>`. Resend holds a key for 24 hours and, for a key it
has seen, answers the first result if the payload is the same and **409
`invalid_idempotent_request`** if it is not [Unverified: Resend's current
idempotency documentation, to be re-read before going live; the engine reads only
the status and the error name]. So a retry is safe exactly when the payload is
byte-identical, and the engine is built around that.

**The payload is deterministic.** The one field that used to differ between
attempts was the unsubscribe token (its expiry was `now + 365 days`). It is now
issued at the row's `$createdAt` (else its `due_at`), so a rebuild after a crash, a
timeout or a recovery carries the same `List-Unsubscribe` header. The window of a
batch email is fixed by the row's `cutoff`, which is kept across a same-key retry.

**Failures are read in three ways** (`classifySendFailure`):

| Class | What it is | What happens |
| :-- | :-- | :-- |
| ambiguous | a timeout, a network error, a thrown mailer, a 5xx, 408, 429, or a 409 that is not `invalid_idempotent_request` (for example `concurrent_idempotent_requests`) | The first send may have landed. The row goes back to `pending` five minutes on, **attempts unchanged**, cutoff kept. The same key is sent again, so a send that did land is answered with its first result. Not counted towards `failed`. |
| definitive | any other 4xx, or a failure before the wire (a bad header, a missing signing key, a bad token) | Nothing was sent and the request must change. `attempts + 1` (a new key), put off 1, then 5, then 30, then 30 minutes, to `failed` at the fifth. The cutoff is cleared so the next attempt reads a fresh window. |
| unconfirmed | 409 `invalid_idempotent_request` | The key was seen with a different payload, so the first send almost certainly landed. The row is `skipped: sent-unconfirmed`, counted as `unconfirmed` in the summary line, **never retried**, and the run exits 1 so Joey is told. |

A port that throws (a failed read, an unreachable table) is also put back five
minutes with its attempts unchanged and counted as an `error`. Two consequences:

- **Residual, ambiguous retries are bounded only by the row's age.** A send that
  keeps timing out is retried every five minutes until the row is older than its
  kind's limit (12 or 24 hours), then skipped as `late` (age runs from
  `$createdAt`, so a push-back never extends it). Provider downtime therefore
  retries for hours, then stops without a duplicate.
- **Residual, an edit between attempts changes the payload.** A comment, a name or
  a program edited between a timeout and its retry makes the rebuilt email differ,
  and Resend answers 409 `invalid_idempotent_request`: the row is marked
  `sent-unconfirmed` and an alert is raised. The cost is one email that may or may
  not have arrived, never a duplicate. A `startsToday` line is the same: it reads
  the clock, so a retry that crosses midnight differs.

**Head-of-line blocking.** The list is the oldest 50 due rows. A row that throws on
every run would otherwise be the oldest forever. It is pushed five minutes on each
time (so it leaves the next list) and ages out as `late` from its creation. The
rows behind it are sent in the same run. If more than 50 rows are due, the
heartbeat (below) sees the backlog.

**B2 consent** is `lib/email/consent-policy.ts`, one pure function pinned by a
table test (every rule against every state):

| Email | Rule | Gate off | Withheld | `held: null` | Held |
| :-- | :-- | :-- | :-- | :-- | :-- |
| 1a, 1b, 2, 4 | always | send | send | send | send |
| 3 workout completed | degrade | with clip line | no clip line | no clip line | with clip line |
| 6 coach's opening comment | degrade | with the comment text | **text-free body** | **text-free body** | with the comment text |
| 5 clips ready, 7a athlete reply, 7b coach's reply | gated | send | skip, `no-consent` | **not sent, deferred** | send |

*Mackey F2, 2026-12-11.* A coach's comment can say something health related ("how is
the knee?"), and a coach's reply can quote an athlete's reply that is withheld once
consent is withdrawn. So the coach emails no longer sit under `always`: 7b follows
7a, and 6 degrades the way 3 does. Only 1a, 1b, 2 and 4 are `always`.

The **text-free body** (6 with consent not open and the gate on) is "A new comment from
&lt;first name&gt;: open the app to read it", with the clip card, no comment text and no
count (the count derives from the comments, so the template takes a `textFree` flag
and ignores them). The subject is the fixed "&lt;name&gt; commented on your clip". A
window that holds both an opening comment and a reply is held to the stricter (gated)
rule; a reply that lands between the plan and the claim, with consent not open, is
dropped from the body by the same flag (the email then says only that a coach
commented). The producer enqueues 6 whatever the consent and 7b only when the athlete
is not withheld, exactly as 7a.

**The athlete-reply rule** (7a, and 7b by the same rule): the email is sent while the
athlete's health consent is **held, or the consent gate is off**. Withheld: not sent.
Unknown: deferred. Production runs with the gate **on** [Fact: SNB Manager 3 handoff,
Build Checkpoint V2, via design B1, as cited under "Reading the gate"], so in production
it means "consent held".

`held: null` (an outdated wording version or an unreadable consent row) is never a
send. The row is put off a minute (then 5, then 30) with `attempts + 1`, looked at
again, and after the fifth look reads as `skipped: no-consent`. The build step
takes a `Cleared` value that only `decide` can return, so a gated email cannot be
built without B2 having been asked.

**Reading the gate.** The flusher reads it the way the Functions do
(`gateOn`: `HEALTH_CONSENT_GATE=on`) and the app does
(`NEXT_PUBLIC_CONSENT_FLOW=on`); either "on" means on. Only an explicit
`HEALTH_CONSENT_GATE=off` means off. Anything else, including nothing, is
**unset**, which is read as unknown: production runs with the gate on
[Fact: SNB Manager 3 handoff, Build Checkpoint V2, via the design B1], so a flusher
whose env file forgot the line must not send the gated emails to everyone. In live
mode an unset gate makes the job refuse to start. Consent is read with
`consentHeld` and the same `restPort` the notify Function uses, with
`HEALTH_CONSENT_VERSION` from the environment so a wording bump is not read as
outdated.

**What goes on the wire.** From `Sticks N Boulders <messages@sticksnboulders.co.uk>`,
Reply-To `CONTACT_EMAIL` (never a coach's or an athlete's address), the one-click
headers on every email (the thank-you included, its target is `all`), no tracking
[Fact: Joey, relayed by Manager 4, 2026-12-11: open and click tracking is off on the Resend account]. The address is resolved at
send time by the content port, validated, never stored and never logged.

**One flusher instance (runbook).** Exactly one flusher may run at a time. The
claim (`pending` to `sending`) is a read, then an update: Appwrite has no
conditional update, so two flushers racing could both claim a row and send it
twice. The claim also checks, on that read, that the row is still `pending` **and
still due** (a producer may have moved a debounced row on since it was listed). The provider's idempotency key (`<row id>-<attempts>`) is the second
defence, never the first (and only a defence while the payload is byte-identical,
see "Idempotency and retries"). The rules:

- Run it only from `snb-email-flush.service`. The unit is `Type=oneshot` (systemd
  will not start it while it runs) and its `ExecStart` takes `flock -n` on
  `/home/websprint-server/.snb-email-flush.lock`, so a hand-run
  `systemctl start` and the timer cannot overlap. Exit 75 is "another run holds
  the lock" and is not a failure.
- The timer counts from the **end** of the last run (`OnUnitInactiveSec`) and has
  no calendar or `OnActiveSec` trigger. Do not add one.
- Never run `npm run email:flush` by hand, on forge or anywhere else, while the
  timer is enabled: a second host or checkout takes a different lock. To try it,
  use `-- --demo` (no network, no Appwrite) or stop the timer first.
- A run killed by the 5 minute `TimeoutStartSec` drops the lock with the process;
  a row it left `sending` is released after ten minutes with its attempts kept.

**Logging.** One summary line per run, counts only: no address, no subject, no
body, no row or user id.

**The retention prune** deletes a sent, skipped or failed row **90 days after its
`due_at`** (not after `sent_at`, so a few hours earlier than "90 days after it was
sent"), and only in a **live** run: a dry run never prunes. Pending and sending rows
are never pruned.

### The rails

| Rail | Setting | Behaviour |
| :-- | :-- | :-- |
| Master switch | `EMAIL_NOTIFICATIONS_LIVE` | Only the exact string `on` is on. While off the run is read-only: it evaluates and renders every due row, counts what it would do, and never claims, sends, updates, recovers or prunes. |
| Allowlist | `EMAIL_NOTIFICATIONS_ALLOWLIST` | Comma-separated user ids, or the deliberate `*` (everyone eligible). **Live refuses to start** unless it is one of those: empty, unset or a list with no valid id is not a choice (Mackey F3: a lost line must not widen to every account). A dry run is unchanged: empty reads as everyone, a list with no valid id as nobody. |
| Daily budget | `EMAIL_DAILY_BUDGET` | Whole number of emails the flusher may send per **UTC day**, to anyone. **Required when live** (refuses to start without it); optional in a dry run. See "Send budget and pace". |
| Pace | fixed, 5 a second | Not configurable. See "Send budget and pace". |
| Gate acknowledgement | `EMAIL_ACK_GATE_OFF` | Live with `HEALTH_CONSENT_GATE=off` refuses to start unless this is exactly `yes`: a gate line that disagrees with the live Functions would send clips and athlete replies to athletes who withheld consent. With the gate on it is ignored. |
| Consent | B2, above | Re-checked at send time. |
| Cap | 20 per recipient per 24 hours | `skipped: capped`. |
| Attempts | 5 definitive refusals | Then `failed`. An ambiguous failure does not count, and ages out as `late` instead. |
| Logs | counts only | No address, content or id. |

### Send budget and pace

Two limits belong to the provider and one rule to us. [Fact: resend.com/docs/api-reference/rate-limit and
resend.com/docs/knowledge-base/account-quotas-and-limits, read 2026-12-11] The default rate limit is
**10 requests a second per team**, shared by every API key. The **daily quota applies only to the Free
plan** (100 emails a day), is a **UTC calendar day** that resets at 00:00 UTC (not a rolling 24 hours),
counts **received** mail as well as sent, and counts every To, CC and BCC. Over it, the API answers
**429 `daily_quota_exceeded`** and does not queue or retry the email. Paid plans have a monthly quota
only. [Fact: Joey, relayed by Manager 4, 2026-12-11] This account is on the **Free plan**: 100 emails a day,
3,000 a month, 10 requests a second. Moving to Pro lifts the daily cap, so raise `EMAIL_DAILY_BUDGET` in the
unit's environment and restart; no code change. [Unverified] the 3,000 a month figure against Resend's
current page (the monthly cap is not tracked by the flusher; 90 a day is at most 2,790 in a 31-day month).

**`EMAIL_DAILY_BUDGET`** is the most this flusher sends in one UTC day. Set it **below** the provider's
quota: the quota is shared with every other email the team sends (password resets and the waiting-list
emails, if they go through Resend, and mail received on the domain), and the flusher cannot see those.
Live refuses to start without a whole number of 1 or more. The day's spend is counted from the outbox
(`sent` rows with `sent_at` since 00:00 UTC), so a restart does not reset it, and it resets at midnight
UTC with the provider's. A send whose recording failed, and an ambiguous failure that may have landed,
are not counted until the row is read as sent: expect the count to run a few under the truth, which is
one more reason to leave headroom.

**A row the budget has no room for** is not failed and not skipped. It is put back to the **next UTC
midnight**, attempts unchanged (so the same idempotency key), and counted as `budgetDeferred` in the
summary line (`budget=<used>/<daily> budgetDeferred=<n>`). Because it is not due until then:

- the **heartbeat** does not see it (the heartbeat measures the oldest *due* pending row), so a spent
  budget is not a false stale alarm;
- the flusher does not re-evaluate it every minute;
- it still **ages out as `late`** from its creation (12 hours for the weekly summary, 24 for the rest),
  so a Sunday summary is never sent on Tuesday.

**The once-a-day line.** A spent budget is not a failure (exit 0, no `OnFailure=`), but a budget spent
early leaves transactional email waiting for midnight, which nobody would otherwise see. So the first
time a **live** run defers a row for budget in a UTC day, the flusher sends **one** Telegram line
through the same forge notifier the alerts use (`tg-notify.sh`, run by path; its `telegram.env` is
never opened here): "SNB email: the daily budget of N is spent. M email(s) wait for 00:00 UTC; nothing
is lost. See: journalctl ...". Counts only, no address, name or id. It is throttled by an empty marker
file per UTC date, `budget-notice-YYYY-MM-DD`, in the unit's state directory
(`StateDirectory=snb-email`, so `/var/lib/snb-email`, which systemd exports as `STATE_DIRECTORY`).
The marker is written **before** the message so two runs cannot both send; if the message fails the
marker is removed and the next run (a minute on) tries again. With no state directory (a hand run
outside the unit) or an unusable one, no line is sent and the journal says why, because it could not
be throttled. A dry run sends nothing. Delete today's marker to have it say it again.

Only a row that would actually send consumes or is deferred by the budget. A row that skips (opted out,
not allowed, late, no consent) or defers for consent costs nothing.

**Priority.** The weekly summary is a bulk send (every athlete at once on Sunday evening) and must not
starve a welcome email, a coach's "workout completed" or a comment. So (1) each run lists and sends
**every kind but the weekly summary first**, then the weekly summary, whatever their ages, and (2) the
weekly summary may spend only the budget **less a reserve of 20% (at least one send)**: with a budget of
10 it stops at 8, and the last two are held for the other kinds. A budget of 1 therefore sends no weekly
summary.

**Pace.** Sends are spaced to at most **5 a second** (200 ms apart, counting the time a send took),
half of the provider's limit, so account emails sent at the same moment still fit. A run of 50 takes
about ten seconds; the unit's 5-minute timeout is far above that. A 429 that is not the daily quota is
still read as ambiguous: the same key is sent again five minutes later.

**If the provider's quota runs out before the budget does** (`429 daily_quota_exceeded`), the row goes
back to the next UTC midnight with the same key, the rest of the run is deferred as if the budget were
spent, and the run **exits 1** (the alert fires): it means `EMAIL_DAILY_BUDGET` is set above what is
really left. Lower it. A **monthly** quota error is not special-cased: it reads as ambiguous and is
retried every five minutes until the row ages out; on a paid plan watch the monthly figure on Resend's
Usage page.

**Residuals** [Inference]: a run that straddles midnight counts its sends against the day it started;
a budget that is spent early in the day leaves transactional emails waiting until midnight (set it
with that in mind, not at the quota's exact edge); and the count is one read per run, so it is exact
only while exactly one flusher runs (the single-instance rule above).

### Trying it without sending anything

`npm run email:flush -- --demo` runs the real engine and the real templates over an
in-memory outbox and a fake mailer. It reads no environment and touches no
network. It shows every outcome: sent, opted out, withheld, `held: null`
deferred, not allowed, late, and a row planned for next year left alone.

`npm run email:flush` with no switch set is the real read-only dry run against
Appwrite (through the admin wrapper, on forge). It builds due emails from the
live rows to prove they render, then stops short of sending. It builds at most
five per run (`DRY_RUN_BUILD_CAP`): the same fifty rows would otherwise be rebuilt,
every address and thread read again, every minute. The rest are counted as
`wouldSend` and `unbuilt=N` in the summary line. Five is enough to find a template
that throws; a go-live check should look at the first dry run with a handful of
rows, not a backlog.

### Alerts

Everything below is a unit file and a runbook line, **not installed**. Joey installs
them with the flusher units, and only on his go.

**Exit code of `npm run email:flush`.** 0 for a run that went as planned. 1 when
something needs a person: a port threw (`errors`), a row failed for good (`failed`,
the fifth definitive refusal), a send is unconfirmed (`unconfirmed`), or the provider's own
daily quota ran out before our budget did (`quota`). Rows the budget deferred
(`budgetDeferred`) are **not** a failure: they wait for midnight UTC. 2 when it
refused to start (a missing variable in live mode). 75 (another run holds the lock)
is success, by `SuccessExitStatus=75`. A retry that heals itself (an ambiguous
failure) is not an alert on its own. A silent failure used to exit 0.

**On a non-zero exit** `snb-email-flush.service` and `snb-email-weekly.service`
(and the heartbeat unit) trigger `OnFailure=snb-email-alert@%n.service`.
`snb-email-alert@.service` posts one line to Telegram with the forge bot the backup
alert already uses (`/home/websprint-server/personal/snb-ops/tg-notify.sh`, which
sources `telegram.env` beside itself; this repo names that file by path and never
reads it). The message is the unit name and a `journalctl` hint, never a name, an
address or a row. It posts at most once per 30 minutes per unit (a stamp file), so a
flusher failing every minute is one message, not sixty.

**Heartbeat.** `snb-email-heartbeat.timer` runs `snb-email-heartbeat.service` every
five minutes (`npm run email:flush -- --heartbeat`). It is read-only: no mailer, no
keys, nothing claimed or written. While `EMAIL_NOTIFICATIONS_LIVE=on`, if the oldest
**due** pending row has waited more than 15 minutes, it exits 1 and the alert fires:
the flusher is down, stuck or failing every run, which the flusher itself cannot
report. With the switch off it logs that and exits 0; it is harmless to enable first.
It sees a backlog of more than a batch (50) as well, because the oldest row is the
one it measures. A row the daily budget deferred is put back to the next midnight UTC, so it
is not *due* and the heartbeat does not count it ("Send budget and pace"); it counts again
from midnight, and the flusher sends it within a run or two, well inside 15 minutes.

| Unit | Role |
| :-- | :-- |
| `snb-email-flush.service` / `.timer` | the flusher, every minute from the end of the last run |
| `snb-email-weekly.service` / `.timer` | the weekly producer |
| `snb-email-alert@.service` | the one-line Telegram alert, instance = the failing unit |
| `snb-email-heartbeat.service` / `.timer` | the staleness check, every five minutes |

The flush unit also needs its `StateDirectory=snb-email` (systemd creates `/var/lib/snb-email` owned by
the service user on start; nothing to make by hand). Install order on forge: copy all of them to `/etc/systemd/system/`,
`systemctl daemon-reload`, `systemctl start snb-email-alert@test.service` once to see
the Telegram line arrive (it stamps `snb-email-alert-test.stamp`; delete the stamp to
test again), then enable the timers. [Unverified]: that `tg-notify.sh` still works
from a systemd unit under `User=websprint-server`; the backup alert uses it the same
way, and this is checked by that one test start.

## The content port (PR 4)

`lib/email/content/port.ts` is the real `ContentPort`. For one outbox row it
reads the live rows through `ContentReader` (`lib/email/content/reader.ts`, reads
only; the admin adapter is `appwrite/documents/email-content-admin.ts`, which
wraps `listRows`, `getRow` and `Users.get`), then calls the kit template through
`findTemplate` with `{assetDir: https://www.sticksnboulders.co.uk/email, appUrl:
https://www.sticksnboulders.co.uk}`. Nothing about the email is stored: a row
carries ids and instants, so a name changed or a comment deleted after the
enqueue is what the email says, or the email is not sent.

Two calls per row. `facts(row)` gives the engine its decision inputs (which
switch, which B2 rule, whose consent) without resolving an address and without
reading comment text. `build(row, cleared)` runs only after B2 cleared it, and
resolves the address last (`Users.get`, never stored, never logged).

**Row conventions.** The port conforms to what the producers actually write
(`docs/email-producers.md` for 3, 5, 6, 7; "What the content port consumes" below
for 1, 2, 4). [Fact: read from the producer code on dev and PR #175, not assumed.]

| Kind | `recipient_id` | `subject_id` | `ref_id` | Window |
| :-- | :-- | :-- | :-- | :-- |
| `access_redeemed` (1a) | the coach | hash of the code | the athlete who joined | |
| `welcome` (1b) | the athlete | hash of the code | the coach the email may name, or null | |
| `program_updated` (2) | the athlete | the program | the wording (`programChangeOf`): null an edit of a published week, the program id a published program, a week id that week published | none: one row per program, `due_at` moves with each write |
| `workout_completed` (3) | the coach | the session | | none: once per session per coach |
| `clips_ready` (5) | the coach | the session | | `(since, cutoff]` over clip upload times |
| `weekly_summary` (4) | the athlete | the London Monday, `YYYY-MM-DD` | | |
| `thread` (6, 7a, 7b) | the other party | the set | | `(since, cutoff]` over comment times |

A batch window is read as `(since, cutoff]`, exclusive below: the producer sets
`since` to the previous window's `cutoff`, or one millisecond before the opener,
so the opener is inside. The cutoff is **fixed at the claim**: the flusher claims
the row first, taking the instant as the cutoff, writes it on the row in the same
update as the claim, and only then asks the port to build, reading up to it. A
producer opening the next window the moment the row stops being pending reads the
same instant, so an item is in this email or the next, never neither. (Before this
the port read first and the claim came after, and a comment landing between the two
was lost.) A clip is placed by its file's creation time (the upload finishing), the
way the producer places it, else the set's last change.

A counted (definitive) send failure clears the cutoff when the row goes back to
`pending` (otherwise a new item would find an "open" window that excludes it). An
ambiguous failure and a crash recovery keep it, so the same window is rebuilt
byte-for-byte under the same idempotency key. Residuals [Inference]: while a failing
row is back to `pending` with its cutoff kept, a producer that looks for an open
window sees one and files a newer item into it, after the cutoff, so that item is
in no email until a later window; and an item arriving while a row is `sending` can
fall in no email or two. Both are small (minutes at most, one item).

**What each kind reads and says.**

| Kind | Reads | Skips |
| :-- | :-- | :-- |
| 1a | profile names, the active link (its `linked_at`) | `unlinked` (link revoked), `empty` (no athlete on the row) |
| 1b | profile names, the link | none: the thank-you still goes when the link is gone, and then names no coach |
| 2 | the program; for a published week or program also the week, its days (count, dates, weekday names). An edit names no week: the row records none | `empty` (program or week not published, wrong athlete, a week of another program), `unlinked` |
| 3 | the session, the athlete's sets (up to 5000), exercise names, earlier sessions (first-session test), clips only when B2 cleared them | `empty` (unfinished, no sets), `unlinked` |
| 4 | nothing itself: W27's `buildWeeklySummary` over `appwriteWeeklySource` rebuilds the data (figures, records, "of N planned" from published program days; no next-up line) | `empty` (no finished session that week, subject not a Monday), `late` (`weeklyRowIsLate`) |
| 5 | the session's clips that uploaded inside the window, up to five listed | `empty` (none in the window), `unlinked` |
| 6, 7a, 7b | the set's comments inside the window, the other party's only; text trimmed to one line and 280 characters | `no-content` (deleted, or only blank), `empty` (every comment in the window is the recipient's own), `unlinked` |

Any email without an address is `no-address` (the engine also re-validates). A
transient read failure throws, so the engine puts the row back five minutes
with its attempts unchanged; it does not burn an attempt.

A thread email's variant decides its switch and its B2 rule: a coach's opening
comment is `comment`/degrade, a coach's reply `thread_reply`/gated, an athlete's
reply `thread_reply`/gated. The comment text is read in `build`, after B2. When a
window holds comments by two linked coaches, the email credits neither by name
("your coach"), so no coach's name sits over the other's words.

The upper bound of a thread window is the row's `cutoff`, which the claim fixed
(above). **Whose text goes in:** only a comment its author's account actually wrote
(`authenticRows`, the same provenance check the rest of the app uses), and only from
the specific linked speaker: for 6 and 7b the athlete's currently linked coach, for
7a the athlete. A comment from any other account, a revoked coach included, is
dropped, so a stranger who can write a row cannot put text in an email under
Sticks N Boulders' name. Sets, sessions and the comments themselves go through the
same check.

Safety of text: names, program names and exercise names are flattened to one line
and capped at 60 to 80 characters; comment text at 280. The kit escapes every
field when it renders (tested with hostile names and comments).

**Clip batching.** The producer opens a clip window at the first clip and makes it
due ten minutes later; a later clip joins the open window and does **not** push
`due_at` on (a fixed ten-minute window, not a rolling quiet period). The port
needs no "try later" result for that: a clip that lands after the cutoff opens the
next window. Design D2's rolling quiet period would be a producer change.

**Known gaps (not built):**

- A program edit says "a week" without naming it, because the row records no week.
- A program with several blocks numbers a week by its `position` inside its block.

## Erasure and Resend

What an erasure (or an access request) reaches, and what it cannot. `docs/dsar-runbook.md`
points here.

**What we delete** (`scripts/dsar/scope.ts`, run by `npm run dsar:delete`):

| Table | Matched on | Effect |
| :-- | :-- | :-- |
| `email_prefs` | `user_id` | deleted |
| `email_outbox` | `recipient_id` | deleted: every email planned or sent TO the person |

The outbox has no `user_id` column; the person is `recipient_id`, and other people's rows
name them only in `subject_id` or `ref_id`. Those are **not** reached by the erasure and
**age out with the 90-day prune** (live runs only; the prune keys on `due_at`, so a few hours
earlier than "90 days after it was sent"). Two cases, both a bare account id with no name,
address or text [Fact: the row conventions table in "The content port", and `signupEmailRows`, below]: an `access_redeemed`
row (1a, the coach's) holds the athlete's id as `ref_id`, and a `welcome` row (1b, the
athlete's) holds the coach's id. A `workout_completed` row (the coach's) names the session,
and once the athlete's sessions are erased the flusher finds it gone and skips it as `empty`.

**What we cannot reach.**

- **Resend's own log.** Each sent email, with its full text, subject and recipient, is kept
  by Resend for its retention period. [Fact: resend.com/security/gdpr, read 2026-12-11] Email
  and log data is retained 30 days on Free, Pro and Scale plans (Enterprise is flexible).
  [Unverified] which plan this account is on and what retention it shows in the console.
- **The recipient's mailbox.** A coach's or an athlete's mail provider holds its own copy. Only
  that person can delete it; the privacy page says so ("We cannot take an email back").
- **Backups.** The privacy page does not state a figure for Resend's backups, and this runbook has
  none. [Unverified] how long Resend keeps backups after a deletion; ask Resend support when you make
  an erasure request.

**How to ask Resend to delete a sent email early.** [Fact: resend.com/security/gdpr, read
2026-12-11] There is no API endpoint and no dashboard setting to delete an individual sent
email; sent emails go when the retention window ends. Resend deletes specific sent emails
earlier only to help answer a data subject's erasure request under Article 17, as its DPA
section 7.2 describes. To ask: contact Resend **from the email address on the Resend
account**, say it is an erasure request, and include the IDs of the emails that hold that
person's data, copied from the Resend Emails page. Test, demo or synthetic sends, emails sent
by mistake, and requests to clear an account's history are not deleted early. Received
emails cannot be removed before the window ends. [Unverified] the contact route beyond that
page (the privacy policy names `support@resend.com` for data-subject requests): confirm it
when first needed, and the current DPA text, since the page and the DPA can drift apart.
[SME to confirm] what Article 17(2) and Article 19 require of us for Resend's copy and for
recipients' mailboxes (Mackey's question 6 to the solicitor).

**The IDs to send.** Every sent outbox row holds Resend's message id in `provider_id`
(a sent row only). The ids are in the DSAR export (`tables/email_outbox.json`) **before** the
erasure deletes the rows, so the order matters:

1. Run `dsar:export` for the person and keep the export (or just the `email_outbox` rows with
   `status: "sent"`).
2. Read each `provider_id` from it. A row with none was never sent (skipped, failed, pending),
   and there is nothing at Resend for it.
3. Run `dsar:delete`.
4. If the person asked for Resend's copy to go too, send Resend the ids as above. The ids are
   only a message reference; they hold no name or address. Keep the request and Resend's reply
   with the DSAR record, not in the repo.
5. Tell the person plainly what remains: their copies in other people's mailboxes, and Resend's
   copy until it is deleted or its window ends.

Emails to the person are only half of it: a coach's "workout completed", or "clips ready",
about an athlete went to the **coach** as a row in the coach's name. It holds the athlete's
data in Resend's log (first name, figures) under an id that is the coach's row. For an
athlete's erasure, also list the sent outbox rows of kinds `workout_completed`, `clips_ready`
and `thread` (7a) whose `subject_id` is one of the athlete's sessions or sets, and send those
`provider_id`s too. Producers log user ids on a queue failure; those are in the operator log,
not Resend [Fact: Mackey F7]. The unsubscribe token (a user id in readable base64) sits in
Resend's stored `List-Unsubscribe` header, so it goes with the Resend copy.

## Going live (Joey's steps, in order)

Nothing here has been run. Each step is Joey's call.

1. **Deploy** (every PR in the table at the top is merged to `dev`), and check `/unsubscribe` answers 503
   (no signing key yet) and the Email section saves.
2. **Set the unsubscribe keys** on Vercel (the app signs nothing, but the page
   verifies) and in `/etc/snb/email.env`: `EMAIL_UNSUBSCRIBE_KEYS=1:<a random
   secret of 32 or more characters>`. Same value in both places.
3. **Resend**: verify `sticksnboulders.co.uk` as a sending domain (SPF, DKIM) and
   create a send-only key. Joey provides it; it is never in the repo, a chat or a
   unit file. [Unverified]: that `messages@sticksnboulders.co.uk` is verified.
4. **On forge**, as root, create `/etc/snb/email.env` (root, mode 0600) with:
   `RESEND_API_KEY`, `EMAIL_UNSUBSCRIBE_KEYS`, `HEALTH_CONSENT_GATE=on` (the same
   as the live Functions), `HEALTH_CONSENT_VERSION` (as the Functions have it),
   and for the first window `EMAIL_NOTIFICATIONS_ALLOWLIST=<Joey's own user id>`.
   Live refuses to start without an allowlist line, so write one on purpose (ids,
   or `*`), and without `EMAIL_DAILY_BUDGET` (a whole number per UTC day, below
   Resend's daily quota and with headroom for the other mail the team sends). Never set `EMAIL_ACK_GATE_OFF` unless the live Functions really run
   with the gate off. Leave `EMAIL_NOTIFICATIONS_LIVE` out.
5. **Install the units**: copy the units in `deploy/systemd/` (the flush, weekly,
   alert and heartbeat services and their timers; see "Alerts") to
   `/etc/systemd/system/`, `systemctl daemon-reload`, then run
   `systemctl start snb-email-flush.service` once and read
   `journalctl -u snb-email-flush.service -n 50`. It must say `dry run (nothing is
   sent or written)`.
6. **Producers and content builders** are merged (#174, #175, #176) and off by
   default. Switch the producers on (`EMAIL_OUTBOX_PRODUCERS`, `EMAIL_PRODUCERS`,
   below) only after a dry run of the flusher reads right: until a producer writes
   a row there is nothing to send and going live changes nothing.
7. **First live window**: add `EMAIL_NOTIFICATIONS_LIVE=on` to the env file with the
   allowlist still set to Joey alone, enable the timer
   (`systemctl enable --now snb-email-flush.timer`), cause one event for Joey's own
   account, and check the email, its headers (`List-Unsubscribe`,
   `List-Unsubscribe-Post`) and that the unsubscribe page works from the real message.
8. **Widen**: change the allowlist line to `*` (everyone eligible), after the privacy
   page is live. Clearing the line no longer widens anything: the job refuses to start.

**Rollback**: remove `EMAIL_NOTIFICATIONS_LIVE` from the env file (the next run, at
most a minute later, is a dry run; no restart or reload). To stop the job
altogether, `systemctl disable --now snb-email-flush.timer`.

## What is not built yet

Everything in the email build is merged. What is still open, none of it code in this
repo:

- **Installing the units** (flush, weekly, alert, heartbeat and their timers) on forge
  and the env file: Joey's steps, in "Going live" above.
- **Address verification.** A recipient's address is not verified at signup, so a mistyped
  one would receive what its account's emails carry (Mackey F4). Needs Joey's recorded
  acceptance for a named alpha cohort, or verification before open signup.
- **Resend's sending region and the coach paperwork:** the sending region chosen for
  `messages@sticksnboulders.co.uk` (still the page's one `<Gap>`), and Coach Agreement Schedule 1.
- **Installing the weekly timer.** The unit files are written and the DST edges tested
  (the last section).

## Privacy wording for Joey's go

The Privacy Policy was already updated in PR #169 (version 2026-12-12) and now
covers all four points the brief named. [Fact: `app/privacy/page.tsx`, section
"Emails we send you" and the Resend entry under "Who handles it for us"]. Nothing
in the email build edits `app/privacy/page.tsx` or `lib/legal/versions.ts`. What it says,
and what is left open:

- **Resend as a processor.** Covered: each email's address, name, subject and full
  text go to Resend. [Fact: `app/privacy/page.tsx`, the Resend entry under "Who handles
  it for us", read 2026-12-11] The page now says: Resend states it keeps content and logs
  for 30 days; it stores its account data in the United States whatever sending region is
  chosen; it states it participates in the EU-US Data Privacy Framework including the UK
  Extension, and that its DPA incorporates standard contractual clauses with the UK
  Addendum (the page says we have not checked those statements); we cannot recall a sent
  email; Resend deletes specific sent emails early only to help answer an erasure request.
  [Fact: Joey, relayed by Manager 4, 2026-12-11] Open and click tracking is off on the
  Resend account. **Open**, the page's one remaining `<Gap>`: which sending region was
  chosen for `messages@sticksnboulders.co.uk`. [SME to confirm] the transfer mechanism
  (the page says it is unchecked).
- **Comment text in emails.** Covered, with the 280-character, three-comment limit,
  the athlete-reply consent rule, "checked again at the moment of sending" and
  "we cannot take an email back". The flusher implements exactly that.
- **The unsubscribe link and settings.** Covered: "Every notification email carries an
  unsubscribe button in your mail app (one click) and a link to manage email notifications
  in the app" (password resets and other account emails always send, and are not
  notification emails), Me then Email, switches re-checked at send time. **Settled in PR 4:** the
  thank-you carries the footer's "Manage email notifications" link, the
  disclosure line and a one-click unsubscribe header whose target is `all`
  (`UNSUBSCRIBE_TARGET["athlete-welcome"]`), so the sentence is true without
  changing the page.
- **The weekly summary.** Covered: on by default, Sunday evening, none for a week
  with no finished session.
- **The 90-day outbox prune.** Covered by the page's retention line; the flusher
  ships the prune it describes (live runs only).
- **Decided by Mackey (email-wiring review F1, Blocker) and done in branch
  `consent-copy-email`:** the health agreement's own wording (`HEALTH_COPY`,
  `PRIVACY_COPY.healthHint`) now says that clip and reply notifications carry the data
  to the coach by email through the email provider, and that a sent email cannot be
  taken back. `HEALTH_CONSENT_VERSION` is 2026-12-12, which re-asks every grant. Set
  the same string in the Functions variables and in `/etc/snb/email.env` in the same
  window as the app deploy (`docs/health-consent-gate.md`, "Wording bumps").

## Producers and the weekly summary (route producers PR)

Status: **queues rows, sends nothing.** Everything here writes `email_outbox`
rows (ids and timings) and nothing else. The flusher (PR 3) is what resolves an
address and sends, and only when it is live.

### The switches

There are three, in three places, and they do different jobs. None of them can
make an email leave on its own: only `EMAIL_NOTIFICATIONS_LIVE` on the flusher does.

| Switch | Set where | Gates | Default |
| :-- | :-- | :-- | :-- |
| `EMAIL_OUTBOX_PRODUCERS=on` | the server environment of the Next app (Vercel), never `NEXT_PUBLIC_` | the **route** producers: `POST /api/signup` (1a, 1b) and `POST /api/program` (2). Read on each request. | off |
| `EMAIL_PRODUCERS=on` | the **deploying shell** of `npm run appwrite:functions` (it writes it into the notify Function's variables and adds the `sessions` subscription) | the **Function** producers: workout completed, clips ready, comments, replies (`docs/email-producers.md`). Needs a redeploy to change. | off |
| `EMAIL_NOTIFICATIONS_LIVE=on` | the flusher's env file on forge | whether the flusher really sends. Off is a read-only dry run. | off |

The weekly generator has no producer switch: it is run on purpose
(`npm run email:weekly`, a dry run unless `--yes`), and the service is a dry run
unless `SNB_EMAIL_WEEKLY_ENABLE=yes`.

With `EMAIL_OUTBOX_PRODUCERS` off the signup and program routes behave exactly as
before email existed and touch no table. Rows can be queued, and read by the
flusher's dry run, long before anything can go out. The two producer families
write the same table with the same row-id derivation (`outboxRowId`), so a row
is one row whichever path planned it.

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
  a Monday email never says "Sunday". The flusher has its own cover for a row
  queued on time and flushed late (`MAX_AGE_MS`, 12 hours past `due_at`). The
  generator's test, `weeklyRowIsLate(subjectId, now)`, measures from Sunday 18:00
  itself and is there for the content port.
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

### What the content port consumes from the producers PR (#175)

| Export | File | Use |
| :-- | :-- | :-- |
| `programChangeOf(row)` | `lib/email/producers/program-events.ts` | `{ subjectId, refId }` of a `program_updated` row to `"week-edited"` (`refId` null), `"block-published"` (`refId` equals the program id) or `"week-published"` (`refId` is the week id). These are the template's `ProgramChange` values. |
| `buildWeeklySummary(source, athlete, week)` | `lib/email/weekly/source.ts` | the `WeeklySummaryData` for a `weekly_summary` row, or null when the athlete finished nothing that week (then skip as `empty`). `athlete` is `{ userId, displayName }`; `week` is `weekRunOf(parseMonday(row.subjectId))`. |
| `appwriteWeeklySource(client, databaseId)` | `appwrite/documents/weekly-source-admin.ts` | the admin-key, read-only `WeeklySource` to pass it. Authentic rows only. |
| `weekRunOf`, `parseMonday`, `weeklyRowIsLate` | `lib/email/weekly/week.ts` | the London week of a row's `subject_id`, and the "more than 12 hours past Sunday 18:00" test. |
| `signupEmailRows` | `lib/email/producers/signup-events.ts` | the rows, and so the meaning of `ref_id`: for `welcome`, the coach the email may name (set only when the coach can see the athlete); for `access_redeemed`, the athlete who joined. |

### What the content port must still do

- Decode `program_updated` with `programChangeOf`, and `welcome` /
  `access_redeemed` from `ref_id` as the table shows.
- For `weekly_summary`: rebuild the data with `buildWeeklySummary` and skip as
  `empty` if it comes back null. Optionally refuse a row `weeklyRowIsLate` calls late.
- Supply link, preference and consent facts as for every kind; the flusher
  re-checks them at send time.
