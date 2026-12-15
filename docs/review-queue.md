# Coach Review Queue

Order 32. The screen that replaces WhatsApp: every clip waiting across every
athlete, with the context a coach currently types by hand, cleared without
switching apps.

The metric the blueprint sets is **time to clear the queue**, and most of what
follows is downstream of it.

## What the queue is

Sets that have a clip on them, **minus** the ones this coach has already
cleared. Two tables, because Appwrite has no joins — so the subtraction happens
in memory, in `lib/review/queue.ts`.

- `Query.isNotNull("video_file_id")` composes with an `equal()` IN filter over
  the coach's athletes. Verified against the instance before designing around
  it; had it not worked, the queue would have needed a denormalised `has_video`
  column and a backfill.
- **Never a cardio set (F23).** Nothing films cardio in this version -- the
  Log has no camera on a cardio block and the write helper stores no clip on a
  cardio set -- and `toClip` drops a cardio row with a file anyway, so the
  queue and the athlete's Clips gallery only ever hold lifts.
- **Oldest first.** A clip filmed on Tuesday is the one the athlete is still
  wondering about. Ties break on id, so a queue does not reshuffle between
  renders and lose the coach's place.
- The coach reads through the circle team, exactly like every other read in the
  product. There is no branch for who is asking, and a revoked athlete's clips
  stop coming back the moment the link ends. The screen treats that as a state,
  not a failure: see "When a link ends" in `docs/coach-links.md`.

The in-memory filter is the first thing that stops scaling, and it is chosen
rather than missed. At beta scale — one coach, a handful of athletes — it is one
round trip each. Past a few thousand cleared clips the fix is a
`last_reviewed_at` watermark per athlete rather than a growing set of ids.

## `set_reviews`

One row per coach per clip. Per coach on purpose: Ruairi and Louis both coach at
Uxbridge, and one of them clearing a clip must not clear it for the other.

The row is stamped `read("team:circle_<athleteId>")` plus update and delete for
the coach. **Not** `read("user:<athleteId>")`, which is the spelling that looks
obvious and is the one Appwrite refuses — a caller may only stamp roles it holds
itself. Order 17 learned that the expensive way; this is the first thing in the
product a coach writes from their own session, so it is the first time the rule
applies to them rather than to the athlete.

Client-writable, where `reference_maxes` is server-only. This section used to
say the forgery that forced reference maxes onto the server does not bite
here, because a stranger can only stamp roles they hold. That was wrong:
`users` is a role everyone holds, so a row naming the real coach stamped
`read("users")` *is* readable by the coach, and the audit showed it clearing a
clip from the queue (docs/permission-audit.md, 27 Sep 2026). What makes it
safe now is that `fetchReviewedSetIds` only trusts a review carrying
`update("user:<coach_id>")`, which only that coach can stamp, and the
`validate-row` Function deletes anything that lacks it.

The id is `<coachId>_<setId>` rather than random, so clearing the same clip
twice — a double tap, a replayed request — is one row and not a duplicate.

### A replaced clip comes back (F15, schema v18)

The athlete can replace a clip (the Log's Replace, or the Clips gallery's), and
a review keyed on coach + set used to keep the new take cleared. Since v18 the
review row carries `video_file_id`: the set's clip as the coach watched it.

- **A review counts only for the clip it names.** `stillReviewed`
  (`lib/review/queue.ts`) is the one place that decides, and every reader goes
  through it: the queue, the Review badge, the Roster's "videos waiting",
  Athlete View's reviewed/waiting, and the Program Editor's context. The
  fetcher (`fetchReviews`) returns set id → file id, not a set of ids, so
  handing it to anything that expects the old `ReadonlySet<string>` does not
  compile. A direct `reviews.has(clip.id)` still would, and would ignore the
  clip: always go through `stillReviewed`.
- **Replace mints a new file id** (`ID.unique()` in `lib/video/upload.ts`), so
  the set's `video_file_id` changes and the old review stops matching. Realtime
  already fires on set updates, so the clip reappears live.
- **Clearing it again meets the old row** at the same derived id. The 409 is
  answered with an update of `video_file_id` and `reviewed_at` only, with no
  permissions argument, so the coach's original stamp is untouched and
  `validate-row` passes. Any other refusal still throws.
- **Pre-v18 reviews name no clip and stay valid** for whatever the set carries,
  so deploying v18 refills nobody's queue. The cost: a clip cleared before v18
  does not come back when replaced. `npm run reviews:clips` closes that: a dry
  run by default, `-- --yes` stamps each such review with its set's clip, or
  deletes it (back to the queue) when the clip file is newer than the review,
  i.e. replaced after it was cleared. Both times are Appwrite's `$createdAt`.
