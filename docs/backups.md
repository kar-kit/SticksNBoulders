# Backing up the self-hosted Appwrite

Order 5. Ruairi's data is someone's livelihood even in beta, and the instance
is a single machine in a homelab.

There are two separate jobs here, and confusing them is how people end up with
neither:

| | What it protects against | Who owns it |
| --- | --- | --- |
| **Host-level backup**: Docker volumes and the MongoDB data directory (`appwrite-mongodb`, `mongo:8.2.5` [Fact: `docker ps` on forge, 8 Dec 2026]) | the machine dying, the disk failing, a bad `docker compose down -v` | the person who runs the box |
| **`npm run appwrite:backup`** — this document | a bad migration, a wrong `appwrite:reset`, a schema change that eats data, and moving to Cloud in January | this repo |

**The API-level dump is not a substitute for the host-level one.** It cannot
be: it does not hold password hashes, project settings, OAuth credentials or
SMTP config, and it never will. What it does hold is every row with the
permissions that make it readable, every account as an identity, every
circle, and every finished clip with its permissions — replayable into *any*
Appwrite instance, including Cloud.

---

## 1. Take a dump

```bash
npm run appwrite:backup                 # writes .appwrite-backup/<timestamp>/
npm run appwrite:backup -- --keep 14    # and prunes to the newest 14
```

`SNB_BACKUP_DIR` overrides where it writes. `SNB_BACKUP_OFFSITE` copies it to a
second location afterwards (step 3). The name is an identifier from before the
wording was corrected: that copy is not offsite.

Each dump is a directory, and clips live once in `files/` beside them:

```
.appwrite-backup/
  files/<bucket>/<fileId>     clip, poster and picture bytes, shared by every dump
  2026-10-07T03-15-00-000Z/
    manifest.json             counts, endpoint, schema version, buckets, and what it omits
    files.json                each clip: id, permissions, size, sha256
    tables/<table>.json       rows, each with $id and $permissions
    users.json                identities, no credentials
    teams.json                circles and their memberships
```

`manifest.json` is written **last**. A directory without one is a dump that
crashed half-way, and the restore refuses it rather than guessing. A clip is
written beside its final name and renamed into place only once its size
matches what Appwrite reports, so a file under `files/` is always a whole one.

Clips are shared because Appwrite files are immutable: fourteen nightly
copies of the same clip would be fourteen times the disk. Each night fetches
only clips the previous dump did not hold. The first run fetches the whole
bucket — size `SNB_BACKUP_DIR`'s disk for it (docs/beta-capacity.md: about
29 GB by 31 Jan in the base case).

`--keep` prunes dumps, then deletes any clip no kept dump names. A clip
deleted from Appwrite therefore stays recoverable for the retention window
and then goes. If a kept dump's `files.json` cannot be read, no clips are
pruned at all.

A clip download is aborted after 60s without a byte
(`SNB_BACKUP_IDLE_TIMEOUT_MS` overrides it) and retried up to five times with
backoff on a stall, a dropped connection or a 5xx, resuming with a `Range`
request where the server allows it. A run that dies part-way does not cost the
next one its clips: a whole copy already under `files/` at the size Appwrite
reports is adopted and hashed from disk, and one of the wrong size is fetched
again.

When the tool runs on the Appwrite host itself, point
`NEXT_PUBLIC_APPWRITE_ENDPOINT` at the local Traefik port (for example
`http://127.0.0.1:85/v1`) rather than the public hostname. That keeps clip
downloads off Cloudflare, which cuts any response at 100 seconds and returned
HTTP 524 on clips of 120MB and more.

### What it holds, and why each part is load-bearing

- **Rows with `$permissions`.** Under Appwrite the permissions *are* the access
  control — there is no policy to re-derive them from. A dump that loses them
  restores data nobody can read.
- **Users as identities.** Row permissions name `user:<id>`. Restore rows
  without their users and the permissions point at nothing.
- **Teams and memberships.** A coach's read comes from
  `team:circle_<athlete>`, so the circle graph is not metadata, it is the
  access model. See `appwrite/documents/circle.ts`.
- **Clips with `$permissions`.** A clip is stamped per file, exactly like a
  row, so its permissions are kept for the same reason. A set restored
  without its clip is a dead player in the review queue.

