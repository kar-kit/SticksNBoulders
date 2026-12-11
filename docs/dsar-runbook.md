# Data subject requests: runbook

How to honour an access, portability or erasure request by hand during the
private alpha (about five adult athletes and one coach). Self-serve versions
come later; until then these two operator scripts and this page are the
process.

```bash
npm run dsar:export -- <userId>                                 # access + portability
npm run dsar:delete -- <userId>                                 # erasure, dry run
npm run dsar:delete -- <userId> --yes --confirm-id <userId>     # erasure, for real
```

Against the live instance, always through the ops wrapper and with the
operator log set:

```bash
SNB_DSAR_LOG=~/personal/snb-ops/dsar.log ~/personal/snb-ops/with-snb-env.sh npm run dsar:export -- <userId>
SNB_DSAR_LOG=~/personal/snb-ops/dsar.log ~/personal/snb-ops/with-snb-env.sh npm run dsar:delete -- <userId>
SNB_DSAR_LOG=~/personal/snb-ops/dsar.log ~/personal/snb-ops/with-snb-env.sh npm run dsar:delete -- <userId> --yes --confirm-id <userId>
```

[Unverified] that `with-snb-env.sh` passes `SNB_DSAR_LOG` through from the
calling shell. If it does not, export the variable inside the wrapper or
pass it on the wrapper's own command line. The scripts were run against the
live instance on 2026-11-29, for account and orphan cleanup. Edge cases
below that those runs did not hit (a coach with linked athletes, a failed
run re-run, a restore after erasure) are still known only from the unit
tests against an in-memory fake (`scripts/dsar/*.test.ts`).

---

## 1. Intake

A request can arrive any way: email, WhatsApp, in person at the gym, through
the coach. It does not need to name the law or use the word "request".
[SME to confirm] what counts as receipt for the clock; the working rule here
is the day it reached Joey by any channel.

Write it in the register (section 7) the same day: who, which right, how it
arrived, the date.

### Check it is really them

Do nothing to an account until the requester has proved they hold it. Two
ways, in order of preference:

1. **Reply from the account email.** Look up the account in the Appwrite
   console (Auth, search by email) and send a short email *to the address on
   the account*, not to wherever the request came from, asking them to reply
   to confirm. A reply from that address is the check. Note the user id from
   the console in the register.
