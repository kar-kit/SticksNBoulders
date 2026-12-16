# Resumable background upload

_Order 31. Phase 3. Source: **Inferred**. P1 Must._

> "Gym wifi drops. Compress client side before upload from day one, because
> video is the variable cost that sets the price floor."

The ticket has two halves. One is built. The other is a recommendation not to
build it yet, and the ticket's own metadata is why.

## Resume: built

The `[Unverified]` on this ticket — *does Appwrite resume after a dropped
connection or restart?* — was closed during Order 29. **It resumes at the
protocol level; the SDK does not use it.** `Client.chunkedUpload` always starts
at chunk 0, accepts no existing upload id, and never asks the server what it
already holds. So a drop on gym wifi costs the whole file.

This module hand-rolls the upload instead. Four facts make that safe, all
verified against the live instance rather than assumed:

| | |
| --- | --- |
| The upload id **is** the file id we choose | a half-finished upload is addressable from state we already hold, including after a reload |
| A **user session** can read `chunksUploaded` on an incomplete file | the client discovers its own resume point; no server route needed |
| Re-sending a chunk the server has is **idempotent** | the count does not double-count, so a response lost in flight is harmless |
| Out-of-order chunks **do** assemble correctly | so parallelism is possible — and still rejected, see below |

### Why it uploads sequentially

Appwrite reports progress as `chunksUploaded` — a **count**, not a map of which
ranges landed. Sequential upload makes that number mean *"chunks 0…n−1 are in"*,
which is a resume point. The SDK's concurrency of 8 would make the same number
mean *"some four of these landed"*, which is not.

Out-of-order chunks assemble fine, so parallel would work — it just would not be
resumable. On gym wifi, resumable beats fast.

### Surviving a reload

The blob is kept in IndexedDB, not just a reference. A `File` from an `<input>`
is gone the moment the page reloads, so an upload that could not survive that
would only survive the failures that were never going to lose it anyway.

It's a **separate database** from the offline write queue. That one holds small
rows, is read on every render, and must stay fast; mixing a 40MB blob into it is
how the log screen gets slow on a phone.

The entry is written **before the first byte moves**. An upload the app does not
know about cannot be resumed, and the gap between starting and recording is
exactly when a phone gets locked.

`resumeInterruptedUploads()` runs from the same effect that flushes the offline
queue — the moment the app learns who it is writing as, and the moment anything
left over from a dead battery starts moving. Deliberately silent: the athlete
already saw the set logged, and a clip finishing in the background is not news.

A clip is never deleted for being slow, and never for the number of app starts.
Opening the app five times between sets is normal, so the old rule (the fifth
failed start deleted the clip) is gone. There are now two rules, in
`lib/video/park.ts`, and the order matters: park first, then the cap.

**Park (`PARK_AFTER_DAYS = 14`).** A clip waiting longer than that is parked:
`resumeInterruptedUploads()` marks it (`parkedAt`), stops retrying it, and leaves
the blob in IndexedDB. Nothing deletes a parked clip except the athlete, through
`removeParkedUpload`. The retention period itself is still to be set (open
question for Mr. Mackey: how long a health-adjacent video may sit on a phone).

**Cap (`MAX_ATTEMPTS = 100`).** The athlete sees the "clips waiting" prompt before
anything is removed, so the cap works in two steps:

- A clip that has **never been parked** is **parked** when it reaches 100 counted
  failed passes. The file stays, and the prompt lists it.
- A clip that **has been parked** (`parkedAt`, or `unparkedAt` after the athlete
  chose Try again) **and that the athlete has been shown the waiting popup for**
  (`promptedAt`) is **deleted** from the phone when it reaches 100 counted failed
  passes, with a notice (below). In practice: a clip the athlete saw, retried,
  and that reached the cap again.
- **Until `promptedAt` is set the cap never deletes.** It only keeps the clip
  parked, however many times it is reached. The popup calls
  `markParkedPrompted(athleteId, fileIds)` when it is shown; that records
  `promptedAt` on the athlete's parked clips among those ids. `promptedAt`
  survives retry-now: the athlete has seen the clip.
- **Retry-now restarts the count at 0**, so every cycle ends: after the next 100
  counted failures the cap deletes it, and retry-now cannot loop for ever. (An
  age park also restarts the 14 days from the retry, as before.)
- Park by age is checked before the cap. A clip held for health consent is never
  parked or deleted by the cap.

An attempt is ONE FULL PASS through the upload that ended in a failure pointing at
the file or the server, counted when the pass ends. It does not count when the
pass:

- was killed before it ended (a locked phone, iOS suspending the PWA, a closed
  tab): nothing ended, so nothing is counted;
- ended for lack of a session (`authExpired`);
- ended while the phone was offline (`navigator.onLine === false`, or the
  transport's `"Offline"` result, matched by message until PR C's transport
  returns a typed marker);
- confirmed new chunks with the server (`uploadedCount` above `chunksConfirmed`),
  because a clip that is moving is not broken;
- was held for health consent: those passes never start.

