# Health-consent gate (B1)

Behind `NEXT_PUBLIC_CONSENT_FLOW` in the app and `HEALTH_CONSENT_GATE` in the Appwrite Functions. With either unset, which is how production runs, nothing on this page exists for anyone: every write, read and push is what it was before B1. Schema v30 adds one table and is **not applied** by this change.

## Joey's rule

Bodyweight, session notes and video are stored and shown to the coach only while the athlete holds a current `health` consent (`docs/consent.md`). Withdrawing stops those three features and hides what is already stored from the coach. It deletes nothing at that moment: what is hidden is held, for 90 days after the withdrawal (Joey, 3 Dec 2026), and then deleted (see "The hold limit"). Re-granting within that time brings it back. Source: the legal council's finding B1 (`lens-1-compliance.md`, 29 Nov 2026): the Privacy Policy rests health data on explicit consent that the product did not honour.

## What counts as health data

Gated (`lib/legal/health-gate.ts` is the registry; a test fails if a column that looks like health data is neither gated nor listed as decided):

| Feature | Stored in | How it is hidden from a coach |
|---|---|---|
| Bodyweight | `bodyweight_entries`, the whole row | The row is re-stamped without the circle's read. |
| Notes | `sessions.notes`, `sets.notes` | The value moves into `health_holds` and the column is cleared. |
| Video | `sets.video_file_id`, `video_poster_id`, `video_proxy_id`, and the files in `set_videos`, `set_video_posters`, `set_video_proxies` | The pointers move into `health_holds`; the three files are re-stamped without the circle's read. |

Injury and pain have no column of their own: they are written in notes, so they are gated. The consent screen already says "injury or pain you write".

Looked at and **not** gated (`NOT_GATED` in the same file, each with its reason):

- **Sick-day note and the call-in itself** (`sick_days`). Not one of the three features, and the call-in is how a coach learns an athlete is out. It is the most plainly health-like free text in the product (the push message already leaves it off the lock screen for that reason), so it is the first decision for Joey below.
- **Comments on a clip** (`set_comments.body`). A two-way thread the coach opens, not something the athlete records about themselves.
- **Sex** (`profiles.sex`). Needed for DOTS; special-category status is a solicitor question.
- **Load, reps, RPE, failed, cardio duration and level.** Training performance.
- **DOTS and charts.** Computed in the browser, nothing stored. With no weigh-in visible, the coach's DOTS panel empties by itself.
- **A coach's review record** (`set_reviews.video_file_id`): an identifier, not footage.
- **Profile picture**, **program notes the coach wrote**, **body measurements** (none exist).

## Where enforcement happens

[Fact: `appwrite/documents/policy.ts`, `browser-writer.ts`] Athletes write rows from the browser, with their own session, through the write helper, and Appwrite lets any signed-in user create a set, a session or a weigh-in. Coaches read the same rows from their own browser through `team:circle_<athleteId>`. So the helper's check is a convenience, and a client that skips it writes anyway. [Inference] The only things that block such a client are Appwrite's permissions on the rows and files themselves, and a server component that acts after a write. B1 uses both.

1. **Reads, by permission.** Appwrite has no column-level permission, so a coach is kept from a value by changing the stamp of what holds it. A weigh-in and a clip are all health data: their stamp loses the circle's read (`withheldBodyweightPermissions`, `withheldVideoPermissions`). A note or a clip pointer sits in a row whose load and reps the coach must keep seeing, so the value moves to `health_holds` (readable by the athlete alone) and the column is cleared. A coach who lists `sets` straight from Appwrite gets the set with no note and no clip, and cannot read the clip file even knowing its id. [Fact: proven against the in-memory Appwrite in `app/api/consent/health-gate.test.ts`. Unverified against the live instance: `scripts/appwrite-permission-probe.mts` now checks that a re-stamp takes a row out of a coach's reach, and has not been run.]
2. **Writes, by the validate-row Function.** On a create or update of a weigh-in, a set or a session, and on a clip or poster upload, the Function reads the athlete's consent (with `HEALTH_CONSENT_GATE=on`) and, if it is not held: removes a weigh-in that was **created**, withholds a weigh-in that was **updated**, holds a set's or session's note and clip pointers, and deletes the uploaded file. It is non-destructive wherever the event cannot say what the row held before: an old note on a set that is merely edited is held, not deleted. It fails open: with consent unreadable it does nothing. It still runs the provenance check first, so a forged row is deleted exactly as before.
3. **The browser, as a convenience.** The browser's row writer is wrapped (`appwrite/documents/health-writer.ts`) when the flag is on and the call carries the athlete's id. `write.ts` is not changed by B1 at all, and with the flag off nothing is wrapped, so every write is what it was. With the gate on and consent not held, a set or session write goes through without its note and clip, a clip that is only being attached and a weigh-in are refused with a 400 (kept by the offline queue as evidence rather than retried), and clearing a note, detaching a clip or deleting is always allowed. The screens say why.
4. **Push.** The notify Function skips a clip notification for an athlete without consent, so a lock screen never says a hidden clip exists. Replies and call-ins are unchanged.

