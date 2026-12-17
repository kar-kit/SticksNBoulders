# Programs

_Orders 19 (Program Editor) and 22 (prescribed session in the logger). Phase 2a._

## Shape of the data

Five tables, one per level: `programs` → `program_blocks` → `program_weeks` →
`program_days` → `prescriptions`. Every child row carries `program_id`,
`coach_id` and `athlete_id`, copied from the program by the server, because
Appwrite cannot join and the permission stamp needs both ids without a read.

**It does not hard-code block-up-front.** [Fact] The blocked decision with
Ruairi (question 1: block up front, week by week, or session by session) is a
UI question over these rows, not a migration:

- Weeks and days are added one at a time (`addWeek`, `addDay`). Nothing
  requires a block to be complete before it is published.
- Each day carries its own `scheduled_on`. A block written in October, a week
  written on Sunday and a session written the night before are the same row.
- Each week carries its own `status`. `publishProgram` publishes every week
  (the block-up-front button); `publishWeek {weekId}` publishes one (the
  week-by-week button) and takes the program live with it if it is still a
  draft, because a published week under a draft program reaches nobody.
  `updateWeek {status: "draft"}` pulls a week back; the program stays
  published, so the other weeks are untouched. In the editor the week's
  **Publish week N** is the only publish button (it is `publishWeek`, so it
  also takes a draft program live); **Publish all draft weeks** is
  `publishProgram`, in the program's ⋯ menu. Today shows a day only when its program **and** its week
  are published. [Fact] Server and write helper impose no published-to-draft
  rule: `updateWeek` takes either status and `updateProgramWeek` passes it
  through (`program-admin.test.ts`).
- A program with `athlete_id` null is a template. Templates are not exposed in
  the UI. [Fact] Asked whether he reuses a program across athletes (question
  6/7), Ruairi answered *Sometimes* (Ruairi form answer, 6 Oct 2026). Copy to
  (Order 20, below) is the answer, and a template library is not needed for
  the beta. [Inference] "Sometimes" is occasional reuse, which a copy plus a
  read-before-publish covers; it does not argue for a library.

## Who can do what

All five tables have `rowSecurity: true` and **no table-level permissions**: no
client, signed in or not, can create, update or delete a row. Every write goes
through `POST /api/program` (`app/api/program/route.ts`):

1. The caller is whoever a verified Appwrite JWT says. No id in the body is
   trusted.
2. `appwrite/documents/program-admin.ts` checks the caller is the program's
   coach **and** still has an `active` row in `coach_athlete_links` for its
   athlete (a coach programming themselves needs no link).
3. A child's program, coach and athlete are read from its parent row, never
   taken from the request, so a request cannot graft a day onto someone
   else's week.
4. The rows are written with the API key through `program-write.ts`, which
   stamps `programPermissions`.

This is why the tables are not vulnerable to forged owner fields: there is no
client write path to forge them on. [Fact] `scripts/e2e-program.mts` asserts a
direct `createRow` on `program_days` by a signed-in user is refused, and that a
stranger's `createProgram` naming the athlete is a 403.

`programPermissions` grants **read** only: the coach, the athlete, and the
athlete's circle team (so a second coach at the gym sees the program the
athlete is on). The coach's read survives a revoked link (their own work
product); their writes do not.

Draft vs published is **not** a permission. [Inference] Hiding drafts from the
athlete by permission would mean re-stamping every row on publish — hundreds of
writes, any of which can fail halfway — to hide the athlete's own program from
the athlete. The read path filters on status instead. An athlete reading the
raw API can see a draft of their own program; nobody else can.

## The editor's outline and calendar

_Redesign, Oct 2026._ The editor is three columns: the athlete rail, an
outline of blocks and weeks, and the week on screen.

- **Blocks are phases.** A block's name is its phase; its ⋯ offers
  Accumulation, Intensity, Peak, Taper and Deload as one-click names, rename
  inline, and Remove (confirmed). No schema change. [Inference] The presets
  are Calgary Barbell's phases plus deload.
- **Each week shows where it stands**: Draft, Live (the week and its program
  published) or Logged (an athlete has started a session from one of its
  days, read from `sessions.program_day_id` on the athlete_id index). If the
  sessions cannot be read, no week is shown as logged.
