# Email notifications

Status: **foundation built, nothing sends.** Schema v34 is applied to the live
Appwrite project [Fact: SNB Manager 4, 2026-12-11, after PR #170 merged]. No
producer writes an outbox row yet, the real content builders are not written,
and the flusher is a dry run until `EMAIL_NOTIFICATIONS_LIVE=on`. The design is in
`SticksNBoulders HQ Resources/Email Notifications Design.md` (Joey's local
workspace); this file is what the repo does about it.

| PR | What it adds | State |
| :-- | :-- | :-- |
| 1 `email-prefs-v34` | Schema v34 (two server-only tables), the preferences library, `/api/email-prefs`, the Email section in Me | merged (#170) |
| 2 `email-unsubscribe` | Signed token, `/unsubscribe`, one-click headers, the live footer link, the thank-you disclosure | #171 |
| 3 `email-outbox-flusher` | Flusher engine (no producers), the B2 consent policy, safety rails, dry-run script and demo, forge unit files (not installed), this runbook | this one (stacked on PR 2) |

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

Applied live on 2026-12-11. Still to do, in a separate small change: run
`npm run appwrite:audit` (it plans one inert outbox row and one prefs row, and
its teardown deletes both), then remove both tables from `NOT_YET_APPLIED_TABLES`
in `scripts/optional-tables.ts` once v34 is live everywhere. Until that entry is
removed, backup, the DSAR export and erasure, the orphan sweep and the e2e purge
read a missing `email_prefs` or `email_outbox` as "no rows" instead of stopping,
exactly as they do for `health_holds`. Every outbox row the audit plans, real or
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

Me, "Email" (`components/profile/email-settings.tsx`, anchor `#email`): a master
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
G5). **Not yet sending:** nothing mints a token until PR 3's flusher builds an
email, and nothing sends until `EMAIL_NOTIFICATIONS_LIVE` is turned on.

**The thank-you disclosure.** `athlete-welcome` carries one paragraph saying which
emails come (program changes and comments if linked to a coach, the Sunday
summary, clip-thread replies) and how to switch them off. It names no kind that
goes only to a coach. It has no switch of its own, but it carries the one-click
header like every other email, with target `all` (the master switch), so the
privacy page's "Every email has an unsubscribe link" is true of it too.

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
8. Claim (pending to sending), build, send, record. A failed send goes back to
   pending 1, then 5, then 30 minutes later with `attempts + 1`, and to `failed`
   at the fifth. A row left `sending` by a crash is read as pending after ten
   minutes and keeps its attempt count, so its idempotency key (`<row id>-<attempts>`)
   is unchanged and Resend should answer with the first send. [Unverified]:
   Resend's idempotency window and behaviour, to be confirmed in its docs before
   going live. The duplicate window is a timeout, where the send may have landed.

**B2 consent** is `lib/email/consent-policy.ts`, one pure function pinned by a
table test (every rule against every state):

| Email | Rule | Gate off | Withheld | `held: null` | Held |
| :-- | :-- | :-- | :-- | :-- | :-- |
| 1a, 1b, 2, 4, 6, 7b | always | send | send | send | send |
| 3 workout completed | degrade | with clip line | no clip line | no clip line | with clip line |
| 5 clips ready, 7a athlete reply | gated | send | skip, `no-consent` | **not sent, deferred** | send |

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
headers on every email (the thank-you included, its target is `all`), no tracking. The address is resolved at
send time by the content port, validated, never stored and never logged.

**One flusher instance (runbook).** Exactly one flusher may run at a time. The
claim (`pending` to `sending`) is a read, then an update: Appwrite has no
conditional update, so two flushers racing could both claim a row and send it
twice. The provider's idempotency key (`<row id>-<attempts>`) is the second
defence, never the first. The rules:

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

**The retention prune** deletes sent, skipped and failed rows whose `due_at` is
more than 90 days old (live runs only). Pending and sending rows are never
pruned.

### The rails

| Rail | Setting | Behaviour |
| :-- | :-- | :-- |
| Master switch | `EMAIL_NOTIFICATIONS_LIVE` | Only the exact string `on` is on. While off the run is read-only: it evaluates and renders every due row, counts what it would do, and never claims, sends, updates, recovers or prunes. |
| Allowlist | `EMAIL_NOTIFICATIONS_ALLOWLIST` | Comma-separated user ids. Non-empty: only those recipients. Empty or unset: everyone eligible. Set but holding no valid id: **nobody**, never everyone. |
| Consent | B2, above | Re-checked at send time. |
| Cap | 20 per recipient per 24 hours | `skipped: capped`. |
| Attempts | 5 | Then `failed`. |
| Logs | counts only | No address, content or id. |

### Trying it without sending anything

`npm run email:flush -- --demo` runs the real engine and the real templates over an
in-memory outbox and a fake mailer. It reads no environment and touches no
network. It shows every outcome: sent, opted out, withheld, `held: null`
deferred, not allowed, late, and a row planned for next year left alone.

`npm run email:flush` with no switch set is the real read-only dry run against
Appwrite (through the admin wrapper, on forge). It builds every due email from the
live rows to prove it renders, then stops short of sending.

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

**Row conventions the producers must write** [Unverified: assumed from the design
and not yet matched against the producer PRs; the weekly generator branch
`email-route-producers-weekly` did not exist when this was written]:

| Kind | `recipient_id` | `subject_id` | `ref_id` | Window |
| :-- | :-- | :-- | :-- | :-- |
| `access_redeemed` (1a) | the coach | the code row | the athlete | |
| `welcome` (1b) | the athlete | the athlete | the coach, or null for a code that links nobody | |
| `program_updated` (2) | the athlete | the program | the week, or null for a whole block | `since` set **only** on a publish (its presence is what says "published", not "edited") |
| `workout_completed` (3) | the coach | the session | | |
| `clips_ready` (5) | the coach | the session | | |
| `weekly_summary` (4) | the athlete | the London Monday, `YYYY-MM-DD` | | |
| `thread` (6, 7a, 7b) | the other party | the set | | `since` to `cutoff`, both inclusive; the producer starts the next row at the previous `cutoff` plus 1 ms |

**What each kind reads and says.**

| Kind | Reads | Skips |
| :-- | :-- | :-- |
| 1a | profile names, the active link (its `linked_at`) | `unlinked` (link revoked), `empty` (no athlete on the row) |
| 1b | profile names, the link | none: the thank-you still goes when the link is gone, and then names no coach |
| 2 | the program, the week, its days (count, dates, weekday names) | `empty` (not published, wrong athlete), `unlinked` |
| 3 | the session, the athlete's sets (up to 5000), exercise names, earlier sessions (first-session test), clips only when B2 cleared them | `empty` (unfinished, no sets), `unlinked` |
| 4 | the athlete's sessions and sets, run through `weeklySummaryInput`; "planned" and "next" are null | `empty` (no finished session that week, bad subject) |
| 5 | the session's sets that have a clip, up to five listed | `empty` (no clip), `unlinked` |
| 6, 7a, 7b | the set's comments inside the window, the other party's only; text trimmed to one line and 280 characters | `no-content` (deleted, or only blank), `empty` (every comment in the window is the recipient's own), `unlinked` |

Any email without an address is `no-address` (the engine also re-validates). A
transient read failure throws, so the engine leaves the row pending; it does not
burn an attempt.

A thread email's variant decides its switch and its B2 rule: a coach's opening
comment is `comment`/always, a coach's reply `thread_reply`/always, an athlete's
reply `thread_reply`/gated. The comment text is read in `build`, after B2.

The upper bound of a thread window is the row's `cutoff`, else the send time.
The port hands it back and the engine writes it on the row as it is marked sent,
so the producer can start the next window just after it.

Safety of text: names, program names and exercise names are flattened to one line
and capped at 60 to 80 characters; comment text at 280. The kit escapes every
field when it renders (tested with hostile names and comments).

**Known gaps (not built):**

- The clips quiet period (design D2: push `due_at` forward while the athlete is
  still uploading) is not in the port: the `ContentPort` contract has no "try
  again later" outcome. A producer that wants it sets `due_at` itself.
- "Planned sessions" and "next session" on the weekly email have no defined source
  (the template says so), so both are null and the email shows neither line.
- A program with several blocks numbers a week by its `position` inside its block.

## Going live (Joey's steps, in order)

Nothing here has been run. Each step is Joey's call.

1. **Merge** PRs #171 and this one, deploy, and check `/unsubscribe` answers 503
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
   Leave `EMAIL_NOTIFICATIONS_LIVE` out.
5. **Install the units**: copy `deploy/systemd/snb-email-flush.service` and `.timer`
   to `/etc/systemd/system/`, `systemctl daemon-reload`, then run
   `systemctl start snb-email-flush.service` once and read
   `journalctl -u snb-email-flush.service -n 50`. It must say `dry run (nothing is
   sent or written)`.
6. **Producers and content builders** must exist first (below). Until they do there
   is nothing to send and going live changes nothing.
7. **First live window**: add `EMAIL_NOTIFICATIONS_LIVE=on` to the env file with the
   allowlist still set to Joey alone, enable the timer
   (`systemctl enable --now snb-email-flush.timer`), cause one event for Joey's own
   account, and check the email, its headers (`List-Unsubscribe`,
   `List-Unsubscribe-Post`) and that the unsubscribe page works from the real message.
8. **Widen**: clear the allowlist line (everyone eligible), after the privacy page
   is live.

**Rollback**: remove `EMAIL_NOTIFICATIONS_LIVE` from the env file (the next run, at
most a minute later, is a dry run; no restart or reload). To stop the job
altogether, `systemctl disable --now snb-email-flush.timer`.

## What is not built yet

- **Producers.** The notify Function's producers (workout completed, clips ready,
  comments and replies) are built, off by default, in `docs/email-producers.md`.
  Still to do: `POST /api/signup`, `POST /api/program` via `after()`, the weekly
  summary job (design C3, D1 to D5). One small PR each.
- **Matching the producers to the content port's row conventions** (table above).
- **The weekly timer.** `OnCalendar=Sun *-*-* 18:00:00 Europe/London`, with the
  producer (design D4). Test the DST edges, 2027-03-28 and 2027-10-31.
- **Removing the v34 tolerance** from `NOT_YET_APPLIED_TABLES`, after
  `appwrite:audit` has run against v34.

## Privacy wording for Joey's go

The Privacy Policy was already updated in PR #169 (version 2026-12-12) and now
covers all four points the brief named. [Fact: `app/privacy/page.tsx`, section
"Emails we send you" and the Resend entry under "Who handles it for us"]. Nothing
in this PR edits `app/privacy/page.tsx` or `lib/legal/versions.ts`. What it says,
and what is left open:

- **Resend as a processor.** Covered: each email's address, name, subject and full
  text go to Resend. **Open**, still a `<Gap>` on the page: where Resend processes
  the data, the route that protects it when it leaves the UK, and how long Resend
  keeps its record. [SME to confirm] Resend's DPA and transfer mechanism.
- **Comment text in emails.** Covered, with the 280-character, three-comment limit,
  the athlete-reply consent rule, "checked again at the moment of sending" and
  "we cannot take an email back". The flusher implements exactly that.
- **The unsubscribe link and settings.** Covered: "Every email has an unsubscribe
  link", Me then Email, switches re-checked at send time. **Settled in PR 4:** the
  thank-you carries the footer's "Manage email notifications" link, the
  disclosure line and a one-click unsubscribe header whose target is `all`
  (`UNSUBSCRIBE_TARGET["athlete-welcome"]`), so the sentence is true without
  changing the page.
- **The weekly summary.** Covered: on by default, Sunday evening, none for a week
  with no finished session.
- **The 90-day outbox prune.** Covered by the page's retention line; this PR ships
  the prune it describes.
- **Open for Mackey** (already noted in `docs/health-consent-gate.md`): whether
  emailing an athlete's reply to their coach needs the health agreement's own
  wording (`HEALTH_COPY`) to say so. If yes, that bumps `HEALTH_CONSENT_VERSION` and
  re-asks every grant.
