import { appScreenshot, button, clipCard, defineBlockEmail, firstName, headline, paragraph, summaryCard, ukDate } from "../kit";
import { coachClipPath, COACH_REVIEW_PATH } from "@/lib/push/links";

/**
 * Email 5 of the notifications design: "Clips ready to review", to the coach.
 * One batched email per finished workout, not one per clip.
 *
 * It is sent only while the athlete's consent is held, so it has no "withheld"
 * variant: when consent is withheld or unknown the flusher sends nothing at all
 * (design B2), because the whole email is the existence of a clip.
 *
 * Links follow design D2: one clip goes to that clip (`coachClipPath`, the athlete's
 * page with the clip open), several go to the review queue (`COACH_REVIEW_PATH`).
 * Both are the same address for every coach of that athlete and carry stable ids, no
 * token. The batch lists at most five clips, then "and N more".
 *
 * Pictures (docs/email-media.md), one large one an email: a single clip shows the poster card;
 * several show the Review inbox animation, captioned as an example, instead of the card.
 * The poster is the same generic drawing for every email (public/email/app,
 * from the media set). A real frame would need a per-clip, per-recipient image
 * address, which the kit's no-tracking rule forbids and which would put gated
 * video outside the consent gate. The input has no free-text field: exercise
 * names and a generated set label ("Set 3, 180 kg x 1") are all that is typed.
 * The session name is not an input: it is athlete-typed and ungated, so it could
 * carry health words into a third-party mail log (council review, Mackey 3). The
 * email says "their session" and the date.
 */

export interface ClipEntry {
  /** The set the clip belongs to. An Appwrite id, used only for the one-clip link. */
  setId: string;
  /** "Squat". */
  exercise: string;
  /** "Set 3, 180 kg x 1". Built by the sender from numbers. */
  setLabel: string;
}

export interface ClipsReadyData {
  /** The display name; the email greets by its first word. */
  athleteName: string;
  /** The athlete's Appwrite id, for the one-clip link. An id, not a token: the same link for every coach of this athlete. */
  athleteId: string;
  /** When the session finished, as an ISO instant. Only the day is shown. */
  finishedAt: string;
  /** All clips in the batch. May exceed `clips.length`; the difference is "and N more". At least one. */
  clipCount: number;
  /** The first five are shown, in the order given. */
  clips: readonly ClipEntry[];
}

export const MAX_CLIPS = 5;
const FALLBACK_ATHLETE = "An athlete";
const POSTER = { asset: "app/app-clip-poster.png" };
// An Appwrite id. Anything else gets the review queue rather than a link built from odd text.
const ID = /^[A-Za-z0-9._-]{1,64}$/;

export const clipsReadyTemplate = defineBlockEmail<ClipsReadyData>({
  id: "clips-ready",
  title: "Clips ready to review",
  audience: "coach",
  sentTo: "A coach, once per finished workout with clips, only while the athlete's consent is held.",
  note: "Batched: up to five clips listed, the rest as 'and N more'. One clip links to that clip, several to the review queue. One clip shows the generic poster card, several show the Review inbox animation (a picture of the app with invented data, captioned as an example). Never a real frame. No session name. There is no withheld version: without consent nothing is sent.",
  samples: [
    {
      id: "one-clip",
      label: "One clip",
      data: {
        athleteName: "Sam Example",
        athleteId: "fixture-athlete-1",
        finishedAt: "2026-12-10T18:10:00.000Z",
        clipCount: 1,
        clips: [{ setId: "fixture-set-101", exercise: "Back squat", setLabel: "Set 3, 180 kg x 1" }],
      },
    },
    {
      id: "four-clips",
      label: "Four clips",
      data: {
        athleteName: "Alex Sample",
        athleteId: "fixture-athlete-2",
        finishedAt: "2026-12-10T07:20:00.000Z",
        clipCount: 4,
        clips: [
          { setId: "fixture-set-201", exercise: "Bench press", setLabel: "Set 2, 100 kg x 5" },
          { setId: "fixture-set-202", exercise: "Bench press", setLabel: "Set 4, 112.5 kg x 3" },
          { setId: "fixture-set-203", exercise: "Incline dumbbell press", setLabel: "Set 1, 32 kg x 10" },
          { setId: "fixture-set-204", exercise: "Cable row", setLabel: "Set 3, 60 kg x 12" },
        ],
      },
    },
    {
      id: "overflow",
      label: "Twelve clips (overflow)",
      data: {
        athleteName: "Morgan Fixture",
        athleteId: "fixture-athlete-4",
        finishedAt: "2026-12-10T12:40:00.000Z",
        clipCount: 12,
        clips: [
          { setId: "fixture-set-401", exercise: "Back squat", setLabel: "Set 1, 140 kg x 5" },
          { setId: "fixture-set-402", exercise: "Back squat", setLabel: "Set 2, 150 kg x 5" },
          { setId: "fixture-set-403", exercise: "Back squat", setLabel: "Set 3, 160 kg x 3" },
          { setId: "fixture-set-404", exercise: "Back squat", setLabel: "Set 4, 170 kg x 2" },
          { setId: "fixture-set-405", exercise: "Pause squat", setLabel: "Set 1, 120 kg x 3" },
          { setId: "fixture-set-406", exercise: "Pause squat", setLabel: "Set 2, 120 kg x 3" },
          { setId: "fixture-set-407", exercise: "Leg press", setLabel: "Set 1, 260 kg x 10" },
          { setId: "fixture-set-408", exercise: "Leg press", setLabel: "Set 2, 260 kg x 10" },
        ],
      },
    },
  ],
  subject: (d) => `${firstName(d.athleteName, FALLBACK_ATHLETE)} has clips to review`,
  preheader: (d) => `${firstName(d.athleteName, FALLBACK_ATHLETE)} has clips from a recent session waiting in your review queue.`,
  reason: (d) => `You are getting this because ${firstName(d.athleteName, "an athlete")} is one of your athletes and sent clips for you to review.`,
  blocks: (d, ctx) => {
    const who = firstName(d.athleteName, FALLBACK_ATHLETE);
    const shown = d.clips.slice(0, MAX_CLIPS);
    const total = Math.floor(Math.max(d.clipCount, shown.length));
    if (shown.length === 0 || total < 1) throw new Error("email clips-ready: a batch has at least one clip");
    const more = total - shown.length;
    const [first] = shown;
    // Design D2: a single clip opens that clip; several open the review queue.
    const single = total === 1 && ID.test(d.athleteId) && ID.test(first.setId);
    const href = `${ctx.appUrl}${single ? coachClipPath(d.athleteId, first.setId) : COACH_REVIEW_PATH}`;
    return [
      headline(total === 1 ? `${who} sent a clip from their session` : `${who} sent ${total} clips from their session`),
      paragraph(`Session finished ${ukDate(d.finishedAt)}.`, "muted"),
      // One large picture an email. One clip: its poster card, which opens that clip. Several: the Review inbox
      // animation (the queue the button opens), and every shown clip in the list. The animation's first frame is the
      // whole queue, so Outlook for Windows, which shows only a first frame, still has a complete picture.
      ...(total === 1
        ? [clipCard({ title: first.exercise, meta: first.setLabel, href, poster: ctx.appImages === false ? undefined : POSTER })]
        : [appScreenshot({ name: "app-clips-ready", href })]),
      ...(total === 1 ? [] : [summaryCard(shown.map((c) => ({ label: c.exercise, value: c.setLabel })))]),
      ...(more > 0 ? [paragraph(`and ${more} more`, "muted")] : []),
      button({ label: total === 1 ? "Review clip" : "Review clips", href }),
    ];
  },
});