Counting at the end of a pass makes the cap independent of how often passes run.
PR C's chunk retries are inside one pass; the foreground and `online` resumes of
PR D start more passes but cannot make a moving clip count, and a phone with no
signal cannot burn the cap. Parked clips are not retried, so their count stops.
In practice, with one pass per app open, a broken clip is parked by age at 14 days
long before 100 counted failures, so the cap bites mainly when passes are frequent
(PR D) or after a retry.

**The prompt** shows on every app open until the clip is sent or removed, and the
UI holds it while a session is in progress. `parkedUploadsForPrompt` is the data;
the UI slice owns when it appears.

**The deletion notice** (`deletion-notices.ts`) is written BEFORE the clip is
deleted, and the clip is only deleted if the notice was stored (`true`). It holds
the athlete id, the set id (with the athlete id, all the attach flow needs to add
a clip to that set again), an optional `setLabel` (exercise name and set number,
if the caller passed it to `attachClipToSet`), `clipStartedAt` (null for an old
entry), `deletedAt`, `reason` (`"max-attempts"`, a union so other deletes can use
it later), and `acknowledged`. Never the video, file name, type, size or a token.
It lives in its own database, `snb-video-notices`, version 1: a key prefix in the
pending store would show notice rows to every reader of `getAll` (including the
resume loop), and a second store in `snb-video` needs a version bump that runs
against the database holding the blobs and is blocked by an older tab. The cost
is no single transaction across the two databases. Writing the notice first,
keyed by file id and only if absent, makes a crash between the two harmless: the
clip is still there, and the next pass deletes it without a second notice. Like
the pending store it can be evicted under storage pressure. Acknowledged notices
are removed after `NOTICE_PRUNE_AFTER_DAYS` (7); unacknowledged ones never expire.

The pieces a card will call, none of them wired to any UI yet:

- `parkedUploads()` (`pending-store.ts`) lists parked clips, and `isParked(entry)`
  reads one entry. Filter on `athleteId`, as the other readers do.
- `parkedUploadsForPrompt(athleteId)`, `markParkedPrompted(athleteId, fileIds)`
  and `markParkedPromptShown(athleteId)` (`parked-prompt.ts`) are for the popup on
  app open (`markParkedPrompted` when it is shown, which gates the cap's delete;
  `markParkedPromptShown` is the "Later" snooze): the athlete's parked clips
  as a projection (set id, label, times, size; no blob), and an in-memory snooze
  per athlete for "Later". Call the first after `resumeInterruptedUploads` has
  settled, because that pass parks a clip that has just passed the limit. The
  snooze resets on a cold start only, so once PR D adds foreground resume it will
  outlast an unlock.
- `pendingDeletionNotices(athleteId)` and `acknowledgeDeletionNotice(athleteId, id)`
  (`deletion-notices.ts`) are for the "this clip was deleted" card.
- `retryParkedUpload(athleteId, fileId)` un-parks a clip. It does not upload by
  itself; the card then calls `resumeInterruptedUploads(athleteId)`. The age clock
  restarts from the retry (`unparkedAt`), so the clip gets a full 14 days again.
  `startedAt` stays the recording time.
- `removeParkedUpload(athleteId, fileId)` deletes the phone copy of a parked clip.
  It is the only way a parked clip goes, and it refuses a clip that is not parked.

Age is counted from `startedAt`. An entry with no usable `startedAt` (written by
an older build, or damaged) is never parked on missing data: its clock starts the
first time it is seen. A clip held for health consent is not aged while the
consent is off: each app start moves its age clock to now (`heldAt`, the only
write), so one held for a month is retried, not parked, when consent returns. A
clip held for consent is never deleted by the cap. A clip removed with
`removeParkedUpload` leaves any partly uploaded file on the server; the orphan
sweep keeps in-flight uploads on purpose, so that cleanup is an open item. A
permanent rejection (a 4xx such as wrong type or too large) still drops
immediately and silently, because retrying a refusal is a loop, not resilience;
that path and the second 401 of the circle-team case are the remaining silent
deletes, in the transport's hands, and can reuse the notice later.

An expired session is **not** a refusal. The JWT is minted once per attempt and
lasts 15 minutes, so a long upload on gym wifi can outlive it. On a 401 the
transport mints one fresh JWT and resends the refused chunk. If no JWT can be
minted (signed out), the clip stays in IndexedDB and the camera shows "Video
pending". If the fresh JWT is refused as well, the 401 was never about the
session -- an athlete with no circle team gets a 401 about permissions on the
first chunk (`e2e:video` asserts it) -- so it is a permanent refusal and the
clip is dropped like any other. A 401 on a later chunk, after a refresh already
worked, is kept as pending without a second mint. Signing back in re-runs `resumeInterruptedUploads()`, which
carries on from the chunk the server last confirmed. A sign-in failure does not
count as an attempt, so the attempt count stays a record of tries against the
file. 408
and 429 are retried as well, matching the offline queue's `classify`.

### Retry inside the attempt