2. **A code the coach confirms.** For someone who cannot use the account
   email (lost access, signed in with Apple's relay address). Send a random
   six-character code to the requester through the channel they used, ask
   them to show it to their coach in person, and ask the coach to send it
   back to you. The coach has met them; that is the check. The coach learns
   only that a request exists, not which right or why.

Ask for nothing more than this. A passport scan is more personal data than
the account holds.

If neither works, tell the requester what you need and that the clock
waits on it. [SME to confirm] that the one-month period runs from
verification rather than receipt when identity is genuinely in doubt; ICO
guidance says so [Unverified, check the current ICO page on the time limit].

### The one-month clock

[Fact] UK GDPR Art. 12(3): without undue delay and within one month of
receipt, extendable by two further months where requests are complex or
numerous, provided the requester is told about the extension, with reasons,
within the first month. Free of charge.

At alpha scale nothing here should take more than an evening. Due date =
same day number next month (a request on 31 Jan is due 28 Feb). Put it in
the calendar the day it arrives.

---

## 2. Access and portability: `dsar:export`

```bash
SNB_DSAR_LOG=~/personal/snb-ops/dsar.log ~/personal/snb-ops/with-snb-env.sh npm run dsar:export -- <userId>
```

Read-only. Writes `./dsar-<userId>-<UTC timestamp>/` (or `--out <dir>`,
which must not exist yet), mode 700, files 600:

| Path | What |
|---|---|
| `README.txt` | Plain-English guide for the requester |
| `account.json` | Name, email, phone, verification, providers, registered, last active. Never the password hash: the driver copies an allowlist of fields (`scripts/dsar/appwrite-store.ts` `toStoredAccount`) |
| `memberships.json` | Who is in their circle (names, roles, since when: these are the recipients of their training data) and the circles they are in |
| `tables/<table>.json` | One file per schema table, empty ones included, so the requester can see what was checked. Each row says which column matched them and who wrote it |
| `export-log.csv` | The training-log CSV, produced by the same function as the in-app Export button (`buildTrainingLogExport`) |
| `files/` | Every clip, poster, proxy and profile picture they own, plus `files/manifest.json` with size and sha256 per file |
| `manifest.json` | Counts, timestamp, schema version. Written last: present means finished |

It prints a summary of counts. Exit code 1 means a file came back short and
was left out; re-run into a new folder.

**What "about them" means.** Every row where any person column (`user_id`,
`athlete_id`, `coach_id`, `owner_id`, `author_id`, `recorded_by`, and since schema v29
`claimed_by`) is their id,
so as athlete and as coach. That includes rows other people wrote about them:
a coach's comments, reviews and read marks on their sets, the programs written
for them, the maxes the coach typed. Those rows carry `writtenBy` with the
author's display name.

**Other people.** Another person's id in any person column is replaced with
`"[other person]"`. Their emails never leave the instance. Their display name
appears only where they wrote something (`writtenBy`) and in the circle list.

**Access codes (v29).** An early-access code names up to two people: the coach
it was issued under (`coach_id`) and the person who spent it (`claimed_by`).
Joey's `label` on it is a note about who it was for, a first name or initials
by guidance. The export gives the claimant their own row with the label. It
gives a coach the codes issued under them with the label replaced by
`"[other person]"` and `claimed_by` likewise, because the label describes
somebody else. The code itself (the row id) goes out as it is: a spent code
is spent, and an unspent one is short-lived (at most 90 days) and was issued
for the coach it is being returned to.
A file is included only if its own permissions name the requester and no one
else (`fileBelongsTo`): a set pointed at somebody else's clip lists that
clip's id under `notIncluded`, without bytes.

**Withheld.** Push subscription keys and endpoint path, API token hashes:
they act as credentials and the folder travels by email. The rows are still
there, with the values marked withheld.

**Before you send it, read it.** For a coach's export especially:
programs, notes and comments are free text and can name an athlete ("Sam's
peaking block"). Redact third-party details by hand where they are not the
requester's own data [SME to confirm the Art. 15(4) balance case by case].

**Sending.** [Inference] An encrypted zip with the password sent by a second
channel, or a time-limited share link, rather than a plain attachment. Then
delete the folder and anything zipped from it, and note the date in the
register.

---

## 3. Erasure: `dsar:delete`

### Dry run first, always

```bash
SNB_DSAR_LOG=~/personal/snb-ops/dsar.log ~/personal/snb-ops/with-snb-env.sh npm run dsar:delete -- <userId>
```

Prints, and changes nothing: per table how many rows would be deleted,
anonymised or retained; per bucket how many files; memberships; whether the
circle and account exist; the athletes they coach, if any; and a note when
other people's sets use one of their custom exercises (those sets will show
no exercise name afterwards).

**Take an export first** (section 2) unless the requester has said they do
not want one. It is the last chance, and it is evidence of what was erased.

### Then for real

```bash
SNB_DSAR_LOG=~/personal/snb-ops/dsar.log ~/personal/snb-ops/with-snb-env.sh npm run dsar:delete -- <userId> --yes --confirm-id <userId>
```

Refuses unless: `--confirm-id` repeats the same id; `SNB_DSAR_LOG` is set;
and, if the account is the coach of any athlete with an **active** link,
`--coach-ok` is also given.

### A coach with linked athletes

Without `--coach-ok` the run refuses and lists the athletes. With it, the
coach leaves every athlete's circle (access ends first), the link rows are
deleted, and everything the coach wrote goes: programs and all their days and
lines, comments, reviews, read marks, invite code. The access codes issued
under the coach are kept (see the table). The athletes' own training,
clips, profiles and maxes are untouched. The script prints the athletes again
at the end. **Tell each of them** (template in section 6) the same day: their
Today screen will be empty where the program was.

### What happens to each table

The rule is in code (`scripts/dsar/scope.ts` `ERASURE`) and a test fails if a
table or person column is added without one. "Their" means the person column
named equals the user being erased.

| Table | Matched on | Erasure |
|---|---|---|
| `profiles` | `user_id` | delete |
| `exercises` | `owner_id` | delete (their custom exercises; the global library has no owner) |
| `sessions`, `sets`, `bodyweight_entries`, `stats_rollups`, `sick_days` | `athlete_id` | delete |
| `health_holds` | `athlete_id` | delete. The athlete's own held notes and clip pointers (B1, docs/health-consent-gate.md). Exported with the rest of their rows, erased with them, and erased before the sets they name. Held data is also deleted by `health:prune` 90 days after a withdrawal, whether or not anyone asks |
| `set_comments` | `athlete_id` | delete, **including the coach's comments on their sets**: `athlete_id` is required, so there is no tombstone |
| `set_comments` | `author_id` | delete their own words, including on other athletes' sets (as a coach). The athlete's replies under them stay and render as orphaned replies (docs/comments.md) |
| `comment_reactions` | `athlete_id`, `author_id` | delete |
| `set_reviews`, `thread_reads` | `athlete_id`, `coach_id` | delete |
| `reference_maxes` | `athlete_id` | delete, including maxes a coach typed for them |
| `reference_maxes` | `recorded_by` only | **anonymise**: another athlete's max that this person typed as coach. The max, its date and its stamp stay (deleting it would change that athlete's percentages); `recorded_by` is overwritten with the placeholder `_erased_user` (`ERASED_PLACEHOLDER`). A leading underscore is not allowed in an Appwrite id, so it can never be a real account. The Athlete View reads any recorder who is neither the viewer nor the athlete as someone else |
| `programs`, `program_blocks`, `program_weeks`, `program_days`, `prescriptions` | `coach_id` | delete (what they wrote as coach) |
| same five | `athlete_id` only | **anonymise**: `athlete_id` set to null (the one nullable person column), `start_on` / `scheduled_on` cleared, the coach's free-text `notes` cleared to null on every program, block, week, day and line (nullable on all five), permissions restamped to the coach-only template stamp from `programPermissions`. Names, labels and the lines themselves (exercise, sets, reps, load) stay: the coach keeps the structure as an unassigned template, as docs/coach-links.md promises on unlink. The coach's existing templates never name the athlete and are not touched |
| `invite_codes` | `coach_id` | delete |
| `access_codes` | `coach_id`, `claimed_by` | **anonymise** (schema v29). The code is Joey's record of who he let in, so it outlives the person it names. A column that names the erased person is overwritten with the placeholder `_erased_user` (`ERASED_PLACEHOLDER`); the other column is left alone, because the other person is not being erased. When the erased person is the claimant, `label` is also cleared to null: it is Joey's note about who the code was for, a first name or initials, which is the person. `uses`, `claimed_at`, `status`, the dates and the empty permissions stay, so a spent code stays spent and cannot be reopened by an erasure. An unspent code whose coach is erased stays live and links nobody: the claim treats a `coach_id` that is not a valid Appwrite id as "no coach". Unlike `invite_codes`, which is the coach's own and goes with them |
| `coach_athlete_links` | either side | delete. Normally links are revoked, never deleted (docs/coach-links.md); for erasure the row itself names the person |
| `push_subscriptions`, `api_tokens`, `api_requests` | `user_id` / `owner_id` | delete |
| `email_prefs` | `user_id` | **delete** (schema v34). Their own email switches. An access request includes them |
| `email_outbox` | `recipient_id` | **delete** (schema v34). Emails planned or sent TO the person, by id, kind and timing: the row holds no address, name or text, so the export shows only that. A row that concerns the person as the subject of somebody else's email (a coach's "workout completed") names the session, not the person, and is the coach's row: it is not in this person's export and not deleted by their erasure. After the erasure the flusher finds the session gone and skips it as empty. **Resend's own send log and the recipient's mailbox are not reached by this**: they are outside the instance. See `docs/email-notifications.md`, "Erasure and Resend" |
| `consents` | `user_id` | **kept as evidence, minimised** [SME to confirm]: `user_id` becomes `h` plus the first 35 hex characters of the operator log's subject hash (the 36 characters the column holds; matches the log line by prefix), permissions emptied so only the API key reads it. The other columns are already the minimum: kind, version, granted, `accepted_at`, and `source`, a required enum naming the screen that asked, which the schema will not let us null. One switch flips this to delete-all: `CONSENTS_ON_ERASURE` in `scripts/dsar/scope.ts` |
| `health_holds` | `athlete_id` | **delete** (schema v30). The athlete's own notes and clip pointers, moved out of a set or session while they do not hold the health consent (`docs/health-consent-gate.md`). Their data, readable by them alone, so an access request includes it (the export shows which set or session each came from) and an erasure removes it. The clip files a hold points at are found by their own stamp, which names the athlete alone, so `dsar:export` and `dsar:delete` reach them as before. Nothing else names the athlete in this table |