### What "hidden from the coach" means

The coach's own session cannot read it: not in a list, not by id, not the file. Concretely, after a withdrawal: no weigh-ins; each set and session present with load, reps and totals but no note and no clip; no held rows; no clip, poster or proxy bytes. The coach's review queue is built from sets that carry a clip, so a withheld clip is not in it, and a CSV export or Athlete View built from those reads is missing the same things. The coach is not told why. [Inference] A coach seeing "no bodyweight" cannot tell "never logged" from "withheld". A visible "not shared" marker needs a second table and is a decision below.

### What the athlete sees

While off: the Bodyweight screen shows its history (the rows are still the athlete's) and a card instead of the entry field; the note fields on a set and a session are replaced by one line; the camera button is disabled; the coach's clip ask does not pop up. Each line says what is off, why (turned off, never agreed, or the wording changed), that nothing is deleted straight away, and where to turn it on. Notes and clips held back are not shown in the app until consent returns (Joey's decision 3, 3 Dec 2026: no); they stay in `health_holds` and in the data export. Me, Privacy, while health information is off, also offers "Delete what's held now" (see "The hold limit"). The copy is in `lib/legal/health-gate-copy.ts` and `components/consent/copy.ts`, and says: held 90 days then deleted, still in backups and in the export, not shown in the app while held, and the coach may still have what they saw before. It does not say "your coach can no longer see": that omitted backups, the export and the coach's own screenshots and caches.

## The sync (`appwrite/documents/health-sync.ts`)

Runs behind `POST /api/consent` whenever a `health` row is written, and as `POST /api/consent/sync`. The direction comes from the consent table, never from the caller. Idempotent, ordered so that a crash leaves a value in two places rather than none (hold before clear, restore before drop), budgeted per request (60 rows) with `complete: false` telling the browser to call again. Me shows "Updating what your coach can see", then "Done", or says plainly that it has not finished.

On re-grant everything goes back. A hold is never dropped while its row carries a different value: it is kept and counted (`kept`) for a person to look at. A hold whose set was deleted while held is dropped, and its clip is left for the orphan sweep, which checks a fresh backup first.

Fail closed, in both directions (the code review's findings 2, 3 and 6):

- **A second hold, never a skipped row.** The first hold for a row has the row's id. If that hold already exists with different values (an incomplete re-grant left it behind, the athlete typed a new note, then withdrew again), the new values go into a second hold with a derived id (`h_` and 30 hex characters of a hash of the row id and the values, `healthHoldRowId`), so a retry finds the same one, neither value overwrites the other, and the row is cleared either way. Before this the sync skipped such a row and left the new note readable by the coach for good. `idx_source` is therefore not unique.
- **Restore joins, never overwrites.** Two different notes on a row and its hold are joined (the row's, a blank line, the held one) when they fit the column; if they do not fit, or a clip pointer differs, the hold is kept and counted.
- **A paging cursor, not a restart.** The row passes read pages after the last row seen. Rows that cannot be moved stay in place and no longer stop the pass; a test covers more than 50 stuck rows and more than 50 holds.
- **Races.** A withdrawal that reused a hold checks the hold is still there after it clears the row, and makes it again from the values in hand if a restore deleted it. A restore checks the row still carries what it wrote after it deletes the hold, and makes the hold again if a withdrawal cleared the row in between. Both are tested in `health-sync.test.ts` against the in-memory fake.
- **A files pass.** After the rows, the withdrawal lists every file in `set_videos`, `set_video_posters` and `set_video_proxies` stamped to the athlete that the circle can still read, whether or not a row points at it (a clip uploaded and never attached, a poster left by an upload that stopped), and restamps it athlete-only.
- **A retry on load.** A sync that did not finish (a time budget, a timeout after the consent row was written) is recorded on the device and finished on the next load. A restore is retried the same way when anything is still held for an athlete whose consent is held. The browser also reports a request that failed after the consent row was saved as saved, not as "couldn't save". Both sync routes set `maxDuration = 60`.

## In-flight uploads

- Not started while consent is off: nothing is remembered or sent, the athlete sees why.
- Mid-upload when consent is turned off on this device: the upload stops, the partial file is deleted from the server **with its poster and proxy** (the poster uploads beside the clip, so it is allowed to settle first or it would land after the delete), the clip stays in the phone's upload store (not counted as an attempt), and it resumes if consent returns. Before this the poster stayed readable by the coach.
- Finished while consent was going: not attached, the file, poster and proxy are deleted, the clip stays on the phone. A resumed upload (`resumeInterruptedUploads`) checks consent after it finishes and does the same.
- Anything an upload left that no row names is caught by the withdrawal's files pass and, with the Function on, by the file-create event.
- A queued attach that runs after the withdrawal: dropped, and the file deleted. [Inference] This is the one place a clip is lost: it never reached a set, and the window is the gap between the upload ending and the attach landing. Joey accepted it (decision 5, 3 Dec 2026).
- A replayed attach must not delete a held clip. `deleteClipIfUnused` (`lib/video/clip-cleanup.ts`) asks `health_holds` before it treats a clip no set names as unused; a hold read that fails is an error and the queue retries, it is never read as "no hold".

## Notes typed while consent is off

A note that reaches the browser's writer after the consent is gone (typed offline, or on another device before the withdrawal reached this one) is not dropped and not stored. `gateRowWriter` hands it to `lib/legal/health-parking.ts`, which keeps one note per row on this device, per user, in `localStorage`. When consent is held again (on load, and when the athlete turns it on in Me) `replayParkedHealth` writes it through the gated writer: written if the row has no note, dropped if the row already has it, joined to the row's note if both fit the column, left parked if they do not. A row that has since been deleted drops the parked note. Withdrawing deletes nothing, including this. The note lives only in that browser; if the athlete clears site data it is gone, which is the athlete's own deletion.

## Deleting a set or a session while its note or clip is held

The athlete deleting the row is erasure of what they wrote, so the hold goes with it. With `HEALTH_CONSENT_GATE=on` the validate-row Function subscribes to the delete events on `sets` and `sessions` (`cascadeHeldDelete` in `appwrite/documents/health-gate-fn.ts`), finds the holds that name the row by `source_table` and `source_id` (more than one is possible), deletes each held clip's three files and deletes the holds. A failure answers 500 so it shows in the Function log, and the orphan sweep and the 90-day prune are behind it. Events are deploy-time configuration, so they are subscribed only when the deploying shell sets the gate on (next section); with the gate off a delete is what it was.

## The hold limit (90 days)

Joey, 3 Dec 2026: held data is kept for 90 days after the withdrawal, then deleted. It resolves the tension between "nothing is deleted" and the policy's 90-day clip promise: nothing in the held data outlives 90 days from the withdrawal.

- **`npm run health:prune`** (`scripts/health-prune.mts`, logic in `appwrite/documents/health-prune.ts`). Dry run by default, `--yes` to delete, `--user <id>` for one athlete. The clock is the athlete's withdrawal: the latest health consent row, when it is a withdrawal. Once that is 90 days old it deletes everything health-gated for that athlete: their holds (and the clip, poster and proxy each names, files first), their bodyweight entries, and any clip or poster they own in a health bucket that no hold names. An account with no withdrawal row (it predates the gate) has no such date, so each item is judged by its own stamp (`held_at`, or the `$updatedAt` of the re-stamp that withheld it) and only if it is withheld; an item with no stamp is never due. It never touches an athlete whose consent is held, and stops if the consent comes back part way. Unit-tested against the in-memory fakes (`health-prune.test.ts`); it has not been run against the live instance. A missing `health_holds` table (v30 not applied) is no holds.
- **It is not scheduled.** Nothing runs it yet. Before the flag goes on, schedule it on atlas the way `snb-offsite-prune` is (a file in `/etc/cron.d`, daily), or the 90 days in the policy is a promise nothing keeps. This is on Joey's list below.
- **"Delete what's held now".** Me, Privacy, shown while health information is off. After a confirmation (`HEALTH_DELETE_COPY`) it calls `POST /api/consent/delete-held` (404 with the flag off, like the sync route), which refuses with 409 while the consent is held, takes the user from the JWT, and deletes only what is actually withheld (the same pass as the prune, with the age check skipped: a weigh-in or clip still shared with the coach on an account the sync has not reached is not "held" and is left). It loops until the server says it is finished, then forgets any notes parked on the device. Permanent: re-granting does not bring them back. The consent rows are never deleted: they are the evidence.
- **Backups.** Deleting from the live service does not reach backups already taken: they expire in 14 days on the server and 30 days on the second copy (docs/backups.md). So the longest held data can survive is 90 days in the service plus 30 days in backups. The policy says this.
- **After a restore** run `health:sync -- --yes` and `health:prune` (docs/backups.md, section 4).

## DSAR and export

`health_holds` is in the DSAR scope: exported to the athlete with the rest of their rows, erased with them (`scripts/dsar/scope.ts`). A withheld clip is stamped to the athlete alone, which `fileBelongsTo` accepts, so `dsar:export` still finds and exports it. The in-app CSV export reads sets, so held notes are absent from it while consent is off. The orphan sweep counts `health_holds` as a reference, or it would delete every held clip. The 90-day prune and the athlete's delete are the only things that remove a held clip on purpose. The athlete does not see held data in the app; the export is how they get it back.

Between pulling this change and applying v30 the table does not exist on the instance. The scripts that visit every schema table (`appwrite:backup`, the DSAR export and erase, `e2e-purge`, `clips:sweep`) treat a missing `health_holds` as no rows and carry on (`scripts/optional-tables.ts`: it lists `health_holds` and nothing else, and only a table-not-found answer counts, so any other table going missing is still an error). Delete the entry once v30 is live everywhere. [Fact: unit-tested in `scripts/optional-tables.test.ts`; not run against the live instance.]

## Schema v30 (not applied)

One table, `health_holds`, appended after `access_codes`, additive. The first hold's row id is the source row's id; a second hold has a derived id (`h_` and 30 hex characters), and the audit rule accepts both. Columns: `athlete_id`, `source_table` (sets or sessions), `source_id`, `notes`, `video_file_id`, `video_poster_id`, `video_proxy_id`, `held_at`; indexes `idx_athlete` and `idx_source` (not unique: a row can have a second hold). Stamp: `read("user:<athlete>")` only. Server-only, like `consents`. Registered in: schema index and `schema.test.ts`, `policy.ts` (`POLICIES`, `SERVER_ONLY_TABLES`), `provenance.ts` (`expectedStamp`), audit rules and audit script, the permission probe, DSAR scope, fixtures and erase tests, the orphan sweep's reference list, and the DSAR runbook.

## Measured: the flag off changes nothing for current users

`next build` (Turbopack; `--webpack` fails on the Google font loader here), `SNB_BUILD_ID=measure`, flags unset, against plain `origin/dev` (1006a58) built the same way, 3 Dec 2026:

- `check:sw`: 28 precached assets on both. 60 chunk files on both. The shell pages are the same size: `/me` 19,429 B, `/` 13,705 B, `/sign-in` 18,680 B, `/today` 19,717 B.
- Total JS in `static/chunks` is 5,630 B larger (2,503,268 against 2,497,638), in route chunks the shell does not precache.
- Re-measured on 7 Dec 2026 after the review fixes and the hold limit, against `1006a58`, both from `git archive` copies at equal-length paths: still 28 precached assets, 60 chunk files, and the same four shell pages byte for byte (`/me` 19,429, `/` 13,705, `/sign-in` 18,680, `/today` 19,717). Total JS in `static/chunks` is 6,236 B larger (2,503,874 against 2,497,638).
- Flag on (`NEXT_PUBLIC_CONSENT_FLOW=on`, `NEXT_PUBLIC_LEGAL_PAGES=on`): builds, and `/api/consent/delete-held` is in the route table. `check:sw` is ok with `SNB_BUILD_ID=measure-id-3` (34 assets) and fails with `measure` and `m2` on the same code: the worker's URL extraction cut a chunk path in two at an RSC push boundary (`/_next/static/chunks/0hn` for `0hnofb603-zi9.js`). That is the latent bug in `assetsIn` in `public/sw.js` already recorded in docs/marketing-page.md, not something B1 does. It will surface on some build the day the flag goes on, so run `npm run check:sw` on the real flag-on production build before releasing it, and fix `assetsIn` in its own change first.

Getting there took three changes worth knowing about, because the first version added two precached assets to every shell page: the browser gate is a decorator on the row writer, not code in `write.ts` (which B1 does not touch); the refusal class lives in an import-free module (`lib/legal/health-gate-error.ts`) because the offline runner imports it; and every `import()` of the gate sits inside a branch the bundler folds on the flag (`health-gate-client.ts`, `browser-writer.ts`). A future change that puts one outside will show up as a changed asset count in `check:sw`.

## Turning it on (runbook, in this order)

0. Joey tells Ruairi in writing what step 4 does to his view and when. The sync hides existing data from him with no other notice.
1. `npm run appwrite:setup -- --dry-run`, then `npm run appwrite:setup` (adds v30 only).
2. `npm run appwrite:probe` and `npm run appwrite:audit`. The probe checks the premise: a re-stamp takes a weigh-in out of a coach's reach.
3. Deploy the Functions with the gate named at deploy time (`buildFunctions` in `appwrite/functions/index.ts`). Run `HEALTH_CONSENT_GATE=on npm run appwrite:functions`: only then do the specs gain the file-upload and set/session-delete events, the file scopes (`files.read`, `files.write`) and the `HEALTH_CONSENT_GATE` variable. With it unset the specs are what they were before B1, so deploying the Functions without the gate costs no extra executions and widens no scope. `HEALTH_CONSENT_GATE=off` writes the variable as off and adds nothing else, which is how a gate is switched off again.
3a. Schedule `npm run health:prune -- --yes` daily on atlas (the 90-day hold limit). It is not scheduled yet. Dry run first.
4. Take a backup (`npm run appwrite:backup`), then `npm run health:sync` (dry run) and `npm run health:sync -- --yes`. This hides the stored health data of every account that does not hold the consent. Every live account is one of those until its owner opts in, so Ruairi stops seeing the three live accounts' bodyweight, notes and clips at this step. That is the point of B1, and it is worth telling him first.
5. Build with `NEXT_PUBLIC_CONSENT_FLOW=on`, run `E2E_BASE_URL=... npm run e2e:health-gate` and `npm run e2e:consent`.
6. Set `NEXT_PUBLIC_CONSENT_FLOW=on` on the Vercel project and redeploy. Setting any flag is Joey's call.

Rollback: set `HEALTH_CONSENT_GATE=off` and unset the flag. Data that was held stays held until `npm run health:sync -- --yes` is run after the athlete's consent is granted; with the gate off and the flag unset, nothing restores it by itself. Run it per athlete with `--user`.

## Limits

- **Window.** A write that skips the browser is visible to a coach until the Function runs, usually under a second. A coach subscribed to realtime could see it in that window. Not closable without moving athlete writes behind a server route, which would change the offline queue.
- **Function failures fail open** and are only noticed in the Function log and by the audit. `npm run health:sync` is the reconcile.
- **Chunked uploads.** [Unverified] whether Appwrite fires the file-create event once per file or once per chunk, and whether a half-uploaded file is stamped. `e2e:health-gate` settles it.
- **Realtime and caches.** A coach's open Athlete View keeps what it loaded until it refetches.
- **Offline.** An athlete offline with unknown consent sees the fields open. The write is trimmed when it flushes and the note is parked on the device (see "Notes typed while consent is off").
- **A bypassing write to a set that already has a hold** is held under a second hold, not dropped and not left visible.
- **Coaches' own copies.** Whatever a coach saw before the withdrawal (a screenshot, their own notes, an export) is theirs and out of reach. The policy and the switch copy say so.

## Decided and open (Joey)

Decided on 3 Dec 2026:

- **Hold duration:** 90 days after withdrawal, then deleted; the athlete can delete sooner ("The hold limit").
- **"Not shared" marker for the coach:** no. A coach seeing "no bodyweight" cannot tell never-logged from withheld.
- **Athletes see their own held notes and clips in the app:** no. They are in the export.
- **`npm run health:sync -- --yes` the moment the flag goes on:** yes. Ruairi stops seeing the live accounts' bodyweight, notes and clips at that step.
- **The lost-clip case** (a clip whose attach was queued across a withdrawal is dropped and its file deleted): accepted.

**Open:**

1. **Gate the sick-day note, the call-in and comments on a clip too?** Not decided. They stay ungated exactly as before B1, and the Privacy Policy and the Privacy switch copy say so plainly (they still reach the coach after withdrawal). Mr. Mackey's view is that the free text is arguably health data and suggests gating the text but keeping the call-in event. Joey to decide before the flag goes on.
2. **Schedule `health:prune`** on atlas (step 3a). Until then the 90 days is not enforced.
   **Fix `assetsIn` in `public/sw.js`** (a URL cut at an RSC push boundary fails the worker's install, flag on or off), and run `check:sw` on the real production build.
3. **Tell Ruairi in writing** before step 4.
4. **Run the live checks.** `npm run appwrite:probe` and `npm run e2e:health-gate` have not been run (they need Joey's approval to touch the live instance). Everything above is proven against in-memory fakes only; the permission re-stamp, the Function reading consent and file-event granularity are unverified live.
5. **Solicitor.** The policy's health wording, the lawful basis for holding withdrawn data for 90 days, "readable only by you" for a service whose operator can reach all data, and the 30-day backup tail after deletion.