### Why clips are read through the API, not off the NFS mount

The bytes sit on the TrueNAS export (docs/video.md), and reading the mount
directly would skip a network hop. It reads the API instead, because:

- **Permissions live in Appwrite's database, not on the NAS.** A copy of the
  bytes alone restores video nobody can read.
- **The layout under `/storage/uploads` is Appwrite's private business**, with
  no compatibility promise across upgrades — and Cloud, in January, has no
  mount at all. The API is the same in both places.
- **The API knows which uploads are unfinished** (`chunksUploaded`). The
  filesystem holds their partial chunks too, with nothing to say so.
- The script then runs from wherever the checkout is, not only on the
  Appwrite VM.

The cost is that every clip crosses Appwrite once. Downloads stream to disk
rather than going through `storage.getFileDownload`, which buffers a whole
file in memory.

### What it deliberately does not hold

- **Password hashes.** They are in the manifest's `omits` list for a reason:
  writing argon2 hashes and emails to unencrypted JSON would put a credential
  file on the same machine as the thing it is backing up. A restored account
  exists and is claimed through password reset or its OAuth provider. If you
  want credentials covered, that is the host-level backup's job.
- **OAuth provider tokens.** They belong to the provider.
- **Uploads still in flight.** A partial upload is not a playable clip, no
  set points at one yet, and the athlete's phone still holds the original.
  The manifest names them under `buckets[].incomplete`.
- **Project settings, API keys, OAuth credentials, SMTP config.** Console
  state, not project data.

### Row ids longer than 36 characters

`set_reviews` and `thread_reads` derive their row ids from the coach and the
set (`<coach>_<set>`), which comes to more than 36 characters. Appwrite
accepts those on create (docs/review-queue.md) but validates `cursorAfter` as
a UID, at most 36 characters with no leading underscore, and refuses anything
else with `general_query_invalid`. Until 2026-11-28 that crashed every dump
of the live instance on the page after the first such row.

So the dump pages by cursor while the last id of a page is one Appwrite will
take, and by `Query.offset` (still ordered by `$id`, so both name the same
next row) when it is not. The same applies to users, teams, bucket listings
and the orphan sweep, which share the paging code. The count reconcile is
unchanged: a short read still fails, never writes. Offset paging is not
snapshot-isolated, so a row written before the offset mid-dump can be seen
twice, which fails the run loudly; the next night's run will not race.

A walk ends on an empty page, or on a short page once it holds the count the
instance reported. A full page always asks again, because `total` can be
capped, so a table of exactly 100 long ids takes one extra, empty, offset
request.

The restore replays these ids as they were dumped. It never pages the
instance, so it has no cursor to refuse.

---

## 2. Schedule it

A nightly dump, keeping a fortnight. As the user that owns the checkout:

```
15 3 * * *  cd /path/to/SticksNBoulders && /usr/bin/npm run appwrite:backup -- --keep 14 >> /var/log/snb-backup.log 2>&1
```

The script exits non-zero if the dump is short, a clip is still not whole
after six attempts, the dump fails its own validation, or the copy to the second location fails, so a
cron mail or a log check is enough to notice.

[Fact: read-only check of forge, 7 Dec 2026] In production this is not a cron line but a
systemd timer on forge: `snb-backup.timer` (`OnCalendar=*-*-* 03:15:00`, up to 10 minutes of
random delay) runs `snb-backup.service`, which runs `appwrite:backup -- --keep 14` with
`SNB_BACKUP_DIR=/home/websprint-server/snb-backups` and `SNB_BACKUP_OFFSITE=atlas-backup:/`.

---

## 3. A second copy

Set `SNB_BACKUP_OFFSITE` and every dump is copied there with `rsync` after it
is written:

```bash
SNB_BACKUP_OFFSITE=/mnt/offsite/snb          # a share mounted from elsewhere
SNB_BACKUP_OFFSITE=backup-box:snb            # or host:path over SSH
```

The destination directory must already exist. It is a place, never a
credential: SSH authenticates with the keys in `~/.ssh`, and the script never
prints the value.

**It must not be on the TrueNAS pool that holds the clips.** A copy on the same
pool dies with the pool.