No placeholder is used on comments, reactions, reviews or read marks, so those
delete instead. Their author column is what `appwrite/documents/provenance.ts`
proves against the row's `update("user:<author>")` stamp: a placeholder author
would be a row every reader drops and `validate-row` deletes.

Files: every file in the four buckets whose permissions name them (or their
circle) and no one else. That finds clips attached to their sets, posters and
proxies by their derived ids, the profile picture, and clips detached from any
set. Memberships: everyone else leaves their circle, they leave everyone
else's, then their circle team and their account are deleted.

### Why this order

`scripts/dsar/erase.ts` runs five phases and stops at the first that fails:

1. **Access.** Remove other people from their circle and them from other
   circles, then re-read both. Nothing is deleted unless access is confirmed
   gone, the same rule `revokeCoachAccess` follows: never a moment where a
   coach can still read data the record says is going.
2. **Files, then rows.** Files first because the rows are how a re-run finds
   a clip; rows first and a failed file delete would leave the clip findable
   only by scanning its stamp. Rows go children first (reactions before
   comments, lines before programs) so a partial run never leaves a child
   whose parent is gone, and `profiles` last.
3. **Verify.** Re-plan from the instance. Anything still matching (a Function
   that wrote a rollup meanwhile, a call that failed) stops the run here.
