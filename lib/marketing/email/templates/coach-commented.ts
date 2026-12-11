import { button, clipCard, commentBubbles, defineBlockEmail, firstName, headline, motion, paragraph, ukDate } from "../kit";

/**
 * A coach commented or replied on an athlete's clip (design A1 rows 6 and 7b).
 * One email per thread and recipient per 15-minute window.
 *
 * Decided by Joey, 2026-12-11 (design G1): the comment text IS shown. The email carries the clip
 * card (poster, exercise, set label, date) and the coach's own words in quoted bubbles. Subject and
 * preheader stay text-free (fixed words and the coach's first name), because they show on lock
 * screens. Gates before any send: the privacy page and the consent wording say comment text goes
 * to Resend (Mackey), and the producer is wired.
 *
 * `comments` is the batch's new comments from the coach, oldest first, one to n. The count in the
 * headline and subject is derived from it, so a producer must pass the whole batch (the 15-minute
 * window keeps it small) and not a capped slice. The email shows the latest 3, each clipped to 280
 * characters, then "and N more in the app" for the older ones. Blank entries are ignored; an empty
 * array renders the card and the wording with no bubble.
 */
export interface CoachCommentedData {
  /** The coach's display name. Only the first word is used. */
  coachName: string;
  exercise: string;
  /** For example "Set 3, 180 kg x 1". */
  setLabel: string;
  /** ISO instant of the session, shown as a UK date. */
  sessionDate: string;
  /** The set the thread belongs to. Builds the link, so the link is the same for everyone. */
  setId: string;
  /** The coach's new comments in this batch, oldest first. Body text only: never in the subject or preheader. */
  comments: readonly string[];
  /** "comment" for an opening comment, "reply" when it answers a thread. */
  kind: "comment" | "reply";
  /**
   * The text-free body (Mackey F2, email 6 degrades like email 3): no comment text and no count, because the count derives from
   * `comments` and would still say how much the coach wrote. Sent while the athlete's health consent is not held and the gate is on.
   * `comments` is ignored when this is true.
   */
  textFree?: boolean;
}

/** How many bubbles show, and how long each may be, before "and N more in the app". */
export const COMMENTS_SHOWN = 3;
export const COMMENT_MAX = 280;

function countOf(d: CoachCommentedData): number {
  if (d.textFree === true) return 1;
  const n = (d.comments ?? []).filter((t) => typeof t === "string" && t.trim() !== "").length;
  return Math.max(1, n);
}

function noun(d: CoachCommentedData): string {
  if (d.textFree === true) return d.kind === "reply" ? "A new reply" : "A new comment";
  const n = countOf(d);
  if (d.kind === "reply") return n === 1 ? "1 new reply" : `${n} new replies`;
  return n === 1 ? "1 new comment" : `${n} new comments`;
}

/** Fixed words and, at most, the coach's first name: it shows on lock screens. */
function subject(d: CoachCommentedData): string {
  const name = firstName(d.coachName, "");
  if (countOf(d) === 1) return `${name || "Your coach"} ${d.kind === "reply" ? "replied on" : "commented on"} your clip`;
  return `${noun(d)} from ${name || "your coach"} on your clip`;
}

export const coachCommentedTemplate = defineBlockEmail<CoachCommentedData>({
  id: "coach-commented",
  title: "Your coach commented",
  audience: "athlete",
  sentTo: "An athlete, once per clip thread per 15 minutes, when a coach comments or replies on their clip.",
  note: "Shows the coach's actual comment text (design G1, decided by Joey 2026-12-11): the latest three in quoted bubbles, each clipped to 280 characters, then 'and N more in the app'. Subject and preheader stay text-free. Before any send, the privacy page and consent wording must say comment text goes to Resend. The email says To reply, open the app, and promises no reply by email: the sender and Reply-To are decided in lib/email/mail.ts (messages@sticksnboulders.co.uk, replies to CONTACT_EMAIL; design G3).",
  samples: [
    {
      id: "single-comment",
      label: "Comment",
      data: {
        coachName: "Reese Coach",
        exercise: "Back squat",
        setLabel: "Set 3, 180 kg x 1",
        sessionDate: "2026-12-08T17:30:00.000Z",
        setId: "set_example_01",
        kind: "comment",
        comments: ["Depth looks good. Brace a touch earlier on the way down and keep the bar over mid-foot."],
      },
    },
    {
      id: "single-reply",
      label: "Reply",
      data: {
        coachName: "Reese Coach",
        exercise: "Back squat",
        setLabel: "Set 3, 180 kg x 1",
        sessionDate: "2026-12-08T17:30:00.000Z",
        setId: "set_example_01",
        kind: "reply",
        comments: ["That is the right cue. Keep the upper back tight like that and we will test it with 185 next week."],
      },
    },
    {
      id: "three-comments",
      label: "3 comments",
      data: {
        coachName: "Reese Coach",
        exercise: "Competition-pause bench press",
        setLabel: "Set 2, 112.5 kg x 2",
        sessionDate: "2026-12-07T09:05:00.000Z",
        setId: "set_example_02",
        kind: "comment",
        comments: [
          "Pause was clean. Let the bar settle on your chest before you press.",
          "Elbows a little narrower on the second rep.\nSame setup next time.",
          "Good bar speed off the chest. Keep the feet planted through the whole press.",
        ],
      },
    },
    {
      id: "five-comments-long",
      label: "5 comments, one long",
      data: {
        coachName: "Reese Coach",
        exercise: "Deadlift",
        setLabel: "Set 4, 200 kg x 1",
        sessionDate: "2026-12-06T10:15:00.000Z",
        setId: "set_example_03",
        kind: "comment",
        comments: [
          "Slack out of the bar before you pull.",
          "Hips a little high off the floor.",
          "Better. Push the floor away instead of yanking.",
          "Lockout was tidy.",
          "Overall this is the best pull of the block. The setup was the same every time, the bar stayed close through the shins, and the lockout was finished without leaning back. For the next heavy single, take a second to set your lats before you start the pull, and keep the same breathing pattern you used here. Do not change anything else.",
        ],
      },
    },
  ],
  subject,
  preheader: (d) => `${noun(d)} on your ${d.kind === "reply" ? "thread" : "clip"}. Open the app to answer.`,
  reason: () => "You are getting this because your coach commented on one of your clips.",
  blocks: (d, ctx) => {
    const name = firstName(d.coachName, "");
    const href = `${ctx.appUrl}/history/clips/${encodeURIComponent(d.setId).replace(/'/g, "%27")}`;
    return [
      motion({ name: "coach-commented" }),
      headline(`${noun(d)} from ${name || "your coach"}`),
      paragraph(`${name || "Your coach"} ${d.kind === "reply" ? "replied on" : "commented on"} your clip.`),
      clipCard({ title: d.exercise, meta: `${d.setLabel}, ${ukDate(d.sessionDate)}`, href }),
      ...(d.textFree === true
        ? [paragraph("Open the app to read it.")]
        : commentBubbles({ author: name || "Your coach", texts: d.comments ?? [], maxShown: COMMENTS_SHOWN, maxLength: COMMENT_MAX })),
      button({ label: d.textFree === true ? "Open the app" : "Open the thread", href }),
      paragraph("To reply, open the app.", "muted"),
    ];
  },
});
