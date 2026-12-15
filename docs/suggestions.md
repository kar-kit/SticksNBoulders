# Next-set load suggestions

_Order 27. Phase 2b. Source: Joey. P1 Must._

> "Log RPE 7 at 170 and the app suggests the next step."

Joey already does this by hand, asking Claude between sets. The last set says
how the day is actually going; the next set's target says where it should go.

**Wired behind the coach's switch since Order 28, and reaching athletes since
set-targets were filled (merge b15ca3f).** See "The coach's switch" and "When a
suggestion appears" below. The athlete sees it marked *Suggested*; see "The
marker".

## It is a ratio, which is why it could be built now

A suggestion is `load × percent(target) ÷ percent(logged)`. The estimated max
appears in both halves and **cancels**. So a suggestion never depends on the
absolute value of the e1RM curve — only on its *shape* over a short span.

That matters because the curve is an open decision. Order 26 verified the RTS
chart and measured it **2.7% away** from the Brzycki formula shipping today,
and choosing between them is a live-data migration and Joey's call. A feature
that depended on the absolute curve would have to wait for it. This one does
not.

[Fact] Over the suggestions this module actually makes — the same reps one RPE
step harder, and similar — the two curves disagree by **0.1–0.5kg**, inside a
single plate step, so both round to the same weight. Tested directly.

[Fact] The exception is a target near a maximal single. At three or fewer reps
from failure the curves can differ by up to **4.4kg**, because they part company
most where the curve is steepest. That is flagged on the result as
`nearMaximal` rather than gated — working up to a top single is exactly what a
powerlifter does.

### Where the divergence actually lives

Worth recording, because the intuition is wrong. The disagreement tracks the
**distance travelled**, not the target:

| jump distance (reps-to-failure) | worst disagreement on a 170kg set |
| --- | --- |
| 0.5 | 1.67 kg |
| 1 | 3.15 kg |
| 2 | 4.38 kg |
| 4 | 5.74 kg |

Grouped by *target* reps-to-failure instead, there is no clean pattern — it
peaks at 5.74 for a target of 1 but is still 4.40 at a target of 5. So the
bound belongs on how far the suggestion reaches, which is also the right place
for it on product grounds.

## How far it will reach

`MAX_SUGGESTION_SPAN = 2` reps-to-failure: the same reps two RPE steps harder,
or two more reps at the same RPE. That is the span "the next step" honestly
means. An athlete who did 8 at RPE 7 has told you very little about a heavy
single, and a suggestion that confident would be a guess wearing a number.

## What it refuses

Null rather than a guess, and each refusal is a real case:

- **No RPE on the logged set** — the athlete answered "not sure", and the set
  could be a grinder or an easy back-off at the same load and reps.
  `estimateOneRepMax` refuses it for the same reason.
- **A warm-up** — says nothing about what is left in the tank.
- **A failed set (F19)** — the athlete missed it, so whatever RPE was tapped it
  is not "the day going at RPE x", and a ratio off it would price the next set
  from a set that did not happen as recorded. The row repeats instead, and Add
  set after a miss repeats its load but not its reps (the reps stored on a miss
  are what was managed, so the row's reps start blank).
- **A bodyweight set at 0 kg (F20)** — a ratio of nothing is nothing. Add set
  repeats it at 0 kg (prefill rule 3), which is the right next set at
  bodyweight.
- **A cardio set (F23)** — a time says nothing about a load. `suggestLoad`
  refuses one, and the Log asks for no suggestion on a cardio block at all;
  Add set repeats its time and level instead.
- **Either end past `MAX_REPS_TO_FAILURE`.**
- **A target further than the span above.**

There is deliberately **no default target**. The target RPE comes from a
prescription, and an athlete with none has nothing to suggest toward — prefill's
rule 3, repeat the previous set, is already the right answer, and a
manufactured suggestion would outrank it while saying less.

## Rounding

Down to a plate step, the same argument as Order 18's percentages: suggesting
heavier than the athlete can hold at the target RPE is the harmful direction.
`LOADABLE_INCREMENT_KG` and `roundToLoadable` moved to `lib/strength/plates.ts`
in this ticket — plate maths is a fact about barbells, needed by both the
suggestion engine and the percentage resolver, and `lib/programming` depends on
`lib/strength` rather than the reverse. `prescription.ts` re-exports them.

## The coach's switch (Order 28)

_Order 28. Phase 2b. Source: Inferred. P2._

Order 27 left the engine unwired because wiring it would have answered
"direct or held?" by default. Order 28 is that switch, so the engine is now
wired, behind it.

### What it means

[Inference] The Profile blueprint offers "Athletes see them directly" vs "Hold
for my approval". Nothing specifies an approval queue (who approves what,
when, on which screen), and an athlete resting two minutes between sets
cannot wait on one. So the smallest reading that keeps the coach in control
is taken:

