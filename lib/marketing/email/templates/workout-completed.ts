import { appScreenshot, button, defineBlockEmail, firstName, headline, paragraph, prBadges, statTiles, ukTime, type PrBadge } from "../kit";

/**
 * Email 3 of the notifications design: "Workout completed", to the coach when
 * an athlete finishes a session.
 *
 * The input has no field for a note, a comment or any other free text. What a
 * person typed reaches the page only as the athlete's display name (the session
 * name is not an input: it is athlete-typed and ungated, so "Rehab, knee flare up"
 * would land in a third-party mail log; council review, Mackey 3). Everything else
 * is a number or one of three PR kinds. That is the guarantee
 * behind the design's rule B2: a persistent copy in a mailbox or a mail log
 * never holds gated words.
 *
 * One real-app picture (docs/email-media.md), only when the email lists records: the PR card from the
 * athlete's finish screen, under the record list, captioned as an example (invented figures) and optional
 * (`ctx.appImages`). None for an ordinary or first session, where a record card would contradict the email.
 *
 * `clipCount` is the consent gate made visible. A clip's existence is gated
 * health data, so `null` (consent withheld or unknown) renders no clip line
 * anywhere. Never "no clips": that sentence would tell the coach something
 * about a person who has said no. `0` with consent held also renders nothing,
 * because "no clips" is not news either.
 */

export type WorkoutPrKind = "e1rm" | "weight" | "reps";

export interface WorkoutPr {
  /** "Squat". An exercise name. */
  lift: string;
  /** "180 kg x 1", unit included. */
  result: string;
  /** Same three kinds as lib/strength/pr.ts. */
  kind: WorkoutPrKind;
}

export interface WorkoutCompletedData {
  /** The display name; the email greets by its first word. */
  athleteName: string;
  /** The athlete's Appwrite id, for the link to their page. An id, not a token: the same link for every coach of this athlete. */
  athleteId: string;
  /** When the session finished, as an ISO instant. */
  finishedAt: string;
  durationMin: number;
  setCount: number;
  tonnageKg: number;
  /** Up to five are shown. Pass none for a first session: every lift is a record then, which says nothing. */
  prs: readonly WorkoutPr[];
  /** Clips on the session. `null` = consent withheld or unknown: say nothing about clips. */
  clipCount: number | null;
  firstSession: boolean;
}

const MAX_PRS = 5;
const PR_NOTE: Record<WorkoutPrKind, string> = { e1rm: "Estimated max", weight: "Heaviest yet", reps: "Rep record" };
const FALLBACK_ATHLETE = "An athlete";
// An Appwrite id. Anything else gets the roster rather than a link built from odd text.
const ATHLETE_ID = /^[A-Za-z0-9._-]{1,64}$/;

function duration(min: number): string {
  const total = Number.isFinite(min) ? Math.max(0, Math.round(min)) : 0;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`;
}

const kg = (n: number) => `${Math.round(Number.isFinite(n) ? Math.max(0, n) : 0).toLocaleString("en-GB")} kg`;
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export const workoutCompletedTemplate = defineBlockEmail<WorkoutCompletedData>({
  id: "workout-completed",
  title: "Workout completed",
  audience: "coach",
  sentTo: "A coach, once per session per coach, shortly after an athlete finishes it.",
  note: "Counts and records only: no notes and no free text beyond the athlete's first name (the session name is not used). The clip line appears only when the athlete's consent is held, and never says there are no clips.",
  samples: [
    {
      id: "big-session",
      label: "Big session, records and clips",
      data: {
        athleteName: "Sam Example",
        athleteId: "fixture-athlete-1",
        finishedAt: "2026-12-09T18:57:00.000Z",
        durationMin: 78,
        setCount: 24,
        tonnageKg: 9460,
        prs: [
          { lift: "Squat", result: "180 kg x 1", kind: "e1rm" },
          { lift: "Bench press", result: "112.5 kg x 4", kind: "reps" },
          { lift: "Romanian deadlift", result: "140 kg x 6", kind: "weight" },
        ],
        clipCount: 3,
        firstSession: false,
      },
    },
    {
      id: "ordinary",
      label: "Ordinary session, no records",
      data: {
        athleteName: "Alex Sample",
        athleteId: "fixture-athlete-2",
        finishedAt: "2026-12-09T07:15:00.000Z",
        durationMin: 52,
        setCount: 16,
        tonnageKg: 4120,
        prs: [],
        clipCount: 0,
        firstSession: false,
      },
    },
    {
      id: "clips-withheld",
      label: "Consent withheld (no clip line)",
      data: {
        athleteName: "Sam Example",
        athleteId: "fixture-athlete-1",
        finishedAt: "2026-12-07T17:05:00.000Z",
        durationMin: 66,
        setCount: 18,
        tonnageKg: 7850,
        prs: [{ lift: "Deadlift", result: "215 kg x 1", kind: "weight" }],
        clipCount: null,
        firstSession: false,
      },
    },
    {
      id: "first-session",
      label: "First ever session",
      data: {
        athleteName: "Jordan Fixture",
        athleteId: "fixture-athlete-3",
        finishedAt: "2026-12-08T19:30:00.000Z",
        durationMin: 45,
        setCount: 12,
        tonnageKg: 2980,
        prs: [],
        clipCount: null,
        firstSession: true,
      },
    },
  ],
  subject: (d) => {
    const who = firstName(d.athleteName, FALLBACK_ATHLETE);
    return d.firstSession ? `${who} finished their first session` : `${who} finished a session`;
  },
  preheader: (d) => {
    const who = firstName(d.athleteName, FALLBACK_ATHLETE);
    return d.firstSession ? `${who} has logged their first session. Sets, tonnage and time inside.` : `${who} has finished a session. Sets, tonnage and time inside.`;
  },
  reason: (d) => `You are getting this because ${firstName(d.athleteName, "an athlete")} is one of your athletes and has finished a session.`,
  blocks: (d, ctx) => {
    const who = firstName(d.athleteName, FALLBACK_ATHLETE);
    const prs: PrBadge[] = d.firstSession ? [] : d.prs.slice(0, MAX_PRS).map((r) => ({ lift: r.lift, result: r.result, note: PR_NOTE[r.kind] }));
    const clips = d.clipCount !== null && d.clipCount > 0 ? Math.floor(d.clipCount) : 0;
    const page = ATHLETE_ID.test(d.athleteId) ? `${ctx.appUrl}/coach/athletes/${d.athleteId}` : `${ctx.appUrl}/coach/roster`;
    return [
      headline(`${who} finished a session`),
      paragraph(`Finished ${ukTime(d.finishedAt)}.`, "muted"),
      // Stacked on a phone: three tiles side by side are too narrow for "1 h 18 min" and "9,460 kg" at this size.
      statTiles(
        [
          { label: "Time", value: duration(d.durationMin) },
          { label: "Sets", value: String(Math.max(0, Math.round(d.setCount))) },
          { label: "Tonnage", value: kg(d.tonnageKg) },
        ],
        { stack: true },
      ),
      ...(d.firstSession ? [paragraph("This is their first session in the app.")] : []),
      ...(prs.length > 0 ? [paragraph(`${prs.length} new personal ${plural(prs.length, "record", "records")} in this session.`), prBadges(prs), appScreenshot({ name: "app-pr-celebration", href: page })] : []),
      ...(clips > 0 ? [paragraph(`${who} attached ${clips} ${plural(clips, "clip", "clips")} to this session.`)] : []),
      button({ label: "Open athlete page", href: page }),
    ];
  },
});
