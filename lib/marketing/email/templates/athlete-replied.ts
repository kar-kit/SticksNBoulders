import { button, clipCard, commentBubbles, defineBlockEmail, firstName, headline, motion, paragraph, ukDate } from "../kit";

/**
 * An athlete replied on a clip thread (design A1 row 7a), to their coach.
 *
 * Decided by Joey, 2026-12-11 (design G1): the reply text IS shown in the body. The subject and
 * preheader stay text-free (fixed words and the athlete's first name): they show on lock screens.
 *
 * HEALTH-GATED DATA. The athlete's reply text is the athlete's health-gated data (design B2).
 * THIS TEMPLATE CANNOT CHECK CONSENT: it renders whatever `replies` it is given. The producer
 * (not built yet) must supply `replies` ONLY when the athlete's consent is held or the gate is
 * off (design B2 row 7a), and send nothing at all otherwise. Never pass an empty array as a way
 * of "withholding": the email would still say a reply exists. An email is also a copy no
 * withdrawal can recall, and the text goes to Resend: the privacy page and consent wording must
 * say so before any send (Mackey).
 *
 * `replies` is the batch's new replies from the athlete, oldest first, one to n. The count is
 * derived from it, so the producer passes the whole batch (the 15-minute window keeps it small).
 * The email shows the latest 3, each clipped to 280 characters, then "and N more in the app".
 * Blank entries are ignored; an empty array renders the card and the wording with no bubble.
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
  /** The athlete's new replies in this batch, oldest first. Health-gated: see the header. Body only. */
  replies: readonly string[];
}

export const REPLIES_SHOWN = 3;
export const REPLY_MAX = 280;

function countOf(d: AthleteRepliedData): number {
  const n = (d.replies ?? []).filter((t) => typeof t === "string" && t.trim() !== "").length;
  return Math.max(1, n);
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
  note: "Shows the athlete's actual reply text (design G1, decided by Joey 2026-12-11): the latest three in quoted bubbles, each clipped to 280 characters, then 'and N more in the app'. That text is the athlete's health-gated data and this template cannot check consent: the producer must supply replies only when consent is held or the gate is off (design B2 row 7a), otherwise send nothing. Subject and preheader stay text-free. Before any send, the privacy page and consent wording must say comment text goes to Resend. The email says To reply, open the app, and promises no reply by email: the sender and Reply-To are decided in lib/email/mail.ts (messages@sticksnboulders.co.uk, replies to CONTACT_EMAIL; design G3).",
  samples: [
    {
      id: "single-reply",
      label: "Reply",
      data: {
        athleteName: "Maya Example",
        exercise: "Back squat",
        setLabel: "Set 3, 180 kg x 1",
        sessionDate: "2026-12-08T17:30:00.000Z",
        setId: "set_example_01",
        replies: ["Thanks coach. I will brace earlier on the next set and send you another clip."],
      },
    },
    {
      id: "three-replies",
      label: "3 replies",
      data: {
        athleteName: "Maya Example",
        exercise: "Competition-pause bench press",
        setLabel: "Set 2, 112.5 kg x 2",
        sessionDate: "2026-12-07T09:05:00.000Z",
        setId: "set_example_02",
        replies: [
          "Got it, I will narrow my grip a little.",
          "Second rep felt better with the longer pause.\nI will film the next set from the side.",
          "Can we try 115 for the top set next week?",
        ],
      },
    },
    {
      id: "five-replies-long",
      label: "5 replies, one long",
      data: {
        athleteName: "Maya Example",
        exercise: "Deadlift",
        setLabel: "Set 4, 200 kg x 1",
        sessionDate: "2026-12-06T10:15:00.000Z",
        setId: "set_example_03",
        replies: [
          "Understood on the slack.",
          "I will set my hips lower next time.",
          "That cue helped a lot.",
          "Lockout felt tidy this time.",
          "Thanks for the notes. I will take a second to set my lats before the pull and keep the same breathing pattern on the heavy single. I wrote the cue on the back of my hand so I do not forget it. I will also film the warm-up sets from the side this week so you can compare the bar path with the top single, and I will send those over before Thursday so you have them for the next block.",
        ],
      },
    },
  ],
  subject,
  preheader: (d) => `${noun(d)} on a clip. Open the app to answer.`,
  reason: () => "You are getting this because an athlete you coach replied on one of their clips.",
  blocks: (d, ctx) => {
    const name = firstName(d.athleteName, "");
    const href = `${ctx.appUrl}/coach/replies/${encodeURIComponent(d.setId).replace(/'/g, "%27")}`;
    return [
      motion({ name: "athlete-replied" }),
      headline(`${noun(d)} from ${name || "your athlete"}`),
      paragraph(`${name || "Your athlete"} replied on a clip.`),
      clipCard({ title: d.exercise, meta: `${d.setLabel}, ${ukDate(d.sessionDate)}`, href }),
      ...commentBubbles({ author: name || "Your athlete", texts: d.replies ?? [], maxShown: REPLIES_SHOWN, maxLength: REPLY_MAX }),
      button({ label: "Open the thread", href }),
      paragraph("To reply, open the app.", "muted"),
    ];
  },
});