- **direct**: the athlete's logger shows the engine's suggestion, ranked
  second in prefill, marked *Suggested* on the load and annotated *suggested
  from RPE 7 @ 170* underneath. Always editable, and both drop the moment the
  athlete edits the load.
- **held**: the logger shows no suggestion at all, and the next row repeats
  the set just logged (prefill rule 3), as it did before Order 27.

Either way the "next row" is the one the athlete asks for with **Add set**.
Confirming a set only logs it; it builds no row (changed Oct 2026, after Joey
found the auto-row read as the app adding sets). The suggestion is computed
when Add set is tapped, from the last logged set, and only when nothing is
already planned for that exercise -- behind a planned row it would be pricing
the wrong set.

[Inference] **Per linked athlete**, not one switch per coach. A coach may
trust a veteran's RPE and not a novice's, which is the scepticism the Athlete
View's RPE curve exists for. The switch sits on the Athlete View; Profile &
Settings tells an athlete when their coach holds suggestions and tells a
coach where the switch is.

**Default: direct.** [Fact] Ruairi confirmed it on 6 Oct 2026. Asked "Should
the app suggest next-set weights straight to athletes?", his form answer was
"Yes - marked as a suggestion". The first half is the default; the second is
"The marker" below. Changing the default is `DEFAULT_SUGGESTION_MODE` and
nothing else; links from before Order 28 carry no value and read through it.

This is not an AI coach. The switch exists so the coach decides whether
arithmetic on the athlete's own RPE reaches them at all.

### Where it lives, and who can write it

`suggestions_mode` (`direct` | `held`, optional, default `direct`) on
`coach_athlete_links`. That row is already the record of this relationship,
already unique per pair, and already readable by exactly the coach and the
athlete and by nobody else. Revoking and re-linking reuse the row, so a
coach's choice survives an athlete leaving and coming back.

The table is server-only. Writes go through `POST /api/link/suggestions`:
the caller comes from the JWT, never the body, and only the coach on an
**active** link row qualifies. The athlete is refused, even for their own
link: a switch the person being coached can flip back is not the coach
staying in control. A revoked coach is refused because the link record is
checked rather than circle membership, the same rule as reference maxes.

### Audit rule it depends on

Order 4's permission audit (`rules.ts`, on PR #36) needs to assert, for
`coach_athlete_links`:

1. Table permissions are `[]`: no client may create a row.
2. Every row's permissions are exactly
   `[read("user:<athlete_id>"), read("user:<coach_id>")]`, matching the row's
   own `athlete_id` and `coach_id`: no `update`, no `delete`, no team or
   `users` read.
3. `suggestions_mode` is null, `direct` or `held`.

Rules 1 and 2 are what make the route the only way to change the switch.
`npm run e2e:suggestions` proves them on the live instance: the athlete, the
coach and a stranger are all refused a client-side write.

### With no signal

The logger reads the athlete's active link rows straight from Appwrite and
caches the answer on the device (`snb.suggestion-mode`, keyed by athlete).
It re-reads on load, on `online` and on return to the foreground. A failed
read never moves the cached value, so a coach's switch keeps applying in a
basement.

