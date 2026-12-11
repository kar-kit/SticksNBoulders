# Email notifications

Status: **foundation in progress.** Nothing here sends anything yet. Schema v34 is
in the code and **not applied** to any Appwrite instance. The design is in
`SticksNBoulders HQ Resources/Email Notifications Design.md` (Joey's local
workspace); this file is what the repo does about it, kept in step as the three
foundation PRs land.

| PR | What it adds | State |
| :-- | :-- | :-- |
| 1 `email-prefs-v34` | Schema v34 (two server-only tables), the preferences library, `/api/email-prefs`, the Email section in Me | open |
| 2 `email-unsubscribe` | Signed token, `/unsubscribe`, one-click headers, the live footer link, the thank-you disclosure | this one (stacked on PR 1) |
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
goes only to a coach. It has no one-click header: it is sent once and has no
switch.

## What comes next

PR 3 extends this file: the outbox state machine, the safety rails
(`EMAIL_NOTIFICATIONS_LIVE`, `EMAIL_NOTIFICATIONS_ALLOWLIST`), the forge unit
files and the runbook, and the privacy wording for Joey's go.
