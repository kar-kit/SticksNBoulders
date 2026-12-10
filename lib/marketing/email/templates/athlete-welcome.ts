import { CONTACT_EMAIL } from "../../config";
import { button, defineBlockEmail, firstName, headline, linkParagraph, paragraph, signoff, steps } from "../kit";

/**
 * Sent to an athlete the moment they redeem an early-access code and their
 * account exists. Not wired to anything yet: the trigger belongs in the signup
 * route (app/api/signup/signup.ts, after `created`), where the new account's
 * name is already in hand and the coach, if the code names one, is known.
 *
 * Fixed words and, at most, a first name in the body. The subject carries no
 * name. The coach's first name appears only when the code linked one.
 */
export interface AthleteWelcomeData {
  /** The display name they signed up with. Required and without an "@" by the signup route. */
  athleteName: string;
  /** The coach the code linked them to, or null for a code that links nobody. */
  coachName: string | null;
}

export const athleteWelcomeTemplate = defineBlockEmail<AthleteWelcomeData>({
  id: "athlete-welcome",
  title: "Welcome to early access",
  audience: "athlete",
  sentTo: "An athlete who has just created an account with an early-access code",
  note: "Warm and short. What happens next, how to log a first session, how to reach support. The coach line appears only when the code linked a coach.",
  samples: [
    { id: "default", label: "With a coach", data: { athleteName: "Sam Example", coachName: "Rae Example" } },
    { id: "no-coach", label: "No coach", data: { athleteName: "Sam Example", coachName: null } },
    { id: "long-name", label: "Long names", data: { athleteName: "Alexandria-Josephine Featherstonehaugh-Smythe", coachName: "Bartholomew-Maximilian Example" } },
  ],
  subject: () => "Welcome to the Sticks N Boulders early access programme",
  preheader: () => "Your account is ready. Here is how to log your first session.",
  reason: () => "You are getting this because you created a Sticks N Boulders account with an early-access code.",
  blocks: (d, ctx) => {
    const name = firstName(d.athleteName, "there");
    const coach = d.coachName === null ? null : firstName(d.coachName, "your coach");
    return [
      headline("Thank you for joining the early access programme"),
      paragraph(`Hi ${name}, your account is ready. Sticks N Boulders is still being built, and you are one of the first people using it, so your feedback shapes what we do next.`),
      ...(coach === null ? [] : [paragraph(`You are linked to ${coach}, so they can see the sessions you log.`)]),
      steps([
        { title: "Open the app", body: "Sign in with the email address you joined with." },
        { title: "Log your first session", body: "Tap Log, then Start a session, and add your first exercise. Today shows what is planned for you." },
        { title: "Tell us what you find", body: "Early access means rough edges. If something is confusing or broken, say so and it gets fixed." },
      ]),
      button({ label: "Open Sticks N Boulders", href: `${ctx.appUrl}/today` }),
      linkParagraph({ before: "Stuck, or something not working? Email ", label: CONTACT_EMAIL, href: `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent("Sticks N Boulders help")}`, after: " and I will reply." }, "muted"),
      signoff("Joey", "Sticks N Boulders"),
    ];
  },
});
