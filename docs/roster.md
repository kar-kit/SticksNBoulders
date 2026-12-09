# Roster (Order 24)

The coach's landing page, blueprint 10. A computed "needs you" list, then one
dense sortable row per linked athlete. No charts.

## Where the numbers come from

Every read is the coach's own Appwrite session through the athletes' circle
teams. No server key, no new tables, nothing written.

| Column | Read | Note |
| --- | --- | --- |
| This week: sessions | `sessions`, finished, started in this London week | one row per session; a count of rows, not a GROUP BY over sets |
| This week: sets | `stats_rollups` for this `week_start`, summed across lifts | working sets only, same rule as the rollups. Cardio (F23) is never a set: it has no rollup. A cardio-only session still counts in "sessions" -- it was one |
| Videos | `sets` with a clip, minus this coach's `set_reviews` | the Review Queue's own two reads |
| Bodyweight | `bodyweight_entries`, last 21 days; newest-ever for anyone with none | trend from `lib/bodyweight`'s window rule |
| Block | `fetchProgramSignals` | the athlete's live published program, decided in `lib/coach/program-signals.ts` (Order 19) |

One query per table for every athlete (`equal()` takes an array). The only
per-athlete calls are the circle check (`canSeeCircle`) and the rare
"newest weigh-in ever".

**Next comp** is in the blueprint and not built: there is no meet or
weight-class data in the MVP (comp planning is February 2027).

## The triggers

All in `lib/coach/roster-triggers.ts`, thresholds in `TRIGGER_RULES`. Every rule
and threshold is **[Inference]** from Ruairi's complaints, not from watching him
work. The one **[Fact]** is the order's first place: videos lead, because his
review day is "Watch videos, analyse weaknesses and then adjust program
accordingly" (his form answer, 6 Oct 2026). Blueprint 10's question on the rest
of his review day is still open.

| Trigger | Rule | Live now? |
| --- | --- | --- |
| Videos | ≥1 clip this coach hasn't cleared, any age | yes |
| Unprompted RPE 10 | an RPE 10 where the prescription asked for less, in the last 7 days | yes, from `fetchProgramSignals` |
| Missed sessions | ≥1 prescribed session this week whose day passed with nothing logged, **not counting a day inside the athlete's call-in sick** (F31) | yes, from `fetchProgramSignals` |
| No bodyweight | last weigh-in more than 7 days ago; never-logged once linked over 7 days | yes |
| Weight-class drift near a meet | in the blueprint | not built, no meet data |

Order on screen (`KIND_ORDER`): videos, unprompted max, missed sessions,
bodyweight; then by name. Videos first is [Fact] (above); the order of the other
three is [Inference] and unchanged. An athlete whose circle the coach can't see
yet fires nothing, because every read for them came back empty and none of that
is a fact about them.

## Not training (F31)

An athlete whose call-in covers the coach's today (`sickNow`) gets a **Not training**
mark beside their name in the table, and a **Not training** heading under Needs you
lists them with their dates and note, linking to the Athlete View. It is
information, not a to-do, so it is not a Needs-you item and the heading is
absent when nobody is. The read (`fetchSickDays`, one query for the whole
roster, a week back) is an improvement, not a dependency: if it fails the
Roster loads as it always did. Today is the coach's calendar day, so an athlete
a day ahead or behind shows a day early or late. docs/call-in-sick.md.

## Order 19 wiring

`fetchProgramSignals` in `lib/coach/roster-store.ts` reads the programs, weeks,
days, sessions and RPE 10 sets for every athlete at once, through the coach's
session, and `computeProgramSignals` in `lib/coach/program-signals.ts` turns
them into one `ProgramSignals` per athlete (block label, missed sessions this
week, recent unprompted RPE 10 sets). The rules and the Block column consume it;
the unit tests cover both rules and the computation.

## From review to the program

Ruairi's order is videos, then weaknesses, then the program. The Roster leads
with videos; the last step is now one link from either place a weakness is
seen: **Adjust program** under each clip in the Review Queue (with the line the
set was logged against, so the editor opens on that week and day) and in Athlete
View's "This block" (their current program). Both go through
`/coach/programs?athlete=<id>`, which checks the coach's active link first and
falls back to the current program, then their programs, then an empty state
(`docs/review-queue.md`, "Prescribed, and Adjust program"). Athlete View's
"This block" used to say "No program yet" for everyone; it no longer claims
anything it has not read. Progress against the block is still not shown there.

[Fact] `scripts/e2e-roster.mts` still checks "no block until the Program Editor
exists" (`joeyText.includes("No block")`), and the editor exists. [Inference]
The check should still pass, because the script writes no program for its
fixture athlete; the label is stale, not the assertion. Not edited, since it
can only be proved against the live instance.

## Testing

- `npm test`: trigger rules, row building, sorting, and the screen's loading,
  empty, linked, not-visible, failed and revoked states.
- `npm run e2e:roster` (needs a running app, `E2E_BASE_URL`): the columns
  through a real coach session, needs-you, sorting, 1280 fit, a live unlink,
  and a stranger seeing nothing.