- **"+ Week" repeats the block's last week** (`duplicateWeek`); an empty block
  gets a blank week (`addWeek`). **"+ Block"** adds a block whose first week is
  a copy of the program's last week, a week later, written as the ordinary
  `addBlock` / `addWeek` / `addDay` / `addPrescription` ops
  (`copyWeekPlan` in `lib/programming/copy.ts`), so it passes the same
  validation and permission checks as typing it in. Copies are drafts and
  never linked to their source.
- **Dates come from the start date** (`lib/programming/calendar.ts`). Week N
  is the Nth Monday-to-Sunday row from the start date's Monday; a day is a
  weekday chip, and `scheduled_on` = that Monday + 7 × (N − 1) + weekday.
  Monday-aligned even when the start date is not a Monday. [Inference] Without
  a start date the anchor is counted back from the first dated day; with
  nothing dated the chips wait for a start date. A day dated outside its week
  is shown as such and only moves when the coach picks a weekday.
- **Changing the start date** moves every day that sits in its week by the
  same whole weeks, keeping its weekday. Days an athlete has logged from, and
  days already outside their week, are not moved. If the sessions cannot be
  read, only the start date is saved and the editor says the days kept their
  dates.

## One row per set in the builder

The Day card draws each exercise as a header row (exercise, video, pause,
backoff) over one row per set (warm-up tag, reps, load, RPE, rest, note), then a
"+ Set" button under the last row. There is no Sets or Warm-up column and no new
storage: the rows are a view over the stored lines, and the row count is the set
count.

- Adjacent lines of one exercise are one block. A line with a backoff ends its
  block, and so does a line that carries its own warm-up, pause or video.
- Identical sets stay one compact line (`set_count` 3). A set that differs
  becomes its own line, next to the others in the same day, which is a shape
  `planDay` and `targetsFor` already read: the logger and the percentage and
  RPE suggestions see the same sets as before.
- Exercise-level fields are written where the athlete side reads them:
  backoff on the last line, pause and video on every line.
- Warm-up is a tag (W) on a row, stored as the first line's `warmup_sets`
  count. The logger reads only that count and lays out that many blank warm-up
  rows ahead of the first working set (`remainingShape`), so the builder draws
  warm-ups as the first rows and gives them no reps, load or RPE cells: there
  is nothing a coach could type that would be lost. Checking W on a working row
  moves it into that top block and clears the cells it held (the strip above
  the rows says so); unchecking a warm-up puts a working set back at the first
  working position as a copy of the set that was first. The last working row
  cannot be tagged.
- RPE is its own cell per set but is stored inside the load text the parser
  already reads: no load plus RPE 7 is `@7`, a percentage plus RPE 8 is
  `75% @8` (the capped form). A typed `@7` in the load cell is the same thing.
  A fixed weight (`142.5`, `140 kg`) or freeform words cannot carry an RPE, so
  the row's RPE cell is switched off with the reason beside it
  (`rpeBlockedReason`); clearing the load switches it back on. Typing a weight
  over a row that had an RPE keeps the weight and drops the RPE.
- The Load column header says once what the cell takes ("Load (75%, @8 or
  142.5)"); rows carry no helper text, only what a typed load landed as.
- "+ Set" copies the last row whole (reps, load, RPE, rest, note; never a
  warm-up tag); each row has its own ×, and an exercise keeps at least one
  working set.
- Saving only touches lines that change. The first line keeps its id through
  any edit; adjacent identical lines merge into it when the block is next
  saved. Lines are added at the end of the day and put back with one `reorder`.
- Code: `lib/programming/set-rows.ts` (pure, tested); the grid is
  `components/coach/program-editor.tsx`.

## Logged work is immutable; prescriptions are not

- Program writes never touch `sessions` or `sets` (asserted in
  `program-admin.test.ts`).
- A logged set stores `prescription_id` (a pointer) and `prescribed` (a text
  snapshot of the target at the moment of logging). Editing or deleting the
  line later changes neither. [Fact] The e2e edits the line after a set is
  logged and asserts the set is unchanged.
- A session stores `program_day_id`. Removing that day leaves the session and
  its sets intact; the logger simply stops showing targets for it.
- Edits to a **published** week are live on save; there is no second draft
  layer for edits. The way to edit without the athlete seeing a half-changed
  day is to **Unpublish** the week (back to draft), edit, then **Publish** it
  again. Rows are neither removed nor re-stamped; only `status` changes, so the
  athlete's read path stops returning the week (My Program and Today) until it
  is republished. [Inference] The blueprint's "publishing mid-block updates
  future days only" is satisfied for logged work (snapshots).