A failed chunk is retried within the same attempt, so a blip on gym wifi costs
one chunk and a short wait instead of the attempt. The set is network errors,
408, 429 and 5xx; any other 4xx stays permanent. The wait is full-jitter
exponential backoff, random between 0 and min(30 s, 1 s x 2^n), with at most
six tries and about five minutes per chunk (`RETRY` in `resumable-upload.ts`;
the backoff is the pure `backoffDelayMs`, and the clock, random source, sleep
and online state are injected through `deps` so the tests run on fake time).

- **Offline.** While `navigator.onLine` is false the upload waits for the
  browser's `online` event instead of sending. A failure that happened while
  offline does not spend one of the six tries. The wait is bounded by what is
  left of the chunk's five minutes; if the network does not return, the
  attempt ends as retryable ("Offline") and the clip stays pending.
- **Re-sync.** Before each retry the upload asks `uploadedSoFar`. If the server
  already holds the chunk (the bytes landed, the reply did not), it carries on
  from the next one. A failed lookup reads as 0, so the count never moves
  backwards on a re-sync.
- **Token age.** The JWT is replaced by age, ten minutes, before any try
  (retries included), rather than waiting for a 401. This does not use up the
  one reactive refresh below.
- **401 is unchanged.** It is never backed off. One refresh per attempt; a 401
  straight after that refresh still means no circle team and drops the clip,
  even if a 5xx and a backoff came between the two 401s; a 401 on a later
  chunk after a refresh worked is kept as pending.
- **Stopping.** Every wait ends at once when the caller's signal aborts, so the
  health-consent stop on Me is not held up by a retry.

Not changed here: resuming on foreground or `online` (a later piece), and the
five-open limit in `upload.ts`.

**[SME to confirm]** — resume-after-reload assumes the blob is still in
IndexedDB. Browsers evict under storage pressure, and a phone that is nearly
full may drop it. Worth knowing whether athletes' phones routinely run near
capacity before relying on this for a long session.

## Proved against the instance, not asserted

`npm run e2e:video` drives the real `uploadResumable` against the live server
with an 11.7MB file — two and a half chunks, deliberately not a round number, so
the short final range is exercised. It interrupts the upload the moment the
first chunk is confirmed, resumes, and then compares a SHA-256 of what came back
against what went up.

Unit tests cannot catch the failure that actually matters here. A `content-range`
built from the slice rather than the whole file assembles into a corrupt clip
**and still reports success** — every chunk 200s, `chunksUploaded` reaches the
total, and the coach opens a broken video weeks later. Only the hash catches it.

What the run establishes:

- The clip that comes back is byte-for-byte the clip that went up, across a
  resume boundary.
- A JWT is accepted for a chunked **write**. The earlier probe only proved reads.
- Resume sends two chunks of three, not three of three. A resume that re-sent
  everything would pass a hash check and still be worthless on gym wifi.
- One JWT is minted per upload attempt, not per chunk. A 150MB clip is 30
  chunks; minting one each would be 30 avoidable round trips before any bytes
  move, on precisely the connection this module exists to tolerate.

### The circle dependency

An athlete who is not a member of their own circle team **cannot upload at all**.
A clip is stamped `read("team:circle_<id>")`, and Appwrite only permits a caller
to stamp roles it actually holds. The symptom is a 401 on the first chunk with a
message about permissions, which reads like an auth bug and is not one —
onboarding calls `/api/circle`, and `ensureCircle` is idempotent, so the repair
is to call it again. The e2e asserts this failure rather than leaving it to be
rediscovered at 2am.

## Compression: recommended against, for now

Order 31 is **`Inferred`** — nobody asked for it. CLAUDE.md is explicit that
Inferred items are proposals and *"if one is awkward to build, say so rather
than grinding it out."* This one is awkward.

**Browser-side video compression on an iPhone is a bigger piece of work than the
one-line note suggests.** `ffmpeg.wasm` is a ~25MB bundle against a 2.5s
interactive budget that the build plan calls a non-negotiable. WebCodecs
`VideoEncoder` is the alternative and its iOS Safari support is partial — the
kind that works in testing and fails on someone's phone mid-session, which is
the worst way to discover it.

[Fact] The December beta has 5 athletes (Ruairi form answer, 6 Oct 2026). That
is an input for sizing, not a sizing: this doc makes no capacity claim from it.

**Nothing is currently blocked by its absence.** The stated reason is cost
economics for the Cloud migration in January, not the beta. As of 15 Sep 2026
uploads land on the TrueNAS box with 941GB free and a 200MB per-file ceiling, so
a real clip fits with room to spare.

**If it becomes necessary, capture is probably cheaper than transcoding.**
Recording in-app through `MediaRecorder` at a chosen bitrate avoids re-encoding
entirely — the phone never produces the large file in the first place. It costs
an in-app camera UI instead of the system one, which is a product decision for
Joey rather than a technical one.

## Files

| File | What it holds |
| --- | --- |
| `lib/video/chunks.ts` | Pure chunk arithmetic: ranges, resume point, progress |
| `lib/video/resumable-upload.ts` | The hand-rolled transport |
| `lib/video/pending-store.ts` | Interrupted uploads, blob included, in IndexedDB |
| `lib/video/upload.ts` | `attachClipToSet`, `resumeInterruptedUploads` |
| `scripts/e2e-video.mts` | Proves the above against the live instance |