A device that has **never** read its link row (a fresh install opened with
no signal) assumes **held**. Showing a suggestion the coach has switched off
is the failure this switch exists to prevent; withholding one costs the
athlete one number typed, and the first read with signal corrects it.
Profile does not claim the coach held anything in that case.

### When a suggestion appears

The engine has no default target on purpose (above). The target comes from the
coach's prescription for the set about to be done, and
`lib/logging/set-targets.ts` is the seam: `setTargetFor` takes that prescribed
target and keeps its reps and RPE. [Fact] It has done so since merge b15ca3f
(6 Oct 2026); before that it returned null and nothing reached an athlete.

It still returns null, and so there is no suggestion from the RPE engine, when
the line names no RPE (a fixed weight or a bare percentage has nothing to
autoregulate toward) or is a backoff set (its load is the coach's rule, and its
RPE is where the run stops, not a target). A line with an RPE and the Reps cell
blank ("@8") borrows the reps of the set just logged (13 Dec 2026), so it
behaves like "N x @8" where N is what the athlete did, span limit and all. A
prescribed load also outranks a suggestion in prefill, so the marker never sits
on the coach's own number.

So a suggestion appears for an athlete whose coach allows it (direct), when the
set just logged was a working set with an RPE, and the next prescribed set
asks for an RPE within `MAX_SUGGESTION_SPAN` of it. For nobody else.

## Percentage lines in a session (Dec 2026)

Joey: "75 percent of my one rep squat is 140 but that should only be informed
by my previous sets in the workout if they are low enough RPE." A bare
percentage has no RPE target, so the engine above stays out of it. Two other
things already touch a percentage line, and this section adds a third that
does not overlap either.

- [Fact] **The session max** (`resolveExercise`, Order 18). Once the athlete
  logs a set `estimateOneRepMax` accepts (RPE 6 or above), every default-basis
  percentage on that exercise reprices off the best estimate of the day, marked
  Suggested. **Upward only since 12 Dec 2026:** it prices the line only when
  that estimate is above the stored training max, never below it. Before, it
  replaced the number in both directions, with no cap and no read of the
  coach's switch: Joey's 60 x 3 @ RPE 5 then 100 x 2 @ RPE 6 estimated 116 kg
  against a stored 150 and dragged "75%" from 112.5 to 85. [Inference] A
  percentage is the coach's plan; an estimate off a light or easy set is not a
  reason to argue it down. It still has no cap and does not read the switch
  (it lifts a line that was priced too low, and the coach wrote the line).
- [Fact] **The stored training max** prices the line until then, and keeps
  pricing it after any set the estimate refuses or that estimates lower.
- **The easy-set offer** (new, `lib/strength/easy-set-offer.ts`) covers the
  second case: a working set logged under RPE 6, which the session max cannot
  hear. It never replaces the coach's number. The row keeps the prescribed
  load, and a chip beside it ("Use 117.5", with "suggested from RPE 4 @ 140"
  under the row) offers a heavier one. One tap makes it the row's load,
  marked *Suggested* exactly like any other suggested load; editing the load
  drops the mark.

### The rule

- **Trigger.** The last working set of the same exercise, same session, was
  logged at RPE 3, 4 or 5, was not failed, not a warm-up, not cardio, not a
  bodyweight 0 kg set. Last, not best: how the day is going now is the
  evidence, so a miss or an unrated set as the last word offers nothing.
- **Which lines.** A percentage on the default basis (the stored training max)
  with a resolved load, on the exercise's own max. Not an explicit basis
  ("of tested"), not a capped line, not a fixed weight, not a backoff, not a
  reference-lift row, and not a line the session max has already repriced.