- **A session already started keeps its targets.** [Fact] The logger asks for
  its day by id (`fetchPrescribedDayById`) with no published check, so
  unpublishing the week under an athlete mid-session changes nothing on their
  screen (`prescribed-day.test.ts`). A device that reloads the program picks up
  the coach's current lines for that day, as it does after any live edit.
  [Inference] A session not yet started from that week simply does not find it
  on Today.
- Publishing and unpublishing a week never read or write `sessions` or `sets`
  (asserted in `program-admin.test.ts`, with a logged set and its snapshot left
  unchanged).

## Variations

A variation is its own exercise (Order 18). Typed into the editor, a name the
library lacks is created in the **athlete's** library (`createExercise` op), so
the athlete can read it, log it and hold a max for it. Lines are refused for an
exercise the athlete cannot read (a coach's private custom row would reach
Today with no name).

A percentage on a variation can still be priced off the competition lift:
Ruairi, 6 Oct 2026, "Tempo Bench at 70%" is 70% of the comp bench max. The
line's nullable `reference_exercise_id` names that lift (typed as `70% of
bench` in the load cell; `of own` clears it). It is held to the same rule as
the line's exercise -- global or in the athlete's library, refused otherwise
with `referenceExerciseId: not in the athlete's library` -- and a reference to
the line's own exercise is stored as null. A new line inherits the reference
of the last line of the same exercise in the program. Resolution, snapshot and
session rules: `docs/prescriptions.md`, design `docs/reference-lift.md`.

## In the logger (Order 22)

`lib/programming/session-plan.ts` expands lines into per-set targets, resolves
percentages against the athlete's reference maxes, and re-prices them off
today's top set once it is logged (as a suggestion, not the coach's number).
`prescribeNewRows` stamps each new planned row with the target of the set it
will be, counted in working sets; rows already on screen are never re-priced
under the athlete's thumb.

**The card carries the prescription on its rows** (13 Dec 2026). The text block
and the "Next:" line above the rows are gone: the set count is the number of
rows, the reps and load are in their cells, and the coach's video ask is the
camera badge. Two things are added to the rows, both stamped by
`prescribeNewRows` when a row first appears and never re-stamped under the
athlete's thumb:

- **The RPE target.** A line with an RPE (`@8`, or a capped `75% @8`) shows it
  in the empty RPE cell as a dashed, accent-tinted target. It is `targetRpe`
  on the row, never `rpe`: a set ticked without touching the cell logs **no
  RPE**, so the suggestion engine only hears a number the athlete chose. The
  cell opens the unchanged RPE sheet, which marks the prescribed chip. A
  backoff's "until RPE" is not a target (it is when the run stops) and is not
  shown on the Log row at all; it is in `lineSummaries`.
- **The prescribed percentage**, a small muted label under the set number
  (`prescribedPercent`, with what it is of: training max, tested max, e1RM or
  the reference lift). Information only. It is the percentage the coach wrote,
  not the repriced one, and it shows on a logged row too. Backoff rows and
  rows whose load is not a percentage carry none.

Under the exercise name there are two things, both typed by the coach and
shown as typed (`plannedNotes`). Nothing else is derived.

- **A freeform load** (`70 kg (85%)`, `heavy single, belt on`): a load cell the
  app cannot turn into kilos, a percentage or an RPE, so no row can show it.
  It reads "Coach says: <text>" (17 Dec 2026, Joey's call: it had been dropped
  on 13 Dec, and Home showed it while Log showed nothing). It is decided per
  set from the set's own target kind, not from the line, so a per-set list
  ("67.5% 72.5% 75%", "@7/8/9", below) adds nothing here: each of its sets has
  a real target on its row. A list whose entries do not match the set count is
  still freeform and shows as text. It appears once per line, not once per set,
  and it is the coach's words in the coach's unit: a pound-reading athlete sees
  "70 kg" unchanged, as on Home.
- **The coach's note** for the line (`line.notes`), trimmed and shown as typed,
  after the load text.

A line with neither renders no element at all, so no list, no gap and no
reserved height. When the exercise has more than one line, each string carries
the existing set prefix, "Set 2: ..." or "Sets 1 to 3: ...", so it says which
sets it is about; a line with neither is left out. The text wraps, so it reads
at 360px. The accessible name of the list is "<Exercise> coach notes".