**What this copy is, and what to call it.** In production the destination is
`atlas-backup:/` on atlas (`/srv/snb-backups`, a separate logical volume on atlas), and
atlas is the physical server that also runs forge's VM. So it is "a second copy on
another virtual disk of the same physical server". It survives the loss of forge's
VM or its disk. It does not survive the loss of atlas. Never describe it as offsite,
off the machine or on a second machine, in the privacy policy, the Terms or the Coach
Agreement. Nothing is encrypted at rest on forge, atlas or the dump directories
(plain LVM and ext4, dumps are plain JSON and clip copies), and rsync over SSH
encrypts the transfer only, so also never claim encrypted backups or encryption at
rest. What is true: self-hosted servers we control, access limited by network and
account permissions, backups sent over encrypted SSH.

The copy runs in three steps — `files/`, then the dump without its manifest,
then the manifest — so an interrupted copy leaves a directory the restore
refuses, never one it trusts. Clips already at the destination are not sent
again. rsync checks a whole-file checksum on everything it transfers.
`appwrite:backup` never deletes anything at the destination: its pruning is
local, so a bad local prune cannot reach the second copy.

**Retention of the second copy is 30 days** (Joey, 29 Nov 2026). It is pruned
by a separate command, run on the box that holds it (or against a mount of
it), dry run by default:

```bash
npm run backup:prune-offsite -- /mnt/offsite/snb          # lists what would go
npm run backup:prune-offsite -- /mnt/offsite/snb --yes    # prunes
```

It removes dump directories whose manifest says they were taken more than 30
days ago, never the newest dump (however old) and never a directory without
a manifest (still being copied). It then removes only the clips in `files/`
that a pruned dump named and no kept dump names; a clip named by nothing, such
as one copied for a dump whose manifest has not arrived, is left alone, and if
any kept dump's file list cannot be read no clip is removed at all
(`appwrite/backup/offsite-prune.ts`). Schedule it daily beside the backup, for
example:

```
45 4 * * *  cd /path/to/SticksNBoulders && /usr/bin/npm run backup:prune-offsite -- /mnt/offsite/snb --yes >> /var/log/snb-offsite-prune.log 2>&1
```

So data erased from the instance (docs/dsar-runbook.md) leaves the second
copy within 30 days of the erasure, provided this job runs. [Fact: read-only
check of atlas, 7 Dec 2026] It is scheduled: `/etc/cron.d/snb-offsite-prune` on
atlas runs `45 4 * * *` as `snbbackup`, calling `/usr/local/sbin/snb-prune-offsite.py
/srv/snb-backups/dumps --yes` (a Python script on atlas with the same rules as the
npm command, not the npm command itself) and logging to `/srv/snb-backups/prune.log`.
Cron uses atlas's clock, Europe/London, which is the same as UTC in winter and an
hour behind it in summer. Nothing in this repo can check atlas's crontab, so
re-check it if the schedule is ever in doubt.

Without the variable the dump stays local, and the script says so on every
run. B2, R2 or Drive are reachable by mounting them (e.g. `rclone mount`) and
pointing the variable at the mount; this script only speaks rsync.

---

## 3a. Every copy of an account's data, and how long each lives

This is the list the privacy policy, the Terms and the erasure runbook rest on. A
copy that is not on it is a copy nobody has promised anything about.

**The user-facing figure is one constant**, `lib/legal/backup-window.ts`
(`BACKUP_WINDOW_SHORT`, today "within about six weeks"). The Privacy Policy, the
Terms and the health switch copy all build their backup sentence from it, and a test
(`lib/legal/backup-window.test.ts`, `app/marketing-pages.test.tsx`) fails any page that
hard-codes 30 days or 14 days. Vault's replica retention is the source's, 2 weeks
(measured 2026-12-09, below), so the figure holds; if a retention changes, the
user-facing figure changes in one constant.