4. **Circle team, then account.** Last, for two reasons. While any row or
   file still grants `user:<id>` or `team:circle_<id>`, removing the account
   or team makes every later `appwrite:backup` refuse its own dump
   (`validateBackup` blocks on permissions naming a missing user or team), as
   happened with stranded e2e fixtures on 14 Sep 2026. And the account is what
   lets a re-run find anything left behind.

Every call treats a 404 as already done and the plan is recomputed on each
run, so **after any failure, fix the cause and run the same command again**.
The tests prove a run that fails mid-way and is re-run ends in exactly the
state of a clean run (`erase.test.ts`).

### After it finishes

Run `~/personal/snb-ops/with-snb-env.sh npm run appwrite:backup` and check it
passes its own validation. A blocking problem naming the erased id means a row
or file still grants them something outside the person columns: fix it before
the nightly run hits the same refusal.

---

## 4. Backups: what erasure does not reach at once

Erasure removes data from the live instance. Copies already taken persist
until their retention runs out:

- **Nightly API dumps.** A backup runs nightly on the host,
  `appwrite:backup -- --keep 14`, keeping the newest 14 dumps (Joey, 29 Nov
  2026; docs/backups.md section 2). A dump taken before the erasure is pruned
  about 14 days later, and a clip leaves the shared `files/` store once no
  kept dump names it, so also about 14 days. If a dump fails validation, the
  script prunes nothing (docs/backups.md), so a run of failed dumps stretches
  the window.