This still drops four things the Log row used to say (13 Dec 2026): the capped
line's ceiling ("Stop at RPE 8", added after Kenny's review of #195 because
the dashed target reads as "aim for 8"), the pause, the backoff rule and the
top of a rep range. Nothing else on the row shows them. They are still in
`lineSummaries`, which Today, My Program, the coach's Athlete View and the read
API read unchanged, and the pause still rides in the snapshot stored on each
set. The freeform text itself was never lost from the logged set: its snapshot
carries it.

### One entry per set in a single load cell (16 Dec 2026)

A load cell that lists one entry per set, with exactly as many entries as the
line has sets, is read set by set by the Log: `67.5% 72.5% 75%` or
`67.5%/72.5%/75%` on three sets, `@7/8/9` (the `@` carries over the slashes),
`70% @7, 75% @8, 80% @9`. Each row gets its own percentage label, its own dashed
RPE target, and a load priced off the max when one is on file. Only
`targetsFor` does this (`parsePerSetList`); `parsePrescription` still calls the
cell freeform, so the builder, the bump and the coach signals see the coach's
words as before, and `lineSummaries` still prints the cell as typed. Entries
must be percentages, RPEs or both: a list of bare numbers ("100 110 120") and
any count that is not the set count stay freeform. Before this, such a cell
parsed as freeform and the Log showed blank KG and RPE cells with no label.

### Moving a list-in-a-cell line to per-set rows (`npm run programs:per-set`)

_Source: Joey, 16 Dec 2026._ The builder stores sets that differ as separate
adjacent `prescriptions` rows of one exercise, each with its own `load` text
(`67.5%`, `@8`, `75% @8`) and `set_count` = the length of a run of identical
sets (`lib/programming/set-rows.ts`). A line whose single `load` cell lists one
value per set only reads set by set because `parsePerSetList` reads it. The
migration rewrites such lines into the builder's own shape, so nothing depends
on that parser.

```
npm run programs:per-set -- --athlete <userId>                                  # dry run, reads only
npm run programs:per-set -- --athlete <userId> --apply --i-have-a-typed-go      # writes
npm run programs:per-set -- --rollback <backup.json> --apply --i-have-a-typed-go
```

Add `--production` when the configured project is production: without it the
tool stops before any client exists, dry run included. Output carries labels and
values only; ids appear as an 8-character hash.

- **Converts** a line whose load cell `parsePerSetList` accepts with exactly
  as many entries as the line has sets (`67.5% 72.5% 75%`, `@7/8/9`,
  `70% @7, 75% @8, 80% @9`). Identical neighbours merge (`@8/8/9` becomes
  2 x `@8` and 1 x `@9`), the first row keeps the original id, warm-ups stay
  on the first row, pause, video and reference lift ride on every row.
  Checked before it writes: each set must come out with the same kind, RPE,
  percentage label, kilos, text and snapshot as it had.