- **The orphan sweep ignores the column.** After a replace it names the old
  file on purpose; `NON_OWNING_FILE_COLUMNS` in `appwrite/backup/orphans.ts`
  keeps it from holding that file alive.
- **Audit.** `set_reviews` update stays coach-only; the audit's hijack attempt
  now tries to re-point `video_file_id`, and the coach's own update goes
  through `markSetReviewed`'s 409 path.

## Playing the clip

This is the part with no shortcut. A `<video>` element cannot send a header, and
clips are stamped to the athlete's circle rather than to `users`. Three things
were tried against the live instance:

| Approach | Result |
| --- | --- |
| Appwrite file URL, no auth | **404** |
| `x-appwrite-jwt` header | 200 — but `<video>` cannot send it |
| `?jwt=` query parameter | **404** — not supported |
| Appwrite session cookie | 200 — and a trap |

The cookie works at Appwrite's end and will not help: the app and Appwrite are
different origins, so a browser treats it as third-party and will not send it
from localhost at all, never mind under Safari's ITP or Chrome's third-party
cookie removal.

So clips are served through this app's own origin, behind a **signed ticket**.

### The ticket carries identity, not authority

`POST /api/clip` takes a batch of file ids and returns a URL for each, signed
with `VIDEO_TICKET_SECRET` and valid for five minutes. It checks the caller is
signed in and nothing else.

`VIDEO_TICKET_SECRET` is required at runtime: a production start refuses to boot
without it (32+ characters; `openssl rand -base64 48` makes one), because the
alternative is a server that runs and fails every playback with a screen that
only says the clip "could not be loaded". `next dev` warns once and carries on;
`next build` needs no secret.

That is not an omission. `GET /api/clip/[fileId]` mints a fresh JWT **for the
ticket's user** and asks Appwrite as them, so the access decision is Appwrite's
own. Consequences:

- There is no permission logic in the media route to get wrong. CLAUDE.md calls
  a missed permission path sev-1, and the way to never miss one is not to have
  one.
- **Revocation is honoured mid-scrub.** A coach holding a valid, unexpired
  ticket who is unlinked mid-session stops being able to play — their next range
  request 404s, because they have left the circle team. That is Order 16.6
  item 3 arrived at for free rather than built.
- A ticket for a clip the holder cannot read is a perfectly valid ticket that
  fetches nothing. `npm run e2e:clip` asserts exactly that for a stranger.

The ticket is bound to one file, so swapping the id in a URL opens nothing.

The stream route checks the ticket on every request, and every seek, frame step
or loop past the buffer is a new Range request on the same URL. So a clip left
open past five minutes, or opened from a batch minted earlier, fails on its next
request. `ClipPlayer` handles that: on a video error it asks for one fresh URL
for that clip and resumes at the same time. A fresh URL that also fails before
loading is treated as real (access withdrawn, file still uploading).

A missing secret is logged by both `/api/clip` routes as
`clip: VIDEO_TICKET_SECRET is not configured` and answered with a 500.

### A queue longer than one request

`POST /api/clip` refuses more than `MAX_FILES` (60, in `lib/video/clip-limits.ts`)
ids with a 400 for the whole request. The queue used to send every unreviewed
clip in one, swallowed the error, and showed "Loading the clip…" forever, so a
coach at 61 clips had no playback at all. [Inference] Five athletes at about 112
clips a week puts a normal Sunday past that; the 112 is a capacity model's
figure, not a measured one.

`lib/review/clip-url-batches.ts` slices the ids into batches of at most
`MAX_FILES` and sends them together. Each batch is merged into the queue as it
lands, so the first 60 (the clips the coach plays first) never wait on the rest.
A failed batch is not swallowed: the screen says how many clips could not be
prepared, offers **Try again**, and the player for an affected clip says so
instead of loading forever. Batches that landed are untouched, and the clips in
a failed batch can still be cleared. Realtime is unchanged; a new clip changes
the queue, which re-mints every batch.

[Unverified] Every queue change re-mints all batches, one `createJWT` each, so
a long queue now costs two or three per clear rather than one. Whether Appwrite
rate-limits `createJWT` tightly enough to matter at 100+ clips is not checked;
reading Appwrite's limits for that endpoint would settle it.

### Two things that only show up under a proxy