| Copy | Where | Kept | Basis |
| --- | --- | --- | --- |
| Nightly dumps (`appwrite:backup -- --keep 14`) | forge, `SNB_BACKUP_DIR` (`~/snb-backups`, on forge's root disk) | 14 days | `snb-backup.service`, 03:15 [Fact: `systemctl cat snb-backup.service` on forge, 8 Dec 2026] |
| Second copy of the dumps | atlas, another virtual disk of the same physical server | 30 days | `/etc/cron.d/snb-offsite-prune` on atlas (section 3) |
| Weekly whole-server backup (vzdump) of forge | atlas (Proxmox backup job); contains forge's root disk, so it contains the 14 nightly dumps | the last 2, so each copy is gone about 14 days after the next run: up to about day 28 | Sunday 02:30, snapshot mode, keep-last 2 [Fact: set up by Joey's orchestrator on atlas, 8 Dec 2026; not in this repo]. The job first runs Sunday 2026-12-13 and no weekly forge archive exists before then [Fact: `pvesm list MainBackups --vmid 100` on atlas, Mackey, 2026-12-09] |
| Vault replica of the above | vault replicates `Main/snd-data` and `Main/Server/VM-Backups` to the `MainBackup` pool | Retention is the source's, 2 weeks (measured 2026-12-09: replication tasks 10 and 12 retention SOURCE, snapshot tasks 13 and 14 2 WEEK, 14 snapshots each) | TrueNAS replication and snapshot tasks [Fact: `midclt call replication.query`, `pool.snapshottask.query`, `zfs list -t snapshot` on vault, Mackey, 2026-12-09; the oldest snapshot was 26 Nov on all four datasets] |
| ZFS snapshots of the clip dataset | vault | 2 weeks | vault's snapshot tasks 13 and 14 [Fact: measured 2026-12-09, as above] |
| Protected archives | vault, `/mnt/Main/Server/VM-Backups/dump` | none: see the next paragraph | |
| Pre-upgrade Appwrite copy | forge, `~/appwrite-backup-pre-1.9.6` (config and volumes) | none set; dated 14 Sep 2026 | [Fact: found by Mackey, 2026-12-09, read-only `find`]. [Inference] It predates the first real account (16 October 2026), so it holds no real account's data, like the four protected archives; any earlier account was Joey's test account (Joey, 2026-12-09, [Unverified] beyond his word). The Privacy Policy names it as a fifth copy and renders its end date as an open item (Gap) for Joey to set. Give it an end date, or delete it once Joey confirms it is no longer needed, and then close the Gap |