- **Leaves for a human**: freeform text (`70 kg (85%)`), bare numbers,
  a list whose count is not the set count, and any line with a backoff (its top
  set is read from the line's own sets) or a note (it would repeat on every row).
- **`--bare-slash-is-rpe`** (off by default, tool only; the app's parser is not
  changed): a bare slash list such as `8/9/10` or `7/7.5/8`, with exactly one
  value per set and every value an RPE (6 to 10 in halves), is converted as if
  it were `@8/9/10`. Kilos (`130/135/140`), anything outside 6 to 10, a wrong
  count and space-separated numbers stay with a human, and so does a line with
  a backoff or a note. Read the dry run first: a small accessory at 8, 9 and 10 kg
  looks the same as RPE 8, 9 and 10.
- **Leaves alone**: a single percentage, RPE or kilo load, and a line with no load.
- **Skips any day that has a session**, finished or in progress, and says so.
  A set logged on the old line keeps pointing at its id, which after the split
  holds only the first run, so changing a day an athlete has already started
  would change what the coach signals read for those sets. A logged day never
  stops having a session, so those days stay as a list in a cell for good; they
  read correctly once the list reader (#208) is live. The day is checked again
  just before it is written, in case a session started in between.
- **Writes** go through `runProgramOp`, the function `/api/program` calls: the
  same schema, the same coach and active-link check. They never touch
  `sessions` or `sets`, and queue no notification email.
- **Backup first**: every prescription row of every day it may write goes to a
  mode 600 JSON file (default `.migrate-per-set-backups/`, git-ignored) and is
  read back before the first write, with a journal of the rows it creates.
  `--rollback` restores the fields, removes the journalled rows and restores the
  order; it skips a day with a session in progress or started since.
- **Before dev is promoted**: production (9fc3f63) has no list reader, but it
  reads the builder's per-set rows correctly (`targetsFor` expands each line by
  its own `set_count` and `load`), so the migration is safe to run first.

## Duplicate week and copy program (Order 20)

_Source: Inferred. P1._ Two ops on `POST /api/program`, both server-only:

- **`duplicateWeek {weekId}`** appends a copy of the week to its own block as
  a **draft**: every day (label, notes) and every line. Days move to the week
  after the block's last week -- `7 × (weeks in block − source index)` days,
  which is 7 when the last week is duplicated. [Inference] Duplicating week 1
  of 4 lands the copy a week after week 4, not on top of week 2. The label is
  not copied (two tabs called "Heavy" read worse than "Week 5"). [Inference]
- **`copyProgram {programId, athleteId, blockId?, name?, startOn?}`** copies
  a whole program, or one block, to a linked athlete or to the coach
  themselves as a new **draft** program, every week a draft. Omitting
  `startOn` keeps the source's dates; giving one moves every day by the gap
  from the source's start (whole program) or the block's first dated day.

**Authorisation.** The caller must be able to edit the source (its coach,
still actively linked to its athlete) **and** program for the target (an
active link, or themselves). A refusal is found before any row is written.

**Percentages stay percentages.** Lines are copied as typed: `75%` on a copy is
75% of the *target's* max for that exercise, resolved when they log it. Fixed
kilos (`142.5`) are copied as written -- the coach typed them, for someone
else; the copy is a draft so they read it before publishing. [Inference]

**Exercises are re-resolved in the target's library.** Global stays global; a
variation in the source athlete's library is found by name in the target's
(global first, then theirs) or created there through the same
`createExercise` path the editor uses. A line whose exercise no longer exists
refuses the copy rather than dropping the line.

**A line's reference lift is re-resolved the same way.** The set of exercises
resolved in the target's library is `exercise_id ∪ reference_exercise_id`, one
map for both: a global reference stays, a source-athlete variation is found by
name or created in the target's library, and a reference whose row is gone
refuses the copy before any write (`referenceExerciseId: a line's reference
lift no longer exists`). A created reference has no max yet, so the copied line
is unresolved until the coach sets one -- the editor says so beside the load
cell. `duplicateWeek` keeps it as is: same athlete, same library.

**Lines are copied generically.** `copyPrescription` copies every stored column
except Appwrite's (`$…`) and placement (scope, parents, exercise, reference
exercise, position, derived `load_kind`, `updated_at`) -- see `lineContent` in
`program-write.ts`. `reference_exercise_id` is the first row id added to
`LINE_PLACEMENT` under the rule below.
Order 30's `video_required`, and whatever Order 21 adds, travel without
changes. **A new column holding a row id must be added to `LINE_PLACEMENT` and
remapped**, or the copy points at the source's rows.

Neither op reads or writes `sessions` or `sets`. A copy that fails halfway
leaves a draft week, or a draft program only the coach sees -- never half a
block on Today. Templates and bulk percentage shifting are deliberately not
built.

## Clipboard: copy, paste and move days and weeks (F28)

_Source: Ruairi, Nov 2026: "if I could copy and paste days and weeks that would
be great ... I sometimes have ideas for one program and then I'll make it and
then make ideas for another and then I can't move them around."_

**In the editor.** A day's or week's ⋯ has **Copy**. What is held shows as a
chip under the program header, with an × to clear it, and stays held across
programs and athletes for the tab (sessionStorage, `lib/programming/clipboard.ts`).
A held day pastes with **Paste … here** beside "+ Day" (end of the week) or
**Paste … above** in another day's ⋯; a held week with **Paste …** under a
block's "+ Week" in the outline (end of the block) or **Paste … after** in a
week's ⋯. Days and weeks move one place with **Move up / Move down** in their
⋯, or Alt+Up/Down on a day's name or an outline week -- the same keys that
move a line. Moving across programs is copy, paste, then Remove the original;
there is no cut. [Inference]

