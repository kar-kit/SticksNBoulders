import { appScreenshot, button, clip, clipCard, commentBubble, defineBlockEmail, firstName, headline, paragraph, ukDate } from "../kit";

/**
 * A coach commented or replied on an athlete's clip (design A1 rows 6 and 7b).
 * One email per thread and recipient per 15-minute window, so the input carries
 * a count. Content-free by default: `snippet: null` shows nothing the coach
 * wrote. Whether a snippet is ever sent is Joey's decision (design G1), so the
 * snippet sample is a variant, not the default.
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
  /** Comments in this batch, 1 or more. */
  newCount: number;
  /** "comment" for an opening comment, "reply" when it answers a thread. */
  kind: "comment" | "reply";
  /** A short excerpt of the coach's own words. Clipped to 140 characters. Null or absent: no comment text anywhere. */
  snippet?: string | null;
}

const SNIPPET_MAX = 140;

function countOf(d: CoachCommentedData): number {
  return Number.isFinite(d.newCount) ? Math.max(1, Math.floor(d.newCount)) : 1;
}

function noun(d: CoachCommentedData): string {
  const n = countOf(d);
  if (d.kind === "reply") return n === 1 ? "1 new reply" : `${n} new replies`;
  return n === 1 ? "1 new comment" : `${n} new comments`;
}

function snippetOf(d: CoachCommentedData): string | null {
  const s = d.snippet ? clip(d.snippet, SNIPPET_MAX) : "";
  return s === "" ? null : s;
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
  note: "Content-free by default: coach first name, exercise, set, date and a count. The snippet variant is a pending decision (design G1) and shows the coach's words, clipped to 140 characters. The email says To reply, open the app, and promises no reply by email: the sender and Reply-To are not decided yet (design G3).",
  samples: [
    {
      id: "single-comment",
      label: "Comment",
      data: { coachName: "Reese Coach", exercise: "Back squat", setLabel: "Set 3, 180 kg x 1", sessionDate: "2026-12-08T17:30:00.000Z", setId: "set_example_01", newCount: 1, kind: "comment", snippet: null },
    },
    {
      id: "single-reply",
      label: "Reply",
      data: { coachName: "Reese Coach", exercise: "Back squat", setLabel: "Set 3, 180 kg x 1", sessionDate: "2026-12-08T17:30:00.000Z", setId: "set_example_01", newCount: 1, kind: "reply", snippet: null },
    },
    {
      id: "three-comments",
      label: "3 comments",
      data: { coachName: "Reese Coach", exercise: "Competition-pause bench press", setLabel: "Set 2, 112.5 kg x 2", sessionDate: "2026-12-07T09:05:00.000Z", setId: "set_example_02", newCount: 3, kind: "comment", snippet: null },
    },
    {
      id: "with-snippet",
      label: "Snippet",
      data: {
        coachName: "Reese Coach",
        exercise: "Back squat",
        setLabel: "Set 3, 180 kg x 1",
        sessionDate: "2026-12-08T17:30:00.000Z",
        setId: "set_example_01",
        newCount: 1,
        kind: "comment",
        snippet: "Depth looks good. Brace a touch earlier on the way down and keep the bar over mid-foot.",
      },
    },
  ],
  subject,
  preheader: (d) => `${noun(d)} on your ${d.kind === "reply" ? "thread" : "clip"}. Open the app to read ${countOf(d) === 1 ? "it" : "them"}.`,
  reason: () => "You are getting this because your coach commented on one of your clips.",
  blocks: (d, ctx) => {
    const name = firstName(d.coachName, "");
    const snippet = snippetOf(d);
    const href = `${ctx.appUrl}/history/clips/${encodeURIComponent(d.setId).replace(/'/g, "%27")}`;
    return [
      headline(`${noun(d)} from ${name || "your coach"}`),
      paragraph(`${name || "Your coach"} ${d.kind === "reply" ? "replied on" : "commented on"} your clip. Open it in the app to read ${countOf(d) === 1 ? "it" : "them"} and answer.`),
      clipCard({ title: d.exercise, meta: `${d.setLabel}, ${ukDate(d.sessionDate)}`, href }),
      ...(snippet ? [commentBubble({ author: name || "Your coach", text: snippet, when: countOf(d) > 1 ? "latest" : undefined, maxLength: SNIPPET_MAX })] : []),
      // Coach feedback as the athlete sees it: the real screen over invented data, captioned as an example,
      // linked to the same thread. An optional slot (ctx.appImages).
      appScreenshot({ name: "app-feedback", href }),
      button({ label: "Open the thread", href }),
      paragraph("To reply, open the app.", "muted"),
    ];
  },
});
