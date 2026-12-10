import { button, clipCard, defineBlockEmail, firstName, headline, paragraph, summaryCard, ukDate, clip } from "../kit";

/**
 * Email 5 of the notifications design: "Clips ready to review", to the coach.
 * One batched email per finished workout, not one per clip.
 *
 * It is sent only while the athlete's consent is held, so it has no "withheld"
 * variant: when consent is withheld or unknown the flusher sends nothing at all
 * (design B2), because the whole email is the existence of a clip.
 *
 * The poster is the same generic drawing for every email (public/email/app,
 * from the media set). A real frame would need a per-clip, per-recipient image
 * address, which the kit's no-tracking rule forbids and which would put gated
 * video outside the consent gate. The input has no free-text field: exercise
 * names and a generated set label ("Set 3, 180 kg x 1") are all that is typed.
 */

export interface ClipEntry {
  /** "Squat". */
  exercise: string;
  /** "Set 3, 180 kg x 1". Built by the sender from numbers. */
  setLabel: string;
}

export interface ClipsReadyData {
  /** The display name; the email greets by its first word. */
  athleteName: string;
  /** The session's name as the athlete typed it: "Squat day". */
  sessionName: string;
  /** When the session finished, as an ISO instant. Only the day is shown. */
  finishedAt: string;
  /** All clips in the batch. May exceed `clips.length`; the difference is "and N more". At least one. */
  clipCount: number;
  /** The first eight are shown, in the order given. */
  clips: readonly ClipEntry[];
}

const MAX_CLIPS = 8;
const FALLBACK_ATHLETE = "An athlete";
const POSTER = { asset: "app/app-clip-poster.png" };

function sessionTitle(name: string): string {
  const flat = clip(name.replace(/\s+/g, " "), 60);
  return flat === "" ? "a session" : flat;
}

export const clipsReadyTemplate = defineBlockEmail<ClipsReadyData>({
  id: "clips-ready",
  title: "Clips ready to review",
  audience: "coach",
  sentTo: "A coach, once per finished workout with clips, only while the athlete's consent is held.",
  note: "Batched: up to eight clips listed, the rest as 'and N more'. A generic poster, never a real frame. There is no withheld version: without consent nothing is sent.",
  samples: [
    {
      id: "one-clip",
      label: "One clip",
      data: {
        athleteName: "Sam Example",
        sessionName: "Squat day",
        finishedAt: "2026-12-09T18:42:00.000Z",
        clipCount: 1,
        clips: [{ exercise: "Back squat", setLabel: "Set 3, 180 kg x 1" }],
      },
    },
    {
      id: "four-clips",
      label: "Four clips",
      data: {
        athleteName: "Alex Sample",
        sessionName: "Bench and accessories",
        finishedAt: "2026-12-09T07:15:00.000Z",
        clipCount: 4,
        clips: [
          { exercise: "Bench press", setLabel: "Set 2, 100 kg x 5" },
          { exercise: "Bench press", setLabel: "Set 4, 112.5 kg x 3" },
          { exercise: "Incline dumbbell press", setLabel: "Set 1, 32 kg x 10" },
          { exercise: "Cable row", setLabel: "Set 3, 60 kg x 12" },
        ],
      },
    },
    {
      id: "overflow",
      label: "Twelve clips (overflow)",
      data: {
        athleteName: "Jordan Fixture",
        sessionName: "Squat day",
        finishedAt: "2026-12-08T19:30:00.000Z",
        clipCount: 12,
        clips: [
          { exercise: "Back squat", setLabel: "Set 1, 140 kg x 5" },
          { exercise: "Back squat", setLabel: "Set 2, 150 kg x 5" },
          { exercise: "Back squat", setLabel: "Set 3, 160 kg x 3" },
          { exercise: "Back squat", setLabel: "Set 4, 170 kg x 2" },
          { exercise: "Pause squat", setLabel: "Set 1, 120 kg x 3" },
          { exercise: "Pause squat", setLabel: "Set 2, 120 kg x 3" },
          { exercise: "Leg press", setLabel: "Set 1, 260 kg x 10" },
          { exercise: "Leg press", setLabel: "Set 2, 260 kg x 10" },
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
    const review = `${ctx.appUrl}/coach/review`;
    const [first, ...rest] = shown;
    return [
      headline(total === 1 ? `${who} sent a clip from ${sessionTitle(d.sessionName)}` : `${who} sent ${total} clips from ${sessionTitle(d.sessionName)}`),
      paragraph(`Session finished ${ukDate(d.finishedAt)}.`, "muted"),
      clipCard({ title: first.exercise, meta: first.setLabel, href: review, poster: POSTER }),
      ...(rest.length > 0 ? [summaryCard(rest.map((c) => ({ label: c.exercise, value: c.setLabel })))] : []),
      ...(more > 0 ? [paragraph(`and ${more} more`, "muted")] : []),
      button({ label: "Review clips", href: review }),
    ];
  },
});