**Range requests.** Forwarded in both directions, because the blueprint wants
frame-stepping at 0.25x, which is seeking, which is ranges. Appwrite answers
206 with `accept-ranges: bytes`, and the proxy passes `Content-Range` back.

**Compression.** Appwrite gzips its file responses. `fetch` transparently
decompresses the body, so the upstream `content-length` describes the compressed
bytes while the body holds the decompressed ones — forwarding it truncated a
40,000-byte clip to 498 and reported **200 OK**. Found by hashing what came out
of the proxy rather than by reading the code.

Fixed twice over: the upstream request asks for `accept-encoding: identity`
(video is already compressed; gzip here costs only correctness), and
`content-length` is dropped if a response arrives encoded anyway.

The body is passed through unbuffered. Reading a 150MB clip into memory to hand
it on would pass every test and fall over on the first real one.

`Content-Type` is forwarded as Appwrite reports it, under `X-Content-Type-Options:
nosniff`. For a real clip that is the stored mime type and correct. If it ever
is not, the browser refuses to decode rather than guessing, and the coach gets
the player's failure line. That line names no cause: a browser reports a 404 on
the clip URL as `MEDIA_ERR_SRC_NOT_SUPPORTED` (code 4), the same as a codec it
cannot decode, so a mislabelled type, a withdrawn link and an HEVC original all
look alike to the page. Only `MEDIA_ERR_NETWORK` (code 2) says "Couldn't load
this clip. Try again."; everything else says "This clip didn't play. Try again.",
both with Retry (`lib/video/clip-failure.ts`). Check the response headers before
assuming anything about the athlete's access.

## Clearing

**Reviewed — next**, or Enter. Skip is the blueprint's own action for clips that
are simply fine, and in Order 32 it was the only one: "Comment & next" needed
Order 33's comment table. That has since landed (`docs/comments.md`): the
screen now has both exits, and both clear the clip. Order 32 shipped the honest
half of the loop, a coach could watch everything and mark it seen, and
saying something about one arrived next.

Advance is decided against the queue **before** the clip leaves it. The other
way round shows the coach the clip they just cleared when they clear the last
one. Clearing the last clip falls back to the previous rather than snapping to
the top.

The write is optimistic, and the failure direction is deliberate: a failed write
leaves the clip cleared on screen and back in the queue on the next load. A clip
shown twice costs a moment; a clip silently dropped costs a review. **Undo**
deletes the review row and puts it back.

## Live

`subscribeToClips` watches the sets table, for **create and update**. The update
is the one that matters: our own upload flow sends the file first and records it
on the set afterwards, so a clip almost always reaches the queue as an update to
a set that already existed. A subscription listening only for creates would look
right in a test and never fire in a gym.

Realtime failing is silent. It is an improvement on a screen that already works,
not a dependency of it.

The nav badge is counted from the same two reads the queue itself uses, so the
number beside "Review" and the number of clips on screen cannot disagree.

**A reply does not requeue a clip (F26).** An athlete answering on a clip the
coach already cleared lights the separate Replies badge instead, and the clip
stays cleared: one signal for one event, and the queue keeps meaning footage
to watch. Reaching a clip in the queue marks its thread read for Replies, as
far as the comments shown under it. See docs/replies.md.

## Prescribed, and Adjust program

**"Prescribed:" is the set's own snapshot.** A set logged against a
prescription carries `prescription_id` and a `prescribed` text snapshot of the
target at the moment of logging (`docs/programs.md`). [Fact] `fetchClips` reads
whole `sets` rows, `toClip` now keeps both, and `ClipContext` renders
`Prescribed: <snapshot>` directly under the logged line, so what was asked and
what was done sit together. It is never recomputed from the live line: logged
work is immutable, and a coach who has edited the block since must not change
what this set was asked to be. A set logged freely has no snapshot and gets no
line, rather than a target inferred from what was lifted. [Fact] The snapshot
reads as the logger wrote it (`5 reps · RPE 8`, `5 reps · 150 kg (75%)`,
`session-plan.ts` `snapshotOf`), not as the blueprint's `3 @ RPE 8`.

**Adjust program** is the third step of Ruairi's review day ("Watch videos,
analyse weaknesses and then adjust program accordingly", form answer, 6 Oct
2026). The link under the clip context goes to
`/coach/programs?athlete=<id>&line=<prescription_id>`, which:

1. checks this coach's **active** link row first, alone, exactly as Athlete View
   does, and reads nothing else about the athlete without one. "Not one of your
   athletes" and "No longer linked" are screens, with no navigation. [Fact]
   `adjust-program.test.tsx` edits the URL to a stranger and to a revoked
   athlete whose block the coach wrote (their read survives a revoke) and
   asserts no program read and no redirect;
2. follows the line to its week and day if the line is this athlete's and its
   program is theirs and not archived. A line id from someone else's program is
   ignored;
3. else opens their current program (published, updated last: the rule Today
   and the Roster's Block column use), else lists their programs, else says
   nobody has written them one;
4. `router.replace`s itself with `/coach/programs/<id>?week=&day=&line=`, so
   Back skips the hop. The editor opens on that week (in its own block),
   scrolls to the day and focuses the line's first cell, so the arrows work at
   once. The query only sets a starting position and grants nothing.

**It opens in a new tab, on purpose.** [Fact] The queue holds its place in
component state (`currentId`, defaulting to the oldest clip), along with Undo,
a half-written comment and its two Realtime subscriptions. A same-tab
navigation unmounts all of it: coming back reloads the queue and reopens on the
oldest clip. [Fact] `cacheComponents`, which would keep the route alive under
React's `<Activity>`, is not enabled, and turning it on is an app-wide change.
In a new tab the queue never unmounts, so closing the editor tab (Cmd+W) lands
the coach on the same clip with nothing re-read. Enter on the focused link opens
it; the queue's Enter-to-clear handler now ignores links, which it did not need
to before. [Unverified] A new tab is a cold load of the coach shell; whether
that sits inside the 2.5s budget on the beta instance is not measured.

## What the blueprint asks for and this does not do

**"Still uploading" is not shown.** A set row carries no trace of a clip that has
not landed yet: `attachClipToSet` uploads first and records second, so an
in-flight clip is invisible server-side. Showing the state honestly would mean
writing upload intent to the set before the bytes move — a set row mutated twice
per clip, and a pending state that strands if the athlete never comes back. That
is a redesign of Order 29 and 31 for a state that only exists while an upload is
genuinely in flight. A clip that will not play says so in the player instead.

**Voice notes are not built.** They belong with Order 33's comments, which
shipped without them; `docs/comments.md` recommends against building them yet.
The blueprint already marks them `[Inference — not discussed on the call]`.

## Verified against the instance

`npm run e2e:review` — 21 checks, ten on the data path (including the one
this ticket rests on: a coach writing a row stamped with the athlete's circle
team, from their own session) and eleven on Order 33's comments.

`npm run e2e:clip` — 15 checks on playback, with the app running (`npm run
build && npm run start`; set `PORT` and `E2E_BASE_URL` together if 3100 is
taken). Whole-file
byte equality, ranges, ticket forgery, a stranger's valid ticket, and an
unlinked coach's existing ticket dying immediately.

## Files

| File | What it holds |
| --- | --- |
| `lib/review/queue.ts` | Pure: what is in the queue, in what order, what is next |
| `lib/review/queue-store.ts` | The Appwrite reads, the review writes, realtime |
| `lib/review/clip-url-batches.ts` | Slices a long queue into URL requests the route accepts |
| `lib/video/clip-limits.ts` | `MAX_FILES`, shared by the route and the queue |
| `lib/video/ticket.ts` | The signed playback pass |
| `app/api/clip/route.ts` | Mints URLs for a batch of clips |
| `app/api/clip/[fileId]/route.ts` | Streams one, as the ticket's user |
| `components/coach/review-queue.tsx` | The screen |
| `components/coach/clip-player.tsx` | Speed, loop, frame step, keyboard |
| `components/coach/clip-context.tsx` | Everything right of the video, including Prescribed and Adjust program |
| `lib/coach/adjust-program.ts` | Pure: where Adjust program lands, and its URLs |
| `components/coach/adjust-program.tsx` | The link check and the hand-over to the editor |
| `scripts/e2e-review.mts` | The data path, live |
| `scripts/e2e-clip.mts` | Playback, live |

## A bound worth writing down

`markSetReviewed` derives its row id as `<coachId>_<setId>`. With Appwrite's
generated ids that is 20 + 1 + 20 = **41 characters**, and `npm run e2e:review`
writes one at exactly that length against the live instance on every run. So the
practical limit is at least 41, not the 36 the docs suggest — proven rather than
assumed, and worth knowing before anyone derives a longer one.

`bodyweightRowId` at Order 36 guards explicitly rather than relying on it, since
its athlete id could in principle be a custom one.