**What is held is a reference, not a snapshot.** The paste copies the source as
it is when Paste is pressed, on the server. An edit to the source after Copy is
pasted too; a source removed since is a `not-found`. [Inference]

Two ops on `POST /api/program`, both server-only:

- **`copyDay {dayId, toWeekId, position?, requestId?}`** copies a day and its
  lines into a week of any program the caller may edit.
- **`copyWeek {weekId, toBlockId, position?, requestId?}`** copies a week, its
  days and lines, into a block, as a **draft** (as `duplicateWeek`). Its label
  travels unless the target block already has a week of that name.

`position` is the place among the target's siblings; omitted or past the end
appends. The siblings are renumbered 0, 1, 2... around the new row.

**Authorisation, exercises, percentages, lines:** exactly as `copyProgram`
above. Edit rights on the source, an active link (or self, or a template) on
the target; exercises and reference lifts re-resolved in the target's library
(the coach's for a template); lines copied as typed, so `75%` is 75% of the
target athlete's max. The editor says so before and after a paste that crosses
athletes, and counts the pasted lines that have no max for them.

**Dates come from where it lands, never from the source.** A pasted day takes
its source's weekday in the target week if that weekday is free, otherwise
"+ Day"'s next free weekday (`pastedDayDate`). A pasted week's days take their
weekdays in the week the paste becomes (`pastedWeekDates`). On a template, or a
program with nothing to count from, a paste is undated. A week that moves --
by Move or by a paste ahead of it -- takes its days with it whole weeks at a
time, except days an athlete logged from (`realignPlan`, run by the editor
after the op, the same rule as moving the start date). Moving a day within its
week does not change its date: its date is its weekday chip. [Inference]

**Drafts.** A pasted week is a draft, so it never prompts. A pasted day lands
in the target week as it stands: in a live week (week and program published)
it is on the athlete's Today at once, so the editor asks first -- a dialog
naming whose Today it reaches, Cancel focused, nothing written until "Paste to
live week" (Joey, Nov 2026). A draft week pastes with no prompt. "+ Day" does
not share the paste path and is unchanged: it adds an empty day. Moving a day
within its week keeps its date (confirmed, Nov 2026).

**Retries and double taps.** The editor mints a `requestId` per paste and keeps
it until that paste succeeds. It is the new day's or week's row id, and every
row under it is named from it (`<id>_d2`, `<id>_d2_l7`), so a retry after a
dropped connection or a second tap gets 409 on rows already written and counts
them as done. Rows are written children first and the day or week itself last:
until it exists the rest are orphans the tree drops, so a paste that dies
halfway shows nothing, and pressing Paste again finishes it.

Neither op reads or writes `sessions` or `sets`.

## Seams for what comes next

- **Backoff rules (21), built:** see below.
- **Video required (30), built:** see below.
- **My Program (23) is built**, see below.
- **Reference lift, built:** see Variations above and `docs/reference-lift.md`.
- **Warm-up sets and pause seconds (v15), built:** see below.

## Warm-up sets and pause seconds (v15)

From athletes following a coach's program (Oct 2026): the coach could not
prescribe warm-ups, and the athlete could not see how long to pause on a paused
rep. Two nullable integers on `prescriptions`, both 0 to 10, no default, no
index:

- `warmup_sets` -- warm-ups asked for before the working sets. A count only:
  no loads, and not part of `set_count`, which stays working sets.
- `pause_seconds` -- seconds to pause on each rep. Joey approved it as a
  structured field, deliberately narrowing Order 18's "no tempo fields"
  (`lib/exercises/seed.ts`): pause only, variations like Pause Squat stay
  separate exercises, and there is still no tempo system.

Warm-up is the grid's `Warm-up` column (before Sets). Pause is not a column:
most lines have none, so it is an option a line carries (F34, below). Each is a
one-field `updatePrescription` like every other cell; the pause field takes
`2`, `2s` or `2 sec`. `copyWeekPlan` carries them, and `copyPrescription`
copies them through `lineContent` untouched. The athlete reads them in
`lineSummaries` -- "3 × 5 · 2s pause · 152.5 kg (75%) · +2 warm-up" -- on
Today, My Program and the coach's Athlete View (not on Log Session, whose rows
carry the warm-ups and whose pause is in the stored snapshot). Display only: the
logger's rows and the snapshot stored on a set (so the CSV's Prescription
column) are unchanged. A line written with neither writes the row it did
before v15, so only setting one needs the columns to exist.