- **The second copy (`SNB_BACKUP_OFFSITE`, which is only the variable's name).**
  A second copy on another virtual disk of the same physical server (atlas), kept
  30 days (Joey, 29 Nov 2026). The prune is scheduled: [Fact: read-only check of
  atlas, 7 Dec 2026] `/etc/cron.d/snb-offsite-prune` runs
  `/usr/local/sbin/snb-prune-offsite.py /srv/snb-backups/dumps --yes` daily at 04:45
  (atlas's clock, Europe/London, so 04:45 UTC in winter), and removes dumps taken
  more than 30 days ago and the clips only they named (the same rules as
  `npm run backup:prune-offsite`, docs/backups.md, section 3). So erased data
  leaves the second copy within 30 days of the erasure. If the prune ever stops
  running, run it by hand 30 days after each erasure and note it in the register.
  Do not call this copy offsite when talking to a requester.
- **Other copies of the server** (docs/backups.md, section 3a): a weekly whole-server
  backup (vzdump) of forge on atlas (the last 2 kept, so each is gone about 14 days
  after the next run; it contains forge's root disk, so it contains the 14 nightly
  dumps in `~/snb-backups`, and erased data can sit in a nightly dump until day 14 and
  in a vzdump up to about day 28), the vault replica (vault replicates `Main/snd-data`
  and `Main/Server/VM-Backups` to the `MainBackup` pool; retention is the source's,
  2 weeks, measured 2026-12-09), ZFS snapshots of the clip dataset on vault (2 weeks), and the Appwrite VM's
  Docker volumes (the database is MongoDB, `appwrite-mongodb`). Four whole-server
  archives of forge stay protected on vault (January 2025, May 2025, 20 September
  2026 and 25 September 2026), and a fifth copy (`~/appwrite-backup-pre-1.9.6` on
  forge, 14 September 2026, no end date yet); all five predate the first real account
  (16 Oct 2026; any earlier account was Joey's test account), so they hold no other
  person's data. Any
  one-off archive made after the first account must have an end date or be excluded,
  or the backup-window claim fails (docs/backups.md, section 3a).
- **Held health data.** An athlete who withdrew their health consent has bodyweight,
  notes and clips held in `health_holds` and athlete-only files (docs/health-consent-gate.md).
  `dsar:export` includes them (and the sick-day notes and the athlete's own replies, which
  are held or withheld the same way) and `dsar:delete` erases them with the rest. Left
  alone, `health:prune` deletes them 90 days after a WITHDRAWAL, and only a withdrawal: an
  athlete who never agreed, or whose consent is outdated, has no withdrawal row, so their
  held data is kept, hidden from the coach, and is not auto-deleted. `health:prune`'s dry
  run prints `kept, not deleted: <A> athlete(s), <N> item(s) (never agreed or outdated
  consent: hidden from the coach, not auto-deleted)`. It runs daily on forge once the
  systemd timer is installed (docs/health-consent-gate.md, "Scheduling the prune"; not
  installed by the repo, so check `systemctl list-timers snb-health-prune.timer` on forge
  before telling a requester so). A dump taken during the hold carries them until it
  expires, which is the same 14 and 30 day windows as everything else.
- **The export folder** you made before erasing, and anything you emailed.

What to say about it: backups are kept for a limited period for disaster
recovery, are not used for anything else, and the erased data will drop out
of them within that period. [SME to confirm] wording against the privacy
policy (`LEGAL_REVIEWED` in `lib/marketing/config.ts`).

**A restore brings erased people back.** `appwrite:restore` replays a whole
dump. After any restore from a dump older than an erasure, check the operator
log: for each `"action":"delete"` line, hash every restored user id and
compare.

```bash
node -e 'const c=require("crypto");console.log("sha256:"+c.createHash("sha256").update("snb-dsar:"+process.argv[1]).digest("hex"))' <userId>
```

(The same computation as `subjectHash` in `scripts/dsar/oplog.ts`.)

Re-run `dsar:delete` for every match. [Inference] a helper that does the
matching is cheap to add if restores ever become routine.

---

## 5. What the scripts do not touch

Appwrite's own internal logs and sessions (sessions go with the account
[Unverified]), the SMTP provider's sent-mail logs, Vercel request logs, any
WhatsApp, email or Telegram thread with the person, and screenshots or
marketing material. Search your own mailbox and chats and delete what is not
needed for the register.

---

## 6. What to tell the requester

Match the formality of their message. Plain text, no legal boilerplate.

**Export sent:**

> Here is everything Sticks N Boulders holds about you, as of today. The
> README inside explains each file. Your training log is in export-log.csv,
> which opens in Excel or Sheets, and your clips are in files/. A couple of
> security values (notification keys, API token hashes) are listed but not
> included. If anything looks missing or wrong, tell me and I will fix it.

**Erasure done:**

> Your account and everything linked to it has been deleted from Sticks N
> Boulders today: your profile, training, clips, comments and settings. Your
> coach can no longer see any of it. Backups of your account will be gone within
> about six weeks (the figure in `lib/legal/backup-window.ts`); they are only kept in case the system needs restoring, and nobody
> uses them otherwise. If you want to come back later you are welcome to sign
> up again, but nothing from before will be there.

The window told to a requester is the one constant in `lib/legal/backup-window.ts`
("within about six weeks" today), not a figure to type here. It is the honest
figure while the vault replica's retention is the source's 2 weeks (measured
2026-12-09, docs/backups.md, section 3a). It holds only while the daily prune on
atlas runs, the weekly whole-server backup keeps its last 2, vault's snapshots expire,
and no one-off archive made after the account was created is still there (the
checklist is in section 3a). The four protected archives on vault predate every
account, so they hold nothing of an account created since.

**To each athlete of an erased coach:**

> Heads up: [coach]'s Sticks N Boulders account has been closed. The program
> and comments they wrote for you have gone with it. Your own training,
> clips and maxes are all still there and still yours.

**Refusing or extending:** say why, by the due date, and that they can
complain to the ICO. [SME to confirm] before refusing anything.

---

## 7. Register template

Keep this in `~/personal/snb-ops/`, not in the repo: it holds names until a
request is closed. When closed, replace the name and email with the
`subjectHash` and keep the rest.

| Field | Example |
|---|---|
| Received | 2026-12-02, WhatsApp |
| Who | name, account email (until closed) |
| User id | from the console (until closed) |
| Right | access / portability / erasure / rectification |
| ID check | reply from account email on 2026-12-02 |
| Due | 2027-01-02 |
| Export run | 2026-12-03, sent 2026-12-03 by encrypted zip, folder deleted |
| Erasure run | 2026-12-03, `outcome: complete`, coach-ok: no |
| Backup check | `appwrite:backup` passed 2026-12-03 |
| Second copy pruned | 2027-01-02 (30 days on) |
| Closed | 2026-12-03, reply sent |

The operator log (`SNB_DSAR_LOG`) is the machine half: one JSON line per
export or `--yes` run, with the time, `sha256` of the id, outcome
(`complete`, `partial`, `nothing-to-do`), counts and flags. It never holds a
raw id, an email or an error message, and the scripts refuse to write a line
that would.

---

## 8. Worked checklist: erasure

- [ ] Logged in the register, due date in the calendar.
- [ ] ID checked (section 1), user id noted.
- [ ] Dry run: `dsar:delete -- <id>`. Read every line. Coach? Note the athletes.
- [ ] Export taken unless declined: `dsar:export -- <id>`. Reviewed.
- [ ] Export sent (if wanted), local folder deleted.
- [ ] `dsar:delete -- <id> --yes --confirm-id <id>` (plus `--coach-ok` if decided).
- [ ] Exit 0 and "Erased." printed. If not, fix and re-run the same command.
- [ ] `appwrite:backup` run, no blocking problem.
- [ ] Coach's athletes told (if any).
- [ ] Requester told, with the backup window.
- [ ] Calendar reminder at +30 days (and at the window in `lib/legal/backup-window.ts`): confirm the second-copy prune has removed every dump older than the erasure (`backup:prune-offsite -- <dir>` lists none older than the erasure date). The second copy is only one path: the weekly vzdump and the vault replica carry the longer tail (docs/backups.md, 3a).
- [ ] Register closed, personal details replaced with the hash.

---

## Decisions (Joey, 29 Nov 2026)

1. **Consent evidence** is kept on erasure, minimised (table above).
   [SME to confirm] with a solicitor; flip `CONSENTS_ON_ERASURE` to `"delete"`
   if the answer is to delete.
2. **Maxes a coach typed for another athlete** keep their number with the
   recorder overwritten by `_erased_user`.
3. **Anonymised programs** lose the coach's free-text notes and keep their
   structure.
4. **Retention of the second copy** is 30 days, enforced by the daily prune on atlas (`/etc/cron.d/snb-offsite-prune`).

## Still open

- **Rectification** (Art. 16) has no script: today it is an edit in the
  console or the athlete fixing it in the app.
- **Host-level backup retention** (the Appwrite VM's Docker volumes) [Unverified]:
  if it is ever longer than the window in `lib/legal/backup-window.ts`, it sets the window the
  requester is told. The weekly whole-server backup, the vault replica, vault's snapshots
  and the protected archives are listed in docs/backups.md, section 3a.