- **Anchor.** [Fact] The RPE chart in `docs/rpe-chart.md` starts at RPE 6.5, so
  it cannot price RPE 3 to 5. [Inference] Reading the easy RPE literally
  (`10 - RPE` reserve) is what F10 refused, because the estimate inflates far
  from failure. So an easy set is credited with exactly four reps in reserve
  (`EASY_SET_RESERVE`, the reserve of RPE 6) whether the athlete tapped 5, 4 or
  3, run through the same Brzycki curve as `estimateOneRepMax`. It is a floor on
  strength, never a count.
- **Candidate.** `percent / 100 x anchor`, floored with `roundToLoadable` in
  the athlete's unit.
- **Up only.** Offered only when it clears the prescribed load by at least one
  loadable step (2.5 kg, or 5 lb for an athlete who logs in pounds). Never
  lower than prescribed.
- **Cap.** `MAX_EASY_SET_UPLIFT = 0.1`: at most +10% of the prescribed load,
  floored to a plate. [Inference] A guess wearing a number, like
  `MAX_SUGGESTION_SPAN`: one tap on an RPE sheet that cannot tell a 4 from a 5
  by feel must not move the bar by more than a couple of plates.
- **The coach's switch.** Direct only. Held, or a device that has never read
  its link row, shows nothing.
- **Nothing stored.** Same session only, no previous sessions, no
  `reference_maxes` row, no schema change.

### Add set on a percentage-only line (12 Dec 2026)

The engine above needs a target RPE, and "75%" names none, so after 100 x 2 @
RPE 6 Add set simply repeated 100 x 2. `lib/strength/percent-line-suggestion.ts`
closes that one case by naming a default.

- **Trigger.** Add set follows a logged working set of the same exercise with
  an RPE of 4 or more, not failed, not a warm-up, not cardio, not bodyweight at
  0 kg, and the line governing the next set is percentage-only: no RPE, not
  capped, not a fixed weight, not a backoff. Once the prescription is done and
  the athlete is adding sets of their own, the exercise's last line governs.
- **Default target.** `DEFAULT_TARGET_RPE_PERCENT_LINES = 8`, the same reps as
  the logged set. [Inference] The middle of the coach's 6 to 10 scale, two
  reps from failure.
- **Maths.** The engine's own ratio, `(37 - to) / (37 - from)` in
  reps-to-failure, so the estimated max cancels. It does not go through
  `estimateOneRepMax`, so RPE 4 and 5 work (F10 only refuses them as an
  estimate of a max). [Fact] The RPE chart (`docs/rpe-chart.md`) is not wired
  and is not what ships, so the Brzycki shape the engine already uses is the
  one used here; the two agree to within a plate over the span the cap allows.
  There is no span limit as in `suggestLoad`: the cap is the bound.
- **Up only, capped, stepped.** Floored with `roundToLoadable`. Never below the
  logged load; at most `MAX_PERCENT_LINE_UPLIFT = 0.1` over it; at least one
  loadable step over it, or nothing. A set already at RPE 8 or harder gets
  nothing and the row repeats it, as before.
- **Where it shows.** The new row is prefilled with the load, the existing
  *Suggested* marker and the existing note ("suggested from RPE 6 @ 100").
  A prescribed load still outranks it (prefill rule 1), so it appears on rows
  the coach gave no load: sets beyond the prescription.
- **The coach's switch.** Direct only.

### Blank load, and free logging (13 Dec 2026)

Joey's live test block had a Squat line with Sets set and Reps and Load blank
("No load yet" in the builder). He logged 60 x 3 @ RPE 5 and 100 x 2 @ RPE 6 and
got a plain repeat: no load text means no kind, so the percentage-only rule
above did not see it. The athlete rates the set by feel, so the same default
target applies.