## Pause and backoff are options on a line (F34)

UI only: no column, op or stored value changed. Most lines prescribe neither
pause nor backoff, and two always-drawn columns made every line carry a cell it
did not use, so the grid's columns are now Exercise, Warm-up, Sets, Reps, Load,
Rest, Note and Video (`GRID_COLUMNS` in `lib/programming/editor.ts`).

- Each line has a **+** menu beside its ×: "Add pause", "Add backoff", or
  "Remove pause", "Remove backoff" once the line has one. The field appears
  under the exercise's name, empty, with the keyboard in it.
- A line shows a field when the coach added it **or it already holds a value**
  (`optionShown`): nothing stored is ever hidden. Pause 0s is a value.
- Removing it sends the same one-field `updatePrescription` with `null` (no
  pause, no backoff), and the field goes. A refused save leaves it in view with
  the reason. Emptying the text and leaving the field does the same.
- Keys: Tab walks exercise, its options, then Warm-up to Video. Up, Down and
  Enter in an option move to the next line that shows the same option; Left and
  Right at its edge go to Exercise or Warm-up.
- Backoff (Order 21) is unchanged otherwise, and is expected to be retired by
  F35; only when it is shown moved.

The same change gave a day's note a three-line, growing field (Enter is a new
line, leaving it or Ctrl/Cmd+Enter saves; athletes see its line breaks) and
let the program's name wrap instead of clipping at a fixed width (F33).

## Video required (Order 30)

`prescriptions.video_required` (boolean, null on older rows reads as false) is
a checkbox column on the grid: arrow onto it, Space flips it, and the write is
the same one-field `updatePrescription` as every other cell, so it is server-
only like the rest. In Log Session it is a **nudge, never a gate**
(`lib/logging/video-prompt.ts`): the exercise's camera button is emphasised
while the flagged line's sets are to do, and one status line appears once they
are logged with no clip on any set of that exercise. "Not now" only puts the
line away; nothing is recorded and nothing blocks a set or the session.

[Inference] The Build Plan's section 5 wording ("refuses to quietly complete
without a clip or an explicit skip") is deliberately not implemented: the
Order 30 brief and constraint 4 (offline is normal, no blocking) outrank it.
The existing `videoRequired` flag on `LoggableSet` (which does block confirm)
is left unfed from prescriptions, so the logger never gates.

## Backoff rules (Order 21)

_Source: Inferred. Every formula below is [Inference] until Ruairi confirms._

[Fact] Asked which backoff kinds he uses, Ruairi picked *RPE target* and
*Percentage drop from the top set*, and wanted no fixed-kg kind (Ruairi form
answer, 6 Oct 2026). He left the worked example (question 4b) blank.
[Inference] His two kinds map onto the existing ones: *percentage drop from the
top set* onto `percent` (`3 x -10%`) or `drop`, and *RPE target* onto the
`drop` stop RPE (`repeat until @9`). The mapping rests on the label alone, and
"RPE target" could also mean sets worked at a target RPE with the load chosen
by feel, which no kind expresses. No fixed-kg kind is built or needed.

**Still open [SME to confirm]:** whether the drop is measured on load or on
e1RM (`lib/programming/backoff.ts`, `BackoffRule`), and whether the cap of 5
(`DEFAULT_DROP_CAP`) is right. Both wait on his example.