**What that adds up to** [Inference from the rows above]. Erased data can sit in a
nightly dump until day 14, in a weekly vzdump (which contains those dumps) for up to
about day 28, and then in whatever the vault replica still holds: the snapshots of
`Main/Server/VM-Backups` taken in that window, for the replica's retention. With the
replica at 2 weeks the tail is about six weeks (14 days in the dump, up to 28 in the
vzdump, and the replica's 2 weeks on top). The copy on `Main/snd-data` carries the clip
dataset on the same terms as its snapshots. **`lib/legal/backup-window.ts` ("within
about six weeks") is the honest figure** now that the replica retention is the
source's 2 weeks [Fact: measured 2026-12-09]. [Unverified] until the forge prune
(oldest dump 29 Nov, 10 days old on 2026-12-09), the atlas 30-day prune ("prune 0" in
its log) and vault's first snapshot expiry (night of 9 to 10 Dec) have each run once;
re-check about 2026-12-10 (oldest vault snapshot 27 Nov), 2026-12-13 after 03:00 (a
`2026_12_13` qemu-100 file in `pvesm list MainBackups --vmid 100`), about 2026-12-14
(no forge dump dated 29 Nov) and about 2026-12-29 (no atlas dump older than 30 days).

That is true while the nightly prune, the atlas prune, the weekly job's keep-last,
vault's replication retention and its snapshot expiry all run, and while no one-off
archive made after the first account was created is still there.

**Protected archives.** Four whole-server archives of forge sit on vault, protected
(so the weekly job's prune cannot touch them): January 2025, May 2025, 20 September
2026 and 25 September 2026. They predate the first real account: the live accounts were
all created on 16 October 2026 or later [Fact: read-only check of the Appwrite users,
8 Dec 2026]. Any earlier account was a test account of Joey's, with no other person's
data, and has been deleted (a test clip from mid-September had no real content and is
gone) [Fact: Joey, 2026-12-09; Unverified beyond his word]. The "earliest account, 7
October 2026" in earlier drafts of this section and of the policy was a reviewer's read,
is contradicted by September clip files, and is withdrawn (Wendy L23). So none holds
another person's data, and the Privacy Policy says that, as a statement, in place of
the open question "whether any host-level backup is kept longer than 30 days" (the
answer is yes: these four, and the fifth copy in the table above, named in the policy
as well, with its end date open: Wendy L24). That is a fact about those four files,
not a rule. **Any one-off archive, copy or snapshot of the server or its data made after
the first account existed must be given an end date when it is made (write it in the
file's notes and in this table), or be excluded from the held-data scope, or it breaks
the backup-window claim for everyone whose data it holds.** Before an archive is made,
ask whether it needs to outlive the window; if it does, the policy copy has to say so
first. [SME to confirm] that the policy's wording of the four archives is enough.

Checklist (run it before the consent flag goes on, and when an erasure is confirmed to a
requester):

- [ ] No archive made on or after 16 Oct 2026 (the first real account) is older than the
  window in `lib/legal/backup-window.ts`, and none has no end date. Read-only:
  `ssh vault 'ls -la --time-style=long-iso /mnt/Main/Server/VM-Backups/dump | grep qemu-100'`
  lists every forge archive with its date; the only ones older than 16 Oct 2026 should be
  the four above, and anything newer must appear in the table above with an end date.
- [ ] The weekly job on atlas keeps 2 (`ssh atlas 'cat /etc/pve/jobs.cfg'`, read-only).
- [ ] The TrueNAS replication retention for `Main/snd-data` and `Main/Server/VM-Backups`
  matches what `lib/legal/backup-window.ts` says (read-only: the replication tasks in the
  TrueNAS UI). Measured 2026-12-09: SOURCE, 2 weeks.
- [ ] `/etc/cron.d/snb-offsite-prune` is still on atlas (section 3).

---

## 4. Restore

The dump holds rows, not the schema. The schema is code, and lives in
`appwrite/schema/` — a dump that also carried table definitions would give the
two a chance to disagree. So:

```bash
npm run appwrite:setup                                      # schema first
npm run appwrite:restore -- .appwrite-backup/<timestamp>     # plans, writes nothing
npm run appwrite:restore -- .appwrite-backup/<timestamp> --yes
```

Order is not a detail. The restore writes **users → teams → memberships →
files → rows**, because Appwrite validates permissions when they are written.
Rows first would produce permissions naming a team that does not exist yet: a
restore that looks clean while every coach screen comes back empty. Files sit
before rows because a set names its clip.

Before writing anything, the restore checks that every `user:` and `team:` the
rows' and clips' permissions name is present in the dump, and refuses the
whole thing if not. It then reads every clip in `files/` beside the dump and
checks it against the sha256 the dump recorded — in the plan too, so a bad
copy is found before `--yes`. Re-running is safe; anything already there is
counted and skipped.

Clips go up one 5MB chunk at a time, never in parallel. The SDK's
`storage.createFile` sends up to eight chunks at once, and on large clips that
ran the Appwrite worker out of its 512MB PHP memory limit (`Local.php`, "Allowed
memory size ... exhausted"); the worker died and the restore sat on undici's
300s header timeout. A chunk with no answer for 60s
(`SNB_RESTORE_IDLE_TIMEOUT_MS` overrides it) is aborted and re-sent up to five
times with backoff, resuming at the first chunk the server has not
acknowledged. A clip that still fails stops the restore, and a re-run picks it
up. Keep it sequential while the instance runs with that limit, and run big
backups and restores off-peak, when nobody is uploading sets.

Restoring from the second copy works the same way: pass the dump directory
there, with `files/` beside it.

**Before any restore, switch the health gate off in the Functions; after it, switch it back on.**
`appwrite:restore` creates every row and file again, so the validate-row Function hears a create
event for each one, and Appwrite queues one Function execution per row and per file. Files cannot
carry a creation date at all, and rows do not either unless you ask (below). With
`HEALTH_CONSENT_GATE=on` the Function would judge every restored file, and every row that was not
dated, as created today for an athlete who has withdrawn, and delete it (a withdrawn athlete's
withheld weigh-ins, replies and clips; an account that never answered is only withheld, never
deleted, since round 3). So `appwrite:restore --yes` **refuses to run** while the validate-row
Function's `HEALTH_CONSENT_GATE` variable is `on`, or cannot be read, unless
`SNB_RESTORE_WITH_GATE_ON=yes` is set in the shell (`appwrite/backup/restore-gate.ts`; the plan
prints the gate's state and writes nothing either way).

**The gate goes back on only after the row and file counts match the dump and the sync's dry run has
nothing to change. Draining the executions first lowers the odds of a mismatch; it is not the check.** A bulk restore queues one execution per
row and per file, and [Inference] the Functions worker can run behind the restore. [Inference] The
Function reads `HEALTH_CONSENT_GATE` from its variables when an execution *runs*, not when it was
queued, so an execution still waiting when you flip the variable would run with the gate on and
judge a restored row (round-4 N4). [Fact: W2 live test, 2026-12-09] A variable change reaches a
Function only after a NEW deployment (`POST deployments/duplicate`, or `npm run appwrite:functions`,
which creates one); a warm runtime keeps the old environment. So after every flip below, confirm
that a fresh execution reads the new value before relying on it. The drain checks below lean on that and on an execution-list filter
that is also [Unverified], so neither can be the thing that says it is safe. The backstop is the pair
under "Verify nothing was judged", and it needs both halves: the count comparison catches an
execution that DELETED something (a count is a count whatever the runtime did), and the `health:sync`
dry run catches one that withheld or held something (counts do not move for those). Do the drain
first, then both checks, and trust them over the drain.

1. Drain, as a precaution. In the Appwrite Console, Functions, validate-row, Executions: filter by status. There must be
   no `waiting` and no `processing` execution. Or ask the API for them (the same key the scripts
   use, taken from the environment; nothing is printed):
   `curl -s -G "$NEXT_PUBLIC_APPWRITE_ENDPOINT/functions/validate-row/executions" -H "X-Appwrite-Project: $NEXT_PUBLIC_APPWRITE_PROJECT_ID" -H "X-Appwrite-Key: $APPWRITE_API_KEY" --data-urlencode 'queries[]={"method":"equal","attribute":"status","values":["waiting","processing"]}' --data-urlencode 'queries[]={"method":"limit","values":[1]}'`
   and read `total`: it must be `0`. [Unverified] that 1.9.6's execution list filters on `status`
   (the Console filter is the fallback).
2. Cross-check it does not rest on one reading: `total` with no filter (the count of executions
   the restore caused) must stop growing. Read it twice a minute apart; two equal readings with
   step 1 at `0` is drained. [Unverified] on a restore of this size: nothing here has been run
   against an instance.
3. Only then run the sync and the verification below, and turn the gate on once the counts match.
   A drain that reads clean never replaces the count comparison.

**Verify nothing was judged (both checks, before the gate goes on and again a few minutes after).**

1. **Counts, which catch deletions only.** A gate-on execution that ran late and DELETED a restored
   row or file shows up as a live count below the dump's. For the tables and buckets the gate can
   delete from (`bodyweight_entries`, `set_comments`, and the three health buckets):

   ```bash
   B=.appwrite-backup/<timestamp>
   for t in bodyweight_entries set_comments health_holds; do
     echo "$t dump: $(jq '.rows | length' $B/tables/$t.json)"
   done
   # files.json lists every bucket's files, avatars included: count the three health buckets only.
   for b in set_videos set_video_posters set_video_proxies; do
     echo "$b dump: $(jq --arg b $b '[.[] | select(.bucketId == $b)] | length' $B/files.json)"
   done
   # live rows: Console, Databases, <table>, the total at the foot of the list.
   # live files, same key as the drain check above (nothing is printed but the total):
   for b in set_videos set_video_posters set_video_proxies; do
     echo "$b live: $(curl -s -G "$NEXT_PUBLIC_APPWRITE_ENDPOINT/storage/buckets/$b/files" -H "X-Appwrite-Project: $NEXT_PUBLIC_APPWRITE_PROJECT_ID" -H "X-Appwrite-Key: $APPWRITE_API_KEY" --data-urlencode 'queries[]={"method":"limit","values":[1]}' | jq .total)"
   done
   ```

   A live count lower than the dump's means an execution ran with the gate on: restore that table or
   bucket again (a restore skips what is there). A `health_holds` count HIGHER than the dump's is also
   a finding: an execution moved a note or a clip pointer into a hold. The numbers match right after a
   restore into an empty instance and differ legitimately only for rows and files written between the
   dump and the restore.
2. **`npm run health:sync` (the dry run), which catches the rest.** What the counts do not see: a
   weigh-in, reply or clip that was only re-stamped (withheld, count unchanged), and the notes and clip
   pointers on `sets`, `sessions` and `sick_days` that were moved into `health_holds` (those three
   tables are not compared at all). The dry run must report nothing to change for athletes who hold the
   consent.

Do not turn the gate on until both are clean.

**Dates on restored rows.** The restore does not send the dump's `$createdAt` and `$updatedAt`
by default. [Unverified] that Appwrite 1.9.6 accepts them in `data` on a server-side create, and if
the server refuses them every row of a disaster-recovery restore would fail, so they are opt-in:
`SNB_RESTORE_KEEP_DATES=yes` sends them (`scripts/backup-driver.ts`, `putRow`), and a 400 with them
on names them in the error and says to unset the variable. `npm run e2e:backup` on the scratch
project settles it: its "Dated restore" section re-creates a row with a past `$createdAt` and
prints PASS when the server honoured it, or NOTE (ignored, or rejected, with the server's message).
Until that has printed PASS, leave the variable unset. Even when it does, files carry no date, so
the gate stays off for the restore either way.

So:

```bash
HEALTH_CONSENT_GATE=off npm run appwrite:functions     # before the restore: the gate does nothing
npm run appwrite:restore -- .appwrite-backup/<timestamp> --yes
# wait for the validate-row executions to drain (above, a precaution), then:
npm run health:sync -- --yes                           # hides what must be hidden (below)
# verify the row and file counts against the dump (above): this is the check
HEALTH_CONSENT_GATE=on npm run appwrite:functions      # only after the sync AND the drain
```

Skipping the first line used to be the one way a restore deleted health data on its own; the
script now stops you. [Fact: `appwrite/backup/restore-gate.test.ts`; the Function's own rule is
unit-tested in `health-gate-fn.test.ts` ("an account restored while the gate is on").] Skip the
first and last lines when the gate was never on.

**After any restore, run `npm run health:sync -- --yes`.** A restore puts back
rows exactly as the dump held them. If an athlete withdrew their health consent
after that dump was taken, the restored rows carry their bodyweight, notes and clip
pointers in the shared tables, readable by their coach, and the consent row in the
dump may even pre-date the withdrawal. The sync reads the consent table and hides
again whatever it says must be hidden (hold, re-stamp, clear). Run it before anyone
is told the restore is done, and run `npm run health:prune` (dry run, then `--yes`)
beside it so held data past its 90 days goes again, since a restore also brings back
what the prune or the athlete's "Delete what's held now" had already deleted (the prune
only deletes for athletes who withdrew; athletes who never agreed are kept, not deleted).
Both are in docs/health-consent-gate.md.

**What the dump holds of the health gate.** `health_holds` is a table in the schema,
so `appwrite:backup` enumerates it and dumps its rows with their permissions (an
athlete-only read), and held clips are ordinary files in `set_videos` and so are
dumped too. A dump therefore holds held data until the dump itself is pruned (14 days
on the server, 30 days on the second copy, and the longer tails of the weekly copy and the
vault replica; section 3a lists every copy and the user-facing window). Before schema v30 is applied the table
does not exist on the instance: the backup, the DSAR export and erase, the e2e purge
and the orphan sweep read a missing `health_holds` as no rows and carry on
(`scripts/optional-tables.ts`, which lists it and nothing else). Remove that entry
once v30 is live everywhere.

A v1 dump (taken before clips were backed up) still restores, with a warning
that it holds no clips.

Restoring into a different project is fine, and is how this reaches Cloud in
January. It says so when the project ids differ.

---

## 5. Prove it still works

```bash
npm run e2e:backup
```

Builds an athlete, a coach, a circle and a logged set on the live instance,
dumps it, **deletes all of it**, restores from the dump, and then checks the
only thing that really matters: that the coach can still read the athlete's set
afterwards. Removes its cast either way.

Run it after anything that touches the permission model, the circle model or
the schema. It creates no clip, so it proves the row path only; the clip path
is covered by unit tests and by the first real restore. A dump nobody has restored is not a backup, it is a directory of
JSON that makes people feel safe.

Point it at dev. It deletes what it creates, but it creates real accounts —
and its restore step replays the whole dump, not only its own cast. On dev that
is a no-op, since everything else still exists and is skipped as already there.
On an instance where something was legitimately deleted between the dump and
the restore, it would bring that back.

---

## 6. Sweep orphaned clips

Detaching a clip, re-filming, or deleting a set leaves the file behind, on
purpose (docs/video.md). They are reclaimed here:

```bash
npm run clips:sweep                        # lists orphans and reclaimable MB, deletes nothing
npm run clips:sweep -- --min-age-days 21   # a longer grace period (minimum 7)
npm run clips:sweep -- --delete            # deletes them
```

Since schema v17 it covers `set_video_posters` too (F12): a poster is an
orphan once no set's `video_poster_id` names it -- its clip was replaced or
detached, its set deleted before the phone's clean-up ran, or the phone
uploaded it and the attach never landed. Same age and backup rules.

Since schema v22 it covers `set_video_proxies` too (docs/video-proxy.md). A
proxy is kept while the clip it was made from is live -- derived from
`video_file_id`, whether or not `video_proxy_id` points at it yet -- and is an
orphan once that clip is replaced, detached or its set deleted. A clip with no
proxy yet is not a dangling row. A set whose original `clips:proxies --
--prune` deleted, and whose proxy is present, is listed as "plays its proxy,
original pruned" rather than as dangling. The dump copies the proxy bucket like
every other schema bucket, so the same coverage check applies; a pruned
original stays in `files/` for as long as a kept dump names it.

Since schema v13 the same sweep also covers the `avatars` bucket: an old
profile picture whose best-effort delete failed on replace or remove is an
orphan by the same rules, judged against `profiles.avatar_file_id`
(docs/avatars.md). The dump copies both buckets, so the "fresh backup holds it"
check applies to pictures too.

A file is an orphan only if no set's `video_file_id` (or, for a picture, no
profile's `avatar_file_id`) names it, its upload is **finished**, and it was
last touched more than **14 days** ago. In order:

| Case | Verdict |
| --- | --- |
| Any set points at it — one set or several | kept |
| Upload unfinished (lost signal mid-upload; phone may still resume it) | kept, always; listed as uploading |
| Finished but touched within 14 days — the attach may still be queued on the phone | kept, listed |
| Timestamps unparseable or in the future | kept |
| Detached, re-filmed, or its set deleted (by the athlete, or before the attach landed) | orphan |

The 14 days covers the slow path: the upload finishes as the athlete loses
signal, the phone never hears it finished, and the attach is queued only on
the next app start with signal. [Inference] nobody has measured how long
athletes go between opens. [Unverified] that `$updatedAt` moves with each
chunk, which would date a resumed upload from when it finished; if it does
not, the age runs from the first chunk and the margin absorbs it.

Uploads whose clip was later deleted from the phone (at the attempt cap, or
removed by the athlete) stay unfinished forever and are never swept: no backup can hold a partial file, so none could cover deleting it.
The dry run counts them. What to do about them is open.

**`--delete` refuses, deleting nothing,** unless the newest dump under
`SNB_BACKUP_DIR` is under 26 hours old and holds every orphan at the same size,
with its stored copy re-hashed and matching. All or nothing. The dry run runs
the same check and says whether `--delete` would pass. References are read
again after the check and anything attached meanwhile is kept. The delete
itself goes through the write helper (`appwrite/documents/clip-admin.ts`),
which accepts only a file that check has cleared.

A swept clip is recoverable with `appwrite:restore` from the covering dump
while `--keep` retains it, and from the second copy after that.

The residual race: a phone that finishes an upload, then stays offline more
than 14 days before its queued attach lands, gets a set pointing at a deleted
clip. The covering dump still holds it.