- **Which lines.** `usesDefaultTarget` in `lib/programming/session-plan.ts`:
  `isPercentOnly` (a bare "75%") or `isBlankLoad` (nothing in the Load cell,
  not even spaces). `isPercentOnly` keeps its meaning; the sibling exists so
  its name stays true. Not fixed weights ("142.5": the coach's number), not
  capped lines, not backoffs, and not words the app cannot read ("heavy" is
  freeform, so not blank). Each is pinned by a test.
- **Same rule.** `percentLineSuggestion`: target RPE 8, same reps, +10% cap,
  one step minimum, upward only, direct mode only, Suggested marker and note.
- **Add set.** As above, after the prescription is done or once a planned row
  is dismissed. **Free logging:** an exercise with no prescription line at all
  gets the same rule on Add set, from its last logged set.
- **Waiting rows.** The logger lays every prescribed set out up front, so with
  Sets 3 the third row is already waiting after two sets are logged, and Add set
  adds a fourth behind it (no suggestion there: the suggestion only counts when
  nothing is planned, `addRow`). So `prescribeNewRows` also prices the
  untouched waiting rows of a blank-load line, from the LATEST working set,
  each time a set is logged or the latest one is corrected. A row the athlete
  has touched is never repriced; editing a suggested load drops the marker; if
  the new anchor gives nothing (RPE 8 or harder), the row goes back to
  repeating the set. Percentage-only waiting rows stay on the session-basis and
  easy-set-offer paths; fixed, capped, RPE and backoff rows are unchanged.
- **Known edge.** A failed set reprices nothing (`refreshBehind`), so a waiting
  row keeps the suggestion priced off the set before it.
- **Honest fallback.** A refused suggestion renders exactly as before: the row
  repeats the last set with no marker and no note. The only text that mentions
  a suggestion is the "suggested from" line, built from a suggestion that exists.

### Plan-relative repricing on capped lines (13 Dec 2026)

Joey's screenshot: 60% @6, 80% @8, 95% @9.5, one rep each, off a 160 kg
training max (95, 127.5, 150). Set 2 logged at 127.5 x 1 @ RPE 6. Set 3 stayed
on 150. "150 @ 9.5 only made sense if 127.5 had been RPE 8." [Fact] Nothing
repriced it, because each existing path misses it for its own reason:

- the session max is upward-only and absolute: 127.5 @ 6 estimates 143 kg, under
  the stored 160, so it prices nothing;
- the easy-set offer needs an RPE under 6 and a bare percentage line;
- `suggestLoad` refuses a target further than `MAX_SUGGESTION_SPAN` reps-to-
  failure away, and RPE 6 to 9.5 is 3.5;
- the default-target suggestion is for lines with no RPE of their own.

`lib/strength/plan-relative-suggestion.ts` is the missing path.

- **Trigger.** The last working set of the exercise this session was rated
  easier (lower RPE) than the RPE the PLAN gave the slot it filled
  (`targets[sets done - 1].rpe`), not against a fixed number. Last, not best, as
  for the easy-set offer: a failed, unrated, warm-up, cardio or zero-load set as
  the last word says nothing. RPE 6 or more (`isEstimableRpe`): under 6 is the
  easy-set offer's and anchors no estimate (F10), so the two never stack.
- **Which rows.** Untouched later working rows on a CAPPED line ("80% @8") with
  their own planned load and not already priced off today's top set (`synced`:
  stacking would count one set's evidence twice). Never a percentage-only or
  blank-load row (the default-target suggestion keeps those; no RPE was
  prescribed for them to be early against), a fixed weight, a backoff, an RPE-
  only line (no planned load to scale), a warm-up, a swapped variant (no load),
  a row the athlete has edited, or a **reference-lift** row (a percentage of
  ANOTHER lift is priced off that lift's max and never off today's sets of this
  one, as `docs/reference-lift.md` has it).
- **Which set counts as evidence** (Tweek's review, 13 Dec 2026). The set has
  to have been a fair test of the coach's number for its slot, else it says
  nothing: the slot is a CAPPED line with a load of the coach's (an RPE-only
  "@8" slot, where the athlete picks the weight, is not evidence); the set was
  lifted at no more than one plate step under that load (100 kg @ 6 where
  127.5 @ 8 was prescribed says the 100 was easy, not that 127.5 was, and
  without this guard it put the next row on 157.5, 140% of what the set
  implies); and its reps are within one of the row's (a range counts as the
  whole range), because the factor is read at the logged set's reps and five
  reps do not speak for a single (30/28 would give 160 where 34/32 gives
  157.5). Refusing was chosen over re-deriving the factor at the row's reps:
  simpler, and it errs towards the coach's number. Heavier than the coach's
  load is still evidence, and the factor is not scaled up for it.