A line can carry a backoff rule in its **Backoff** field (an option, below the
exercise's name: see "Pause and backoff are options"). The rule
is the coach's, executed on the phone against the top set the athlete
**actually logged** for that line today -- never a prescribed or stored number,
and never generated. Stored as canonical text in the optional
`prescriptions.backoff` column (40 chars), validated by `lineFields` and
normalised by the write helper. Unlike the load cell there is no freeform
fallback: a rule that does not parse is refused on the cell and by the route.

| Typed | Canonical | Means |
| --- | --- | --- |
| `3 x 90%`, `3x-10%`, `90% x 3` | `3 x 90%` | 3 sets at 90% of the top set's load |
| `-5% until @9` | `-5% until @9` | top set load −5%, repeat until a set is logged at RPE ≥ 9 |
| `repeat until @9`, `same to rpe 9` | `repeat until @9` | the top set's load again, until RPE ≥ 9 |
| `... max 4` | `... max 4` | cap the run (default 5) |

- **Top set** = the heaviest non-warm-up set logged against the line's own set
  slots (tie: the later one). Warm-ups never fill a slot or count.
- **Load** = `roundToLoadable(top × percent)` or `roundToLoadable(top × (1 − drop))`
  -- Order 18's round-down-to-2.5kg, not a copy of it. 100% / `repeat` keep the
  top set's exact load (it is already on the bar).
- **No top set yet** = no load. The athlete reads "90% of top set"; the row
  falls back to repeating, as for an unresolved percentage.
- **Failed sets (F19)** are never the top set. A missed 200 after a made 190
  prices the backoff off 190; a line whose only sets were missed has no top
  set, so its backoff has no load (above). [Inference] Pricing "90% of the top
  set" off a miss would treat the miss as the day's top set, which is the
  reading of "not a successful set" the product wants; [SME to confirm] with
  Ruairi whether he would rather back off from the attempted weight.
- **Bodyweight sets at 0 kg (F20)** are never the top set: a percentage of
  nothing is nothing. A weighted set of the same line (+20) is the top set as
  usual; a line done only at bodyweight has none, so its backoff has no load.
- **Cardio sets (F23)** are never the top set either (`isStrengthSet`), whatever
  their stored load says. Nothing on the coach side prescribes cardio in this
  version; a cardio exercise picked into a line is logged as a time and a level
  and prices nothing.
- **Run length**: a percent rule is N slots. A drop rule grows one slot at a
  time; the set that reaches the stop RPE ends it; a set logged without RPE
  cannot end it; the cap ends it regardless. A failed set (F19) ends it too,
  whatever RPE it carries: a miss is past any stop RPE a coach can write, and
  planning another set at that weight after one would be the app pushing on
  after failure.
- In the logger (`targetsFor`), backoff slots follow the line's own sets and
  carry `backoff: { rule, topSet }`. New rows (Add set, or opening an
  exercise; a confirm adds none) get the load as the coach's
  number (prefill rule 1) with the note "backoff from top set 185 × 3";
  `setTargetFor` keeps them away from the suggestion engine. Rows already on
  screen are never re-priced -- a row planned with Add set *before* the top
  set was logged keeps its repeated load.
- Copies (Order 20) carry the rule: it is text on the line, not a row id.
- `videoAsk` (Order 30) counts backoff slots as positions.

`scripts/e2e-backoff.mts` proves it against the live instance, including the
prefill with the phone offline.


## My Program (Order 23)

`/today/program`, linked from a row on Today that exists only when the athlete
has an active coach link. Read-only: weeks collapse with the current one open,
a day opens to its lines (the same `planDay` / `targetsFor` / `lineSummaries`
Today uses, so 75% is already kilos), and Start goes through `start({
programDayId })` like Today's. A done day links to its logged session instead.

- **Read path.** `fetchMyProgram` (`program-store.ts`) reads the athlete's
  published programs, then their weeks, and asks for days and lines only for
  the **published** weeks (`week_id IN`, covered by existing indexes). Draft
  rows never leave Appwrite for this caller. `visibleProgram`
  (`my-program.ts`) filters again on the way out, so a changed query cannot
  start leaking. [Fact] `e2e:my-program` asserts on the wire that no response
  contains a draft week's days or lines, and that the device cache holds none.
  The limit from above still stands: an athlete calling the raw API sees their
  own drafts. This is a filter, not a permission.
- **Day state** is derived from the athlete's sessions (`programDayId` on a
  finished session = done). Missed is only claimed when the loaded sessions
  (newest 25) reach back to that date and the list actually loaded; otherwise
  the day carries no label. [Inference] Better silent than wrong offline.
  A dated day inside the athlete's call-in sick (F31) is **Sick**, not Missed,
  and nothing is paused: it can still be started. While the call-ins are not
  yet known the screen claims no day was missed (docs/call-in-sick.md).
- **Offline.** The last tree and the athlete's maxes sit in localStorage
  (`snb.my-program`, scoped to the athlete). Cache paints first, the network
  refreshes behind it, a failed refresh changes nothing, and an unpublished
  program clears it. First-ever load with no signal says "Program not loaded".
- **No coach.** Today has no entry. A typed URL shows "No coach linked", with
  no action.
- **Not built:** the "prescription revised" mark on a logged day the coach has
  since edited, and "whatever's written next" on a finished block. A done day
  shows the line as the coach has it now and says the log is unchanged.
