# Permission audit

```
npm run appwrite:audit              # the full audit, ~2 minutes
npm run appwrite:audit -- --no-scan # skip the stored-stamp scan
npm run appwrite:audit -- --verbose # print every attempt as it happens
```

Run it before each phase ships (CLAUDE.md, "A permission bug is sev-1"). It
exits non-zero on any failure. It expects the `validate-row` Function to be
deployed (`npm run appwrite:functions`) and the `library` team to exist
(`npm run appwrite:setup`); both are asserted in the Resources section.

## Why it is shaped like this

`appwrite:probe` wrote every row with the admin key and only *read* through
user sessions. It passed 19/19 while no athlete could write anything at all
(PR #8). A permission check that never writes as a user proves the half of the
model that was never broken.

So the audit has three rules of its own:

1. **Every legitimate write goes through a genuine user session**, using the
   real write helper (`appwrite/documents/write.ts`). The server-only tables
   are written through their real route handlers (`app/api/*/route.ts`),
   called in-process with a real Appwrite JWT, so the route's own
   authorisation is under test too.
2. **Every refusal is attempted the way an attacker would**: raw
   `createRow`/`updateRow`/`deleteRow` calls, no helper in the way, stamped
   with the strongest permissions the attacker is able to stamp.
3. **Resources are discovered, not listed.** Tables and buckets come from the
   schema-as-code *and* the live instance. Anything without a rule in
   `appwrite/audit/rules.ts` fails the run, as does a rule for something that
   no longer exists.

## The five roles

| Role | Who |
|---|---|
| athlete A | The athlete whose data is under test. Has a circle, a profile, logged work, a clip, maxes. |
| A's coach | Linked to A by redeeming the coach's invite code through `POST /api/link`. |
| unlinked | A real coach with their own invite code and no link to A. |
| athlete B | An unrelated athlete with their own circle and their own logged set. |
| anon | A client with no session at all. |

## What each operation means

Every cell is about **athlete A's data**, judged from the attacker's side.

- **read**: get the target row or file by id.
- **create**: can this role put a row into A's data that A and A's coach will
  then read as A's? For the owner, that is the setup write through the helper.
  For anyone else it is a forgery: a raw `createRow` carrying A's id, stamped
  `read("users")`, which any session may stamp because every session holds
  that role. For the server-only tables every role attempts it, because no
  session may write them at all. Since 6 Oct a forgery Appwrite accepts shows
  as **`landed*`** and counts as refused *only if* it fails the authorship
  check every reader applies (`appwrite/documents/provenance.ts`); a forgery
  a reader would trust is `yes FAIL`. Whether the validator then deletes it is
  a separate check, below.
- **update**: a raw data-only `updateRow`, or the helper for the owner where
  the helper has one. Each role writes a *different* value (see "Appwrite
  quirks").
- **delete**: raw `deleteRow`, or the helper for the owner. Non-owners go
  first, the coach's own deletes next, and A's own last, because the
  revocation checks need A's rows to still exist.

## Beyond the matrix

- **Routes**: circle, invite, link, rollup and reference-max each write through
  their route with a real JWT. The unlinked coach and athlete B are refused by
  `/api/reference-max` for A (403), and every route refuses a caller with no
  token (401).
- **Outsiders see nothing**: the unlinked coach, athlete B and anon list every
  table filtered by A's id and get zero rows.
- **Each side's words are their own**: the coach cannot edit or delete A's
  reply; the matrix covers A against the coach's comment.
- **Revocation**: A unlinks through `POST /api/link/revoke`. The ex-coach then
  loses read on every table and the clip, including rows logged while he was
  linked and his own review and comment. He can no longer comment, clear A's
  clip, or set A's max through the route. A keeps everything. The link row
  stays, marked revoked, and the ex-coach can still read it `[Inference]`: the
  row is the record of who could once see what (docs/coach-links.md).
- **What a forged row does**: after the forgeries, the audit reads as the
  victims would and proves each one changed nothing -- B's 400kg set stays out
  of A's rollup and the coach's queue, a forged "reviewed" mark clears nothing,
  a forged comment never reaches the thread, a forged `is_global` exercise
  reaches nobody's typeahead while the seeded library does. Two more that the
  finding had not asserted: A **relabelling** his own set with B's id (Appwrite
  allows the update; B's rollup ignores it), and B **squatting** L's profile id
  before L onboards (L's app reads it as absent, and L onboards once the
  validator has removed it).
- **The validator**: every forged row that landed must be deleted by the
  `validate-row` Function within 45 seconds, polled by id. Fails row by row,
  and fails outright when the Function is not deployed or disabled.
- **Programs and suggestions (Orders 19, 22, 28)**: A's coach writes a
  program, block, week, day and line for A through `POST /api/program`; the
  unlinked coach, athlete B and A himself are refused (403), anon 401. The
  coach sets A's `suggestions_mode` through `POST /api/link/suggestions`; A,
  the unlinked coach, B and anon are refused. After revocation the ex-coach can
  do neither, still reads the program he wrote (by policy: it is his work
  product), and A keeps reading it. `publishWeek` and `updateWeek` back to
  draft are covered the same way: the coach round-trips a week; the unlinked
  coach, B, A and anon are refused, and so is the ex-coach after revocation.
- **Stored stamps**: every row on the instance, compared with what `policy.ts`
  would stamp on it today. Read-only. This is the "rescan documents for
  missing or wrong permissions" half of the Build Plan's audit (§7). Rows are
  frozen at write time, so a policy change or a write that skipped the helper
  leaves rows no session-based test will touch. It also catches a forged row
  after the fact, because a forger cannot stamp the owner's roles. Since 6 Oct
  the scan also asserts every row passes `isAuthentic`, each rule's
  `invariant` (`suggestions_mode` ∈ {null, direct, held}), and that every
  program child row names the same coach and athlete as its program.

## Running it on a shared instance

It creates its own users (`audit-<role>-<timestamp>@example.com`, so
`e2e:prune` recognises one stranded by a crash), and on the way out deletes only
rows naming those users' ids, their files, and their circle teams. It never
lists a table and deletes what it finds. Schema changes: none.

It does create one global library exercise for a few seconds ("Audit Library
Lift <timestamp>"), because a library row can only be written by the server
and the audit needs one it is allowed to lose. Another session's typeahead
could see it briefly.

## Clip proxies (schema v22)

`set_video_proxies` mirrors `set_videos` for read, update and delete. Create
is `nobody`, A included: the bucket grants create to no one, because only the
`clips:proxies` worker's key writes there, and the audit writes A's proxy the
same way. A landed create from any session is a FAIL: it would let a session
plant a file at a clip's proxy id. [Inference] The rule adds 20 matrix cells
and 2 checks (the key writes the target; the ex-coach cannot read it after
revocation), so the next run should total 22 more than the one before it.
[Unverified] until Joey runs it (docs/video-proxy.md, runbook step 7).

## Comment reactions (schema v23, F25)

`comment_reactions` is stamped exactly as a comment (`reactionPermissions` is
`commentPermissions`). The audited target is **A's** reaction on his coach's
comment, so the rule reads: read A and his coach; create A and his coach (the
coach's reaction on A's reply is a real write too); update and delete A only.
Every legitimate write is the helper from the reactor's own session
(`reactToComment`, `changeReaction`, `removeReaction`). The forgeries claim A
reacted, on a coach comment of their own so the unique index cannot refuse
them first, stamped `read("users")`.

Beside the matrix: A cannot change or remove the coach's reaction on his
reply; a second reaction from A on one message is a 409 from the unique
index; the helper refuses A a reaction on his own reply; a reaction A writes
around the helper with an emoji outside the six is drawn by no reader and
must be deleted by `validate-row`; a forged reaction never reaches the
coach's read while A's real one does; after the coach withdraws a comment,
`validate-row` deletes A's reaction on it within the bound and leaves A's
reaction on a comment that stays; after revocation the ex-coach reads neither
A's reaction nor his own, cannot react to A's reply (refused for the circle,
not as a 409), and A keeps reading both. The stamp scan checks the six as the
rule's `invariant`. [Unverified] until Joey runs it against an instance with
v23 applied and `validate-row` redeployed.

## Thread read marks (schema v24, F26)

`thread_reads` is the coach's alone: `read`, `update` and `delete` for
`user:<coachId>`, never the circle, because a mark the athlete could read is a
read receipt (docs/replies.md). The audited target is **A's coach's** mark on
A's thread, so the rule reads: read, create, update and delete the coach only;
A is refused all four. The coach's writes are the helper from his own session
(`markThreadRead`, its update the 409 path on the derived id). The forgeries,
from everyone but the coach and A included, claim `coach_id` = the coach with
a mark dated 2030, stamped `read("users")`: the way to silence his Replies
badge. Each forger uses its own set id so the unique index on
(`coach_id`, `set_id`) cannot refuse one for the wrong reason.

Beside the matrix: a forged mark never reaches the coach's read of his own
marks while his real one does, and `validate-row` must delete it within the
bound; after revocation the ex-coach still reads his own mark (it is his, and
names only a set id he can no longer open) and A still cannot. [Unverified]
until Joey runs it against an instance with v24 applied and `validate-row`
redeployed.

## Push subscriptions (schema v25, F27)

`push_subscriptions` is server-only and owner-read: each row is stamped
`read("user:<user_id>")` and nothing else (`pushSubscriptionPermissions`).
The audited target is **A's** device, registered through `POST /api/push`
from A's session; the rule reads: read A only (not the coach: where A's
notifications go is nobody else's business); create, update and delete
nobody from a session, A included. The forgeries register a device under
A's `user_id` stamped `read("users")`; the raw update re-points A's endpoint.
The route refuses a session-less call. [Unverified] until Joey runs it
against an instance with v25 applied.

## Email switches and the email outbox (schema v34)

`email_prefs` is server-only and owner-read, like `push_subscriptions`: each
row is stamped `read("user:<user_id>")` and nothing else
(`emailPrefsPermissions`), and the row id is the user id. The audited target is
**A's** switches, written the way `POST /api/email-prefs` writes them
(`applyEmailPrefsPatch`). The rule reads: read A only, never the coach; create,
update and delete nobody from a session, A included. The forgery writes a row
in A's name that switches A's emails off, stamped `read("users")`; the raw
update rewrites `updated_at`. The stamp scan checks the row id is the user id
(the rule's `invariant`).

`email_outbox` grants nobody anything, A included (`emailOutboxPermissions`
returns `[]`). The audited target is one planned email to A, written the way a
producer writes it (`createEmailOutboxRow`, due a year ahead so nothing could
ever act on it). The rule reads: nobody reads, creates, updates or deletes from
a session. The forgery plans an email to A stamped `read("users")`; the raw
update bumps `attempts`. The stamp scan checks the status is one of the five and
`attempts` is within the cap of 5. [Unverified] until Joey runs
`npm run appwrite:audit` against an instance with v34 applied: v34 is not
applied anywhere, so neither table has been audited.

## Read API tokens and audit trail (schema v26, F29)

`api_tokens` and `api_requests` grant nobody anything, A included: no
table-level create and every row stamped `[]` (`apiTokenPermissions`,
`apiRequestPermissions`). A token row holds a sha256 a reader could test
guesses against, and decides whose data a token reads; an audit row is only
worth having if the person it describes cannot edit or erase it. So the rule
reads nobody for all four operations, the owner included. The audited targets
are **A's** token, minted through `POST /api/tokens` with A on
`API_TOKEN_USER_IDS` for that run only, and the audit row `GET /api/v1/me`
writes when called with it. The forgeries mint a token under A's `owner_id`
and write a line into A's trail, stamped `read("users")`; the raw updates
un-revoke and extend the token, and rewrite a status. Beside the matrix: B,
off the allowlist, gets 403 minting; no session gets 401. The stamp scan
expects `[]` on every row and `scope = "read"` on every token. [Unverified]
until Joey runs it against an instance with v26 applied: it also needs the
audit's API key to be allowed `Users.createJWT`, which `/api/v1` calls.

## Sick days (schema v27, F31)

`sick_days` has a weigh-in's matrix: `loggedWork`, so A and A's coach read,
A alone creates, updates and deletes (`sickDayPermissions`, a test pins it
equal to `bodyweightPermissions`). The audited target is **A's** call-in,
written through `callInSick` from A's own session; A's update is `endSick`
shortening it ("I'm better", which restamps the row). The forgeries, from
everyone but A, claim `athlete_id` = A with a one-day range stamped
`read("users")`: the way to put A "off sick" on his coach's Roster, or to hide
A's missed sessions. Each carries no `update(user:A)`, so no reader trusts it
and `validate-row` deletes it. The raw update hijacks the note, which is what
the coach reads beside A's name. The stamp scan also runs `contentProblem` on
every row: a range that is not one, or longer than 31 days, is a failure,
because it would silence A's missed-session signals. After revocation the
ex-coach cannot read A's call-in. [Unverified] until Joey runs it against an
instance with v27 applied and `validate-row` redeployed: it has not been run
against any instance.

## Consent evidence (schema v28)

`consents` is server-only and owner-read, like `push_subscriptions`: each row
is stamped `read("user:<user_id>")` and nothing else (`consentPermissions`).
The audited target is **A's** Terms acceptance, written through
`POST /api/consent` from A's JWT (with `NEXT_PUBLIC_CONSENT_FLOW` set to "on"
for that call only, as the route is 404 without it). The rule reads: read A
only, never the coach; create, update and delete nobody from a session, A
included, because the table is append-only evidence. The forgeries record a
health consent under A's `user_id` stamped `read("users")` (A's own attempt
included); the raw update rewrites the version. Beside the matrix: no session
gets 401; B posting a body that names A writes nothing of A's; the Terms
without 18+ is a 400. The stamp scan checks kind, source and `granted` as the
rule's `invariant`. `appwrite:probe` adds the same read and refusal checks
with the coach linked. [Unverified] until Joey runs both against an instance
with v28 applied: neither has been run against any instance.

## Adding a table

A new table without a rule fails both the audit and `npm test`
(`appwrite/audit/rules.test.ts`), the same way `POLICIES` refuses a table with
no policy. To add one:

1. Add a `ResourceRule` to `RULES` in `appwrite/audit/rules.ts`: who reads,
   creates, updates and deletes A's row, the column naming A, and an
   `invariant` if a column has values a stamp cannot police.
2. Add the table to `expectedStamp` and, if a session may write it, to
   `ownerProof` in `appwrite/documents/provenance.ts` (`STAMPED_TABLES` is
   derived from `POLICIES`). The Function picks it up from
   `USER_WRITABLE_TABLES` with no change of its own.
3. In `scripts/appwrite-audit.mts`, write the target as its real owner would
   (through the helper or route) and add the forgery attempt, the raw update
   value, and the owner's update and delete.

## Appwrite quirks it found

- **An update that changes nothing succeeds without an update permission**,
  as long as the caller can read the row. The first run reported the coach
  "editing" A's custom exercise because he wrote the same name A had just
  written. Nothing changed, so it is not a leak, but it would make any
  audit that reuses a value lie. Each role now writes its own value.
  `[Inference]` from that run and the next, where different values were
  refused.
- **Any session may stamp `read("users")` or `read("any")`.** Appwrite limits
  a session to roles it holds, and every session holds those two. This is the
  root of the finding below.

## Finding, 27 Sep 2026: any signed-in user can forge rows into anyone's data

`[Fact]` from the audit run: every table with `create("users")` at table level
(`exercises`, `sessions`, `sets`, `bodyweight_entries`, `set_reviews`,
`set_comments`) accepts a row from any session carrying somebody else's
`athlete_id`, `owner_id`, `coach_id` or `author_id`, stamped `read("users")`.
The victim and their coach then read it as theirs, because every read in the
app filters on those columns and Appwrite returns every row the caller may
read.

This is not a confidentiality bug. Nobody reads what they should not. It is an
**integrity** bug: somebody else's numbers appear as yours. It is the same
reasoning `policy.ts` already applies to `reference_maxes` and `invite_codes`
("Appwrite can police who reads a row but not what the row claims"), applied
to the tables that still allow a client-side create.

What the audit showed landing:

| Forged row | What it does |
|---|---|
| A set under A's id with `e1rm_kg: 400` | **Counted in A's rollup** the next time A logs that lift. `/api/rollup` rebuilds from every set with A's id, using the admin key, so A's best e1RM for the week became 400kg. The coach also reads it as A's set, and with a `video_file_id` it would sit in his review queue. |
| A session or weigh-in under A's id | Shows in A's history, bodyweight chart and DOTS, and the coach's Athlete View. A weigh-in at A's derived row id for a future date also blocks A from logging that day `[Inference]`: the create collides and the update fallback is refused. |
| A custom exercise with `owner_id: A` | Appears in A's typeahead. |
| A library exercise with `is_global: true` | Appears in **every** athlete's typeahead. |
| A comment on A's set with `author_id` = A's coach | Shows on the thread as the coach's words. |
| A review claiming A's coach cleared A's clip | Removes the clip from the coach's queue. The `reviewPermissions` comment says this is harmless because a forger "can only stamp roles they hold". That is wrong: `users` is a role everyone holds. **A himself** can also do it, stamped with his own circle, which contradicts "the athlete never writes one, and cannot". |

Fixed 6 Oct 2026; see the next section. The options as they were weighed,
kept as the record of why the fix has the shape it has. `[Inference]` on the
options, cheapest first:

1. **Readers check authorship.** A forger cannot stamp another user's role, so
   `update("user:<athlete_id>")` on a set proves A wrote it, and the same holds
   for `author_id` on comments and `coach_id` on reviews. Filter on that in
   the stores and in `rebuildRollup`. Does not cover global exercises, where
   a real row and a forged row carry the same stamp.
2. **A validating Function** on row create, using `expectedStamp` from this
   PR: delete any row whose stamp does not match its owner fields. Covers
   everything except the library, closes the gap within seconds rather than
   never, and database events work since 1.9.6 (docs/appwrite-events.md).
3. **Move creates server-side**, like `reference_maxes`. The only complete
   fix, and the most expensive: it puts a round trip behind every logged set
   and fights the offline queue.

The library needs its own answer under any option: no client-side create of
`is_global: true` rows, most simply by splitting the library into a
server-only table. `[SME to confirm]` with Joey which option, and whether the
beta blocks on it.

Who can do it: anyone with an account, and the app has self sign-up
(`lib/auth/session.ts` calls `account.create`) `[Fact]`. Unless the instance
restricts sign-ups in the console, that means anyone who can reach it
`[Unverified]`: check the project's auth settings.

Not asserted yet, same root cause: an athlete relabelling his own set with
another athlete's id via `updateRow` (it lands in their rollup the same way),
and squatting a new user's profile id before they onboard.

## Fixed, 6 Oct 2026: readers check authorship, a Function deletes the rest

Options 1 and 2 above, both, plus a server-only mark for the library. Option 3
was rejected because it puts a round trip behind every logged set and fights
the offline queue; a set still writes locally first and syncs through the
queue, and every write still goes through the one helper.

**The proof.** A session cannot stamp a role it does not hold. So on every
client-writable table the stored permissions carry something the data columns
cannot: `update("user:<athlete_id>")` on a set, session, weigh-in, profile or
custom exercise; `update("user:<author_id>")` on a comment;
`update("user:<coach_id>")` on a review. `appwrite/documents/provenance.ts`
is that check, in one place -- `ownerProof`, `isAuthentic`, `authenticRows`,
`verdictFor` -- next to `expectedStamp`, which moved there from the audit so
the readers, the audit and the Function share a single definition. A test
pins each proof to being a permission the policy actually stamps.

**Readers (option 1).** Every store that reads a client-writable table filters
through `authenticRows`: library, sessions, sets (history, lift detail, queue,
feedback, export), reviews, comments, weigh-ins, profiles and athlete names.
`rebuildRollup` -- the live route and the repair script -- skips a set its
athlete did not stamp, and `e1rm:backfill` does the same. Selects that dropped
the owner column now include it (`Query.select` keeps `$permissions` but not
the data columns). `fetchProfile` treats a squatted row as absent.

**The library.** A forged `is_global: true` row carried exactly the stamp a
seeded one did, `read("users")`, so no reader could tell them apart. Library
rows now also carry `update("team:library")`: a team `appwrite:setup` creates
with the API key and that has no members, so no session can stamp it and
nobody can create it first and own it. `exercises:seed` re-stamped the 56
existing rows on 6 Oct (`restampGlobalExercise`); the audit asserts the team
exists with zero members. Simpler than splitting the table, and the typeahead
and create-on-the-fly are unchanged.

**The Function (option 2).** `functions/validate-row`, declared in
`appwrite/functions/index.ts`, deployed by `npm run appwrite:functions`. It
fires on row create *and* update across the database (both event spellings,
docs/appwrite-events.md), and for a row in a client-writable table applies
`verdictFor`: delete when the row names an owner and lacks that owner's
proof. Deletes rather than reverts on update too, because the event carries
the row as it is and nothing about how it was. Scope is what keeps a bug from
being a mass delete: one row per event, only client-writable tables, never a
row without an owner, and never for a stale *read* stamp -- a row written
under an older policy with the correct proof is drift for the scan, not a
forgery. `VALIDATOR_DRY_RUN=true` turns it into a logger. The bundle is built
by esbuild so the Function imports provenance.ts rather than carrying a copy.

**Legacy rows.** The stored-stamp scan was run before any of this: every row
on the instance matched the policy, so nothing the Function could touch was at
risk. The one migration was the 56 library rows above, re-stamped, not deleted.

**Sign-ups.** The instance is public and `account.create` is open. The API key
cannot reach the project's auth settings (`/projects/*` is console-only) and
Appwrite 1.9 has no invite-only mode: the only sign-up control is Auth →
Security → Users limit, which would block athletes registering to redeem a
coach's code. Left as is; the fix above removes what a stranger's account
could do. `[Inference]` from the API's scope error and the console's options.

**What the audit says now.** Every forgery in the finding, plus relabelling
and squatting, is `landed*` (Appwrite accepts it, no reader trusts it) or
refused, and `validate-row` deletes each one within the 45s bound: 488/488
against the live instance on 6 Oct, exit 0.

Getting there took three fixes, recorded because each one hid the next:

1. **The builder.** forge's `openruntimes/node:v5-22` image had zero-byte
   helper scripts (corrupt local layers); every build failed in 3 seconds.
   Re-pulled on the host.
2. **The route.** The Function called `DELETE /databases/{db}/tables/...`,
   which is not a route on 1.9.6 (TablesDB is `/tablesdb/{db}/tables/...`).
   The 404 was `general_route_not_found`, and the Function read every 404 as
   "already deleted" -- so its log said `deleted` for every forgery and every
   forgery stayed. It now calls `/tablesdb/` and accepts only `row_not_found`
   / `document_not_found` as already gone; anything else is a 500 and an
   error in the log. `appwrite/functions/validate-row.test.ts` pins both.
3. **The probe.** See docs/appwrite-events.md: a disabled Function still
   receives events, and its failures abort the event for every Function after
   it. Its subscriptions were cleared on 6 Oct.

With the Function working, two audit checks met a race they had never seen:
the relabelled set and the squatted profile can be gone before the audit reads
them. Both now treat "already deleted" as the pass it is. And the late joiner's
onboarding check creates his circle first, as the app does -- the profile's
read stamp names the circle team, and Appwrite refuses a stamp for a team the
writer is not in.


## Finding, 28 Nov 2026: a coach could read an unnamed athlete's email

**The leak.** `/api/circle` named a new circle `"<account name> — circle"`,
falling back to the account **email** when the athlete had no name. The coach
joins that team on linking, and Appwrite gives every member read on the team
itself: the client SDK's `teams.get` ("All team members have read access"),
`teams.list` ("all the teams in which the current user is a member") and the
`teamName` field on every membership. The app calls `teams.get` on the circle
from the coach's own browser session (`canSeeCircle`,
`lib/coach/coach-links-store.ts`), so the name was already in the coach's
network tab, and any coach could call `teams.list()` from the console. The
consent sentence (`COACH_SEES`, `lib/coach/link.ts`) promises name, photo and
sex, never an email. The link path (`link-admin.ts`) used name-or-"Athlete"
and never the email, so only circles first created by `/api/circle` leaked.
Nothing in the app renders, returns or pushes the team name: no route, no
roster or athlete-view field, no push payload, no F29 read API response.

**The fix.** `ensureCircle` takes no display name. Every new circle is named
`circleTeamName(athleteId)`, which is the team id (`circle_<athleteId>`), so
it carries nothing the coach does not already hold. Pinned in
`circle-admin.test.ts` and `link-admin.test.ts`.

**Existing circles.** `npm run circles:rename` (dry run) and
`npm run circles:rename -- --yes` rename every `circle_` team whose name
contains an email to the opaque name. It never prints the old names, skips a
team renamed between plan and apply, and is safe to re-run. Logic and tests:
`scripts/circle-rename-plan.ts`. Circles named after the athlete's display
name are left alone: the coach is shown that name anyway.

**Backups.** `appwrite/backup` dumps team names, so backups taken before the
rename still hold those emails. They age out with backup retention.

**Still open: membership privacy.** The same member read covers
`teams.listMemberships` and `getMembership`, whose rows carry `userEmail`,
`userName` and `userPhone` for every member unless the project's
**membership privacy** policy hides them (Console, or
`project.updateMembershipPrivacyPolicy` in node-appwrite 28). So a coach can
list the circle's memberships and read the athlete's email directly, whatever
the team is called, and the athlete can read their coach's. The repo never
sets this policy (`scripts/appwrite-setup.mts` does not call it), and whether
the live instance hides `userEmail` can only be checked on the instance. Set
`userEmail: false` and `userPhone: false` there, then add it to setup so the
Cloud migration keeps it. `listCircleCoaches` and the audit only need
`userId` and `roles`.