- **Factor.** The load the logged set would have needed at the prescribed RPE,
  same reps: `(37 - to) / (37 - from)` with `from`/`to` the reps-to-failure at the
  rated and prescribed RPE. Joey's case is 34/32 = 1.0625. The row's own planned
  load times that, floored with `roundToLoadable`: 150 x 1.0625 = 159.4, so
  **157.5**. [Inference] Brzycki, the curve `suggestLoad` and the easy-set offer
  already use, so the product has one convention and a suggestion does not
  depend on the open RTS-versus-Brzycki decision (Order 26). The RTS chart would
  read 1 @ 6 as about 86% and 1 @ 8 as 92.2%, about x1.07, so 160; the 2.5 kg
  floor and the choice of curve are the gap. [SME to confirm] with Ruairi.
- **Up only.** Rated at or above the prescribed RPE changes nothing, and a
  harder-than-prescribed set never lowers a row: a tired day is the athlete's
  call (the stance of `chooseBasis`). Offered only when it clears the planned
  load by one loadable step (2.5 kg, 5 lb in pounds).
- **Reach.** At most `MAX_SUGGESTION_SPAN` (2) reps-to-failure between the rated
  and the prescribed RPE, and `MAX_PLAN_RELATIVE_UPLIFT = 0.1`: at most +10% of the
  planned load. [Fact] With the span at 2 and reps-to-failure capped at 12 the
  largest possible factor is 27/25 (+8%: 8 reps @ 6 where 8 was prescribed;
  tested over the whole grid), so the 10% cap is a backstop that does not bind
  today.
- **Presented as a suggestion, applied.** Unlike the easy-set offer (a chip beside
  the coach's number), the row's load becomes the suggestion, marked
  *Suggested*, with "suggested from RPE 6 @ 127.5 · plan 150" under it, so the
  coach's number stays on screen. The coach's RPE target (9.5) is untouched. The
  percentage label ("95%", and "95 percent of training max" when spoken) is
  cleared on a repriced row, because 157.5 is 98.4% of the 160 training max and
  the label would state the wrong thing (the same fix #197 made for session-priced
  rows). Editing the load drops the mark and the note; correcting the logged set
  back to the prescribed RPE restores 150 and the "95%" label.
- **The coach's switch.** Direct only, through `planRelativeSuggestion` in
  `lib/logging/suggestion-gate.ts`. Held shows nothing, including mid-session:
  the row remembers the coach's load (`PlannedRow.calibrated`), and when the
  switch is read as held (the app returns to the foreground) a repriced row
  goes back to it, label and all (`withoutCalibration`). A repriced row is a
  load in state, not a chip, so the render-time gate the easy-set offer has
  would not have been enough: ticking it would have logged the suggestion.
- **When the evidence goes away.** The suggestion is re-derived, never held.
  Editing the set to the prescribed RPE, to no RPE, to a different load, or to
  a **miss or a warm-up** takes it back to the coach's number (`refreshBehind`
  queues a repriced row when the set stops being evidence). Only the latest set
  of the exercise reprices rows; editing an earlier one does not.
- **Not stored.** [Fact] Nothing records on a logged set that its load was the
  app's suggestion; the set stores the load lifted and the coach's snapshot
  ("150 kg (95%)"). Accepted for now: a coach reading why a set sat above plan
  has the RPE and the snapshot, not a provenance flag.
- **Nothing stored.** Same session only, no schema change.

