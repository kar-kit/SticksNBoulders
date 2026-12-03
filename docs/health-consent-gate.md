# Health-consent gate (B1)

Behind `NEXT_PUBLIC_CONSENT_FLOW` in the app and `HEALTH_CONSENT_GATE` in the Appwrite Functions. With either unset, which is how production runs, nothing on this page exists for anyone: every write, read and push is what it was before B1. Schema v30 adds one table and is **not applied** by this change.

## Joey's rule

Bodyweight, session notes and video are stored and shown to the coach only while the athlete holds a current `health` consent (`docs/consent.md`). Withdrawing stops those three features and hides what is already stored from the coach. It deletes nothing. Source: the legal council's finding B1 (`lens-1-compliance.md`, 29 Nov 2026): the Privacy Policy rests health data on explicit consent that the product did not honour.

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

While off: the Bodyweight screen shows its history (the rows are still the athlete's) and a card instead of the entry field; the note fields on a set and a session are replaced by one line; the camera button is disabled; the coach's clip ask does not pop up. Each line says what is off, why (turned off, never agreed, or the wording changed), that nothing is deleted, and where to turn it on. Notes and clips held back are not shown in the app until consent returns; they stay in `health_holds` and in the data export.

## The sync (`appwrite/documents/health-sync.ts`)

Runs behind `POST /api/consent` whenever a `health` row is written, and as `POST /api/consent/sync`. The direction comes from the consent table, never from the caller. Idempotent, ordered so that a crash leaves a value in two places rather than none (hold before clear, restore before drop), budgeted per request (60 rows) with `complete: false` telling the browser to call again. Me shows "Updating what your coach can see", then "Done", or says plainly that it has not finished.

On re-grant everything goes back. A hold is never dropped while its row carries a different value: it is kept and counted (`kept`) for a person to look at. A hold whose set was deleted while held is dropped, and its clip is left for the orphan sweep, which checks a fresh backup first.

## In-flight uploads

- Not started while consent is off: nothing is remembered or sent, the athlete sees why.
- Mid-upload when consent is turned off on this device: the upload stops, the partial file is deleted from the server, the clip stays in the phone's upload store (not counted as an attempt), and it resumes if consent returns.
- Finished while consent was going: not attached, the file is deleted, the clip stays on the phone.
- A queued attach that runs after the withdrawal: dropped, and the file deleted. [Inference] This is the one place a clip is lost: it never reached a set, and the window is the gap between the upload ending and the attach landing.

## DSAR and export

`health_holds` is in the DSAR scope: exported to the athlete with the rest of their rows, erased with them (`scripts/dsar/scope.ts`). A withheld clip is stamped to the athlete alone, which `fileBelongsTo` accepts, so `dsar:export` still finds and exports it. The in-app CSV export reads sets, so held notes are absent from it while consent is off. The orphan sweep counts `health_holds` as a reference, or it would delete every held clip. A future 90-day video prune must do the same (CODE-11).

## Schema v30 (not applied)

One table, `health_holds`, appended after `access_codes`, additive. Row id is the source row's id. Columns: `athlete_id`, `source_table` (sets or sessions), `source_id`, `notes`, `video_file_id`, `video_poster_id`, `video_proxy_id`, `held_at`; indexes `idx_athlete`, unique `idx_source`. Stamp: `read("user:<athlete>")` only. Server-only, like `consents`. Registered in: schema index and `schema.test.ts`, `policy.ts` (`POLICIES`, `SERVER_ONLY_TABLES`), `provenance.ts` (`expectedStamp`), audit rules and audit script, the permission probe, DSAR scope, fixtures and erase tests, the orphan sweep's reference list, and the DSAR runbook.

## Measured: the flag off changes nothing for current users

`next build` (Turbopack; `--webpack` fails on the Google font loader here), `SNB_BUILD_ID=measure`, flags unset, against plain `origin/dev` (1006a58) built the same way, 3 Dec 2026:

- `check:sw`: 28 precached assets on both. 60 chunk files on both. The shell pages are the same size: `/me` 19,429 B, `/` 13,705 B, `/sign-in` 18,680 B, `/today` 19,717 B.
- Total JS in `static/chunks` is 5,630 B larger (2,503,268 against 2,497,638), in route chunks the shell does not precache.
- Flag on (`NEXT_PUBLIC_CONSENT_FLOW=on`, `NEXT_PUBLIC_LEGAL_PAGES=on`): builds, `check:sw` ok with 31 assets.

Getting there took three changes worth knowing about, because the first version added two precached assets to every shell page: the browser gate is a decorator on the row writer, not code in `write.ts` (which B1 does not touch); the refusal class lives in an import-free module (`lib/legal/health-gate-error.ts`) because the offline runner imports it; and every `import()` of the gate sits inside a branch the bundler folds on the flag (`health-gate-client.ts`, `browser-writer.ts`). A future change that puts one outside will show up as a changed asset count in `check:sw`.

## Turning it on (runbook, in this order)

1. `npm run appwrite:setup -- --dry-run`, then `npm run appwrite:setup` (adds v30 only).
2. `npm run appwrite:probe` and `npm run appwrite:audit`. The probe checks the premise: a re-stamp takes a weigh-in out of a coach's reach.
3. Deploy the Functions: `npm run appwrite:functions`. They deploy with `HEALTH_CONSENT_GATE=off`. Then set it to `on` in the console for `validate-row` and `notify`.
4. Take a backup (`npm run appwrite:backup`), then `npm run health:sync` (dry run) and `npm run health:sync -- --yes`. This hides the stored health data of every account that does not hold the consent. Every live account is one of those until its owner opts in, so Ruairi stops seeing the three live accounts' bodyweight, notes and clips at this step. That is the point of B1, and it is worth telling him first.
5. Build with `NEXT_PUBLIC_CONSENT_FLOW=on`, run `E2E_BASE_URL=... npm run e2e:health-gate` and `npm run e2e:consent`.
6. Set `NEXT_PUBLIC_CONSENT_FLOW=on` on the Vercel project and redeploy. Setting any flag is Joey's call.

Rollback: set `HEALTH_CONSENT_GATE=off` and unset the flag. Data that was held stays held until `npm run health:sync -- --yes` is run after the athlete's consent is granted; with the gate off and the flag unset, nothing restores it by itself. Run it per athlete with `--user`.

## Limits

- **Window.** A write that skips the browser is visible to a coach until the Function runs, usually under a second. A coach subscribed to realtime could see it in that window. Not closable without moving athlete writes behind a server route, which would change the offline queue.
- **Function failures fail open** and are only noticed in the Function log and by the audit. `npm run health:sync` is the reconcile.
- **Chunked uploads.** [Unverified] whether Appwrite fires the file-create event once per file or once per chunk, and whether a half-uploaded file is stamped. `e2e:health-gate` settles it.
- **Realtime and caches.** A coach's open Athlete View keeps what it loaded until it refetches.
- **Offline.** An athlete offline with unknown consent sees the fields open. The write is trimmed when it flushes.
- **A bypassing write to a set that already has a hold** is dropped, and the older held value stands.

## Decisions for Joey

1. Gate the sick-day note and the call-in as well (a fourth feature)? Default here: no.
2. Show the coach a "not shared" marker where bodyweight, notes and video would be? Needs a second table. Default: no.
3. Should an athlete still see their own held notes and clips in the app while consent is off? Default: no, they are in the export.
4. Run `npm run health:sync -- --yes` at the moment the flag goes on, hiding the three live accounts' data from Ruairi at once? Default: yes.
5. Accept the one lost-clip case under "In-flight uploads"? Default: yes.
