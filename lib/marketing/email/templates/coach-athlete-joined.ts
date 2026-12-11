import { appScreenshot, button, defineBlockEmail, firstName, headline, motion, paragraph, signoff, summaryCard, ukTime } from "../kit";

/**
 * Sent to the coach a code was issued under, when someone redeems it and the
 * athlete is linked so that the coach can see them. Not wired to anything yet: the
 * trigger belongs in the signup route after `performSignup` reports `created` with
 * a coach id and link status `linked` (design A1 row 1a). There is deliberately no
 * variant for a link that did not complete, or that completed with the coach unable
 * to see the athlete (`linked-not-visible`): the design says send nothing then, and
 * a failed link is for Joey to learn about through a log or an alert to himself,
 * not for a coach to be told about by email. What the route knows at the trigger,
 * and what has to be looked up, is in docs/email-kit.md.
 *
 * The athlete's first name goes in the subject (fixed words and a first name,
 * nothing else). Their email address is not in the email at all: the coach sees the
 * athlete by name on the roster, as for any linked athlete. The issuer's note on the
 * code (its label) and the count of unused codes are not in it either: the label is
 * Joey's private note and no coach can read access codes today, and the count is not
 * an allowance (council review 2026-12-11: Mackey 2, Wendy 8).
 *
 * One real-app picture (docs/email-media.md): the coach Roster, invented athletes and
 * figures, captioned as an example and linked to the roster. It is an optional slot
 * (`ctx.appImages`), so the email is whole without it.
 */
export interface CoachAthleteJoinedData {
  /** The display name the athlete signed up with. */
  athleteName: string;
  /** When the code was claimed, an ISO instant. */
  joinedAt: string;
}

export const coachAthleteJoinedTemplate = defineBlockEmail<CoachAthleteJoinedData>({
  id: "coach-athlete-joined",
  title: "Athlete joined with your code",
  audience: "coach",
  sentTo: "A coach, when someone redeems an early-access code issued under them and is linked so that the coach can see them",
  note: "A short summary and a button to the roster. Sent only when the athlete is linked (design row 1a); there is no variant for a link that failed, because the design says to send nothing then. No code label and no count of unused codes: both were cut after the council review.",
  samples: [
    { id: "default", label: "Joined", data: { athleteName: "Sam Example", joinedAt: "2026-11-23T09:10:00.000Z" } },
    { id: "long-name", label: "Long name", data: { athleteName: "Alexandria-Josephine Featherstonehaugh-Smythe", joinedAt: "2026-12-10T08:05:00.000Z" } },
  ],
  subject: (d) => `${firstName(d.athleteName, "A new athlete")} has joined using your code`,
  preheader: () => "They are on your roster now.",
  reason: () => "You are getting this because an early-access code issued under your name was used.",
  blocks: (d, ctx) => {
    const name = firstName(d.athleteName, "A new athlete");
    return [
      motion({ name: "coach-athlete-joined" }),
      headline(`${name} has joined using your code`),
      paragraph("They created a Sticks N Boulders account with an early-access code issued under your name, and they are on your roster now."),
      summaryCard([
        { label: "Athlete", value: d.athleteName },
        { label: "Joined", value: ukTime(d.joinedAt) },
      ]),
      appScreenshot({ name: "app-coach-roster", href: `${ctx.appUrl}/coach/roster` }),
      button({ label: "Open your roster", href: `${ctx.appUrl}/coach/roster` }),
      signoff("Joey", "Sticks N Boulders"),
    ];
  },
});