[Fact] **A change of meaning to know about.** A capped line ("75% @8") has meant
"stop at RPE 8", a ceiling. Joey asked for it to behave as a target the
athlete's own ratings can move: an under-rating reprices later capped rows up.
The Log row no longer spells the ceiling out ("Stop at RPE 8" now lives only in
`lineSummaries`; see `docs/programs.md`, "In the logger"), and the row's
suggestion is only ever a suggestion the athlete can overwrite. [Inference] A
coach who wrote a capped line as a hard ceiling for a heavy single may be
surprised to see a later single suggested heavier; the switch is the coach's
control, and it is per athlete, not per line.

### Recording the planned RPE on tick (13 Dec 2026)

Joey: "it should record the planned RPE on tick, it should still stay there, so
we have an idea of it, so it doesn't just randomly disappear." Before this, a
set ticked with the dashed target untouched logged `rpe: null` and its logged
row showed a dash.

- **The rule** (`rpeToLog`, `lib/logging/plan.ts`, used by `confirmSet`). On a
  tick, a row that carries a prescribed RPE (`targetRpe`: a capped or RPE line)
  and whose RPE cell the athlete did not answer logs that RPE. The logged row
  shows it solid, like a picked value.
- **What still logs none.** "Not sure" (an explicit answer, `rpeAnswered`), a
  warm-up, a failed set, cardio, a backoff row (no prescribed RPE of its own),
  and any row whose line prescribed no RPE (bare percentage, fixed weight,
  blank load). A value the athlete picks always wins, the prescribed one
  included.
- **Stored as an ordinary `rpe`.** No schema change, no marker, nothing that
  tells a tick from a pick afterwards.
- [Fact] **A recorded planned RPE is an assumption, not a judgement.** The
  athlete did not rate the set; the plan's number stands in for it. Joey
  accepted that trade-off. It feeds everything an RPE feeds: the e1RM stored on
  the set, the session max (`resolveExercise`, upward only), the next-set
  suggestion, and plan-relative repricing above; [Inference] anything else that
  reads a stored `rpe` (the athlete's RPE curve, what the coach sees on the
  set) reads it too. For plan-relative repricing it is quiet by construction: a
  tick at the planned RPE is not an under-report, so an athlete who only ticks
  never sees a repriced row. A tick-only athlete's e1RMs are the plan's
  assumptions too; where that matters (a coach reading RPE trends), the dash
  that used to mark "unrated" no longer does.

### What the switch resolves to with no coach (checked 12 Dec 2026)

[Fact] `modeForAthlete([])` is `direct` (tested), and the logger reads only
the athlete's own active link rows, so an athlete with no coach, and a coach
in their own logger, resolve to `direct` once the read lands. Held applies
only before the first successful read on a device (`UNKNOWN_SUGGESTION_MODE`),
and to a linked athlete whose coach chose it. A logger test covers the
no-link case.

### Why it cannot fight the session max

The offer needs a set under RPE 6; the session max needs one at 6 or above and
an estimate above the stored max. The offer is also only built for a row whose
target is not already `synced`, so once any set has put the line on the
session max the offer stays out of it (tested for every RPE the sheet can
log). The Add set suggestion above needs no target the session max could have
priced, so the two do not compete for a row either.

### Where prefill ranks it

The prescribed load still outranks any suggestion (rule 1 of the prefill
order), so prefill is unchanged. The offer is a field of its own on the
planned row (`PlannedRow.offer`), set where the row is priced
(`prescribeNewRows`) and turned into an ordinary suggested load only by the
athlete's tap. That is the smallest change that keeps "the marker never sits
on the coach's own number" true.

### Open with Ruairi

[Unverified] Nobody has confirmed any of these with the coach: that an easy
set should inform a percentage at all (it reverses F10's refusal of RPE under
6 for the chip and for Add set), the four-reps-in-reserve reading, the +10%
caps, the one-step threshold, the default target RPE 8 on percentage lines, blank-load lines and free logging, waiting rows of a blank-load line carrying a suggestion, a blank Reps cell taking the logged reps,
and the session max becoming upward-only. They ship as defaults and are one
constant or one condition each.
[SME to confirm] with Ruairi.

