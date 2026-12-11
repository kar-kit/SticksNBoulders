import { appScreenshot, button, clipCard, defineBlockEmail, firstName, headline, paragraph, ukDate } from "../kit";

/**
 * An athlete replied on a clip thread (design A1 row 7a), to their coach.
 *
 * Content-free on purpose, and the type is the guard: there is no field for the
 * athlete's words, so nothing can be passed in, rendered or leaked. The athlete's
 * replies are health-gated data (design B2) and an email is a copy no
 * withdrawal can recall. The sender decides whether to send at all (consent
 * held or gate off; nothing otherwise). This template only ever states that a
 * reply exists, how many, and where to read them.
 */
export interface AthleteRepliedData {
  /** The athlete's display name. Only the first word is used. */
  athleteName: string;
  exercise: string;
  /** For example "Set 3, 180 kg x 1". */
  setLabel: string;
  /** ISO instant of the session, shown as a UK date. */
  sessionDate: string;
  /** The set the thread belongs to. Builds the link to the coach's thread route. */
  setId: string;
  /** Replies in this batch, 1 or more. */
  newCount: number;
}

function countOf(d: AthleteRepliedData): number {
  return Number.isFinite(d.newCount) ? Math.max(1, Math.floor(d.newCount)) : 1;
}

function noun(d: AthleteRepliedData): string {
  const n = countOf(d);
  return n === 1 ? "1 new reply" : `${n} new replies`;
}

/** Fixed words and, at most, the athlete's first name: it shows on lock screens. */
function subject(d: AthleteRepliedData): string {
  const name = firstName(d.athleteName, "");
  if (countOf(d) === 1) return `${name || "Your athlete"} replied on a clip`;
  return `${noun(d)} from ${name || "your athlete"} on a clip`;
}

export const athleteRepliedTemplate = defineBlockEmail<AthleteRepliedData>({
  id: "athlete-replied",
  title: "Athlete replied on a clip",
  audience: "coach",
  sentTo: "A coach, once per clip thread per 15 minutes, when their athlete replies on a clip.",
  note: "Content-free only. The input type has no text field, because the athlete's words are health-gated and must never be in an email. Sent only while the athlete's consent is held or the gate is off (design B2). The email says To reply, open the app, and promises no reply by email: the sender and Reply-To are not decided yet (design G3).",
  samples: [
    {
      id: "single-reply",
      label: "Reply",
      data: { athleteName: "Maya Example", exercise: "Back squat", setLabel: "Set 3, 180 kg x 1", sessionDate: "2026-12-08T17:30:00.000Z", setId: "set_example_01", newCount: 1 },
    },
    {
      id: "three-replies",
      label: "3 replies",
      data: { athleteName: "Maya Example", exercise: "Competition-pause bench press", setLabel: "Set 2, 112.5 kg x 2", sessionDate: "2026-12-07T09:05:00.000Z", setId: "set_example_02", newCount: 3 },
    },
  ],
  subject,
  preheader: (d) => `${noun(d)} on a clip. Open the app to read ${countOf(d) === 1 ? "it" : "them"}.`,
  reason: () => "You are getting this because an athlete you coach replied on one of their clips.",
  blocks: (d, ctx) => {
    const name = firstName(d.athleteName, "");
    const href = `${ctx.appUrl}/coach/replies/${encodeURIComponent(d.setId).replace(/'/g, "%27")}`;
    return [
      headline(`${noun(d)} from ${name || "your athlete"}`),
      paragraph(`${name || "Your athlete"} replied on a clip. Open the thread in the app to read ${countOf(d) === 1 ? "it" : "them"} and answer.`),
      clipCard({ title: d.exercise, meta: `${d.setLabel}, ${ukDate(d.sessionDate)}`, href }),
      // The coach's clip dialog with the thread beside it: the real screen over invented data (a drawn poster, no
      // footage), captioned as an example, linked to the same thread. An optional slot (ctx.appImages).
      appScreenshot({ name: "app-coach-clip-thread", href }),
      button({ label: "Open the thread", href }),
      paragraph("To reply, open the app.", "muted"),
    ];
  },
});
