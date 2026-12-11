import { CONTACT_EMAIL } from "../../config";
import { button, defineBlockEmail, firstName, headline, linkParagraph, motion, paragraph, signoff, steps, strongParagraph } from "../kit";

/**
 * Sent to an athlete the moment they redeem an early-access code and their
 * account exists. Not wired to anything yet: the trigger belongs in the signup
 * route (app/api/signup/signup.ts, after `created`), where the new account's
 * name is already in hand and the coach, if the code names one, is known.
 *
 * Fixed words and, at most, a first name in the body. The subject carries no
 * name. The coach's first name, "they can see the sessions you log" and the
 * line about Today showing the plan appear only when the link is `linked` or
 * `already-linked`: a `linked-not-visible` coach sees nothing yet (signup.ts),
 * and the program row exists only for an athlete with a coach.
 *
 * No app picture: Joey's review (2026-12-11) kept the example screenshot in the coach's
 * "athlete joined" email only.
 *
 * Carries the one disclosure line (design G5): which emails will come and how
 * to switch them off. It names kinds, never a time or a person's data beyond the
 * coach's first name, which the email already shows.
 *
 * Promotion-free on purpose (design E4): a test bans upgrade, refer, offer and
 * the like, so this stays a service message.
 */
export type WelcomeLinkStatus = "linked" | "already-linked" | "linked-not-visible";

export interface AthleteWelcomeData {
  /** The display name they signed up with. Required and without an "@" by the signup route. */
  athleteName: string;
  /** The coach the code linked them to, or null for a code that links nobody. */
  coachName: string | null;
  /** How the link to that coach ended, as `performSignup` reports it. Null when the code links nobody. */
  linkStatus: WelcomeLinkStatus | null;
}

/** True only when the coach can see what the athlete logs, so the email may say so. */
export const coachCanSee = (d: AthleteWelcomeData): boolean => d.coachName !== null && (d.linkStatus === "linked" || d.linkStatus === "already-linked");

export const athleteWelcomeTemplate = defineBlockEmail<AthleteWelcomeData>({
  id: "athlete-welcome",
  title: "Welcome to early access",
  audience: "athlete",
  sentTo: "An athlete who has just created an account with an early-access code",
  note: "Warm and short. What happens next, how to log a first session, how to reach support. The coach line and the line about Today appear only when the link is linked or already-linked, never when the coach cannot see the athlete yet.",
  samples: [
    { id: "default", label: "With a coach", data: { athleteName: "Sam Example", coachName: "Reese Coach", linkStatus: "linked" } },
    { id: "no-coach", label: "No coach", data: { athleteName: "Sam Example", coachName: null, linkStatus: null } },
    { id: "long-name", label: "Long names", data: { athleteName: "Alexandria-Josephine Featherstonehaugh-Smythe", coachName: "Bartholomew-Maximilian Example", linkStatus: "already-linked" } },
  ],
  subject: () => "Welcome to the Sticks N Boulders early access programme",
  preheader: () => "Your account is ready. Here is how to log your first session.",
  reason: () => "You are getting this because you created a Sticks N Boulders account with an early-access code.",
  blocks: (d, ctx) => {
    const name = firstName(d.athleteName, "there");
    const coach = coachCanSee(d) ? firstName(d.coachName as string, "your coach") : null;
    return [
      motion({ name: "athlete-welcome" }),
      headline("Thank you for joining the early access programme"),
      paragraph(`Hi ${name}, your account is ready. Sticks N Boulders is still being built, and you are one of the first people using it, so your feedback shapes what we do next.`),
      ...(coach === null ? [] : [strongParagraph({ before: "You are linked to ", strong: coach, after: ", so they can see the sessions you log." })]),
      steps([
        { title: "Open the app", body: "Sign in with the email address you joined with." },
        { title: "Log your first session", body: `Tap Log, then Start a session, and add your first exercise.${coach === null ? "" : " Today shows what is planned for you."}` },
        { title: "Tell us what you find", body: "Early access means rough edges. If something is confusing or broken, say so and it gets fixed." },
      ]),
      button({ label: "Open Sticks N Boulders", href: `${ctx.appUrl}/today` }),
      // The one place the app says which emails it sends (design G5). The rest are transactional and carry the footer link.
      paragraph(
        `${coach === null ? "We will email you a short summary on Sunday evenings if you trained that week, and when someone replies in a clip thread." : `We will email you when ${coach} changes your program or comments on one of your clips, and a short summary on Sunday evenings if you trained that week.`} You can switch any of these off in the app, under Me, then Email, or with the link at the bottom of any of them.`,
      ),
      linkParagraph({ before: "Stuck, or something not working? Email ", label: CONTACT_EMAIL, href: `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent("Sticks N Boulders help")}`, after: " and I will reply." }, "muted"),
      signoff("Joey", "Sticks N Boulders"),
    ];
  },
});