## The marker

[Fact] The mark is Ruairi's condition: "Yes - marked as a suggestion". The
`from RPE 7 @ 170` note says where the number came from; it does not say the
number is the app's to offer and the athlete's to overrule. So the load itself
carries a *Suggested* chip.

- **Where.** On the load cell of the prefilled row, straddling its top border
  (`marker` on `LoadCell`, `suggested` on `SetRow`). It sits on the border so
  the number keeps the cell, and ignores taps so the whole cell still opens
  the pad. The chip is a filled accent token with its `on-accent` label (the
  pairing the palette clears for small text), mono, upper-cased by CSS.
- **State, not a request.** `PlannedRow.suggested` is set when the row is built
  from a suggestion (`rowAfter`) or priced off today's top set
  (`prescribeNewRows`), so it works with no signal and shows no spinner,
  toast or dialog. It is separate from `note`, which also carries a backoff's
  provenance.
- **One tap overrides it.** The cell is the same 48px button as before and its
  accessible name is unchanged; the chip is its accessible description.
  Confirming the row logs the suggested load as it stands.
- **Cleared on edit.** The first change to the load clears `suggested` and the
  note together (`applyPad`). Opening the pad is not an edit; changing reps or
  RPE is not an edit of the load, so the marker stays. It does not return if
  the athlete types the suggested number back: it is theirs by then.
- **Drops when the coach's number arrives.** A prescribed load replacing a
  suggestion clears the flag, and a logged row never shows it.

[Inference] A logged set is not marked. By then the number is what the athlete
did, and the mark belongs to the prefill, not the record. Nothing about how a
set was prefilled is stored.

## Files

| File | What it holds |
| --- | --- |
| `lib/strength/suggestion.ts` | `suggestLoad`, `MAX_SUGGESTION_SPAN` |
| `lib/strength/percent-line-suggestion.ts` | Add set on a percentage-only line, `DEFAULT_TARGET_RPE_PERCENT_LINES`, `MAX_PERCENT_LINE_UPLIFT` |
| `lib/strength/easy-set-offer.ts` | The easy-set offer on percentage lines, `MAX_EASY_SET_UPLIFT`, `EASY_SET_RESERVE` |
| `lib/strength/plan-relative-suggestion.ts` | Plan-relative repricing on capped lines, `MAX_PLAN_RELATIVE_UPLIFT` |
| `lib/strength/plates.ts` | `LOADABLE_INCREMENT_KG`, `roundToLoadable` (moved here) |
| `lib/coach/suggestion-mode.ts` | Order 28: the two modes, the default, the athlete's fold over links |
| `lib/logging/suggestion-gate.ts` | The one place a suggestion enters the logger, and the switch on it |
| `lib/logging/set-targets.ts` | The seam: the prescribed target's reps and RPE (reps borrowed from the logged set when the Reps cell is blank), null when there is nothing to aim at |
| `lib/logging/plan.ts` | `PlannedRow.suggested`, set when a row is built from a suggestion; `rpeToLog`, the RPE a tick records |
| `components/logging/set-row.tsx`, `load-cell.tsx` | The *Suggested* chip on the load cell |
| `lib/coach/suggestion-mode-store.ts`, `use-suggestion-mode.ts` | Reads, the device cache, the coach's write |
| `appwrite/documents/suggestion-mode-admin.ts` | Who may set it: the coach on an active link, nobody else |
| `app/api/link/suggestions/route.ts` | POST, caller from the JWT only |
| `components/coach/suggestion-switch.tsx` | LOAD SUGGESTIONS on the Athlete View: a compact control in the page header since 16 Oct 2026 |
| `components/profile/suggestion-mode-note.tsx` | LOAD SUGGESTIONS on Profile & Settings |
