import { button, defineBlockEmail, firstName, headline, paragraph, signoff, summaryCard, ukTime, type SummaryRow } from "../kit";

/**
 * Sent to the coach a code was issued under, when someone redeems it. Not wired
 * to anything yet: the trigger belongs in the signup route after
 * `performSignup` reports `created` with a coach id. What the route knows at
 * that moment, and what has to be looked up, is in docs/email-kit.md.
 *
 * The athlete's first name goes in the subject (fixed words and a first name,
 * nothing else). Their email address is not in the email at all: the coach
 * sees the athlete by name on the roster, as for any linked athlete.
 */
export interface CoachAthleteJoinedData {
  /** The display name the athlete signed up with. */
  athleteName: string;
  /** The issuer's note on the code (a first name or initials, never an email), or null when none was written. */
  codeLabel: string | null;
  /** When the code was claimed, an ISO instant. */
  joinedAt: string;
  /** Unused, unexpired, unrevoked codes still issued under this coach, or null when the count is not known. */
  codesLeft: number | null;
  /** False when the athlete's account exists but linking them to this coach did not complete. */
  onRoster: boolean;
}

const codesLeftLine = (n: number): string => (n === 0 ? "None, that was the last one" : n === 1 ? "1 unused code" : `${n} unused codes`);

export const coachAthleteJoinedTemplate = defineBlockEmail<CoachAthleteJoinedData>({
  id: "coach-athlete-joined",
  title: "Athlete joined with your code",
  audience: "coach",
  sentTo: "A coach, when someone redeems an early-access code issued under them",
  note: "A short summary and a button to the roster. The code label and the codes-left row appear only when there is data for them. A second sample shows the case where the link to the roster did not complete.",
  samples: [
    { id: "default", label: "Joined, codes left", data: { athleteName: "Sam Example", codeLabel: "Gym crew", joinedAt: "2026-12-09T18:42:00.000Z", codesLeft: 3, onRoster: true } },
    { id: "last-code", label: "Last code, no label", data: { athleteName: "Maya Example", codeLabel: null, joinedAt: "2026-12-10T08:05:00.000Z", codesLeft: 0, onRoster: true } },
    { id: "not-linked", label: "Not on the roster yet", data: { athleteName: "Alexandria-Josephine Featherstonehaugh-Smythe", codeLabel: "AJ", joinedAt: "2026-12-10T08:05:00.000Z", codesLeft: null, onRoster: false } },
  ],
  subject: (d) => `${firstName(d.athleteName, "A new athlete")} has joined using your code`,
  preheader: (d) => (d.onRoster ? "They are on your roster now." : "Their account is made. The link to your roster needs a look."),
  reason: () => "You are getting this because an early-access code issued under your name was used.",
  blocks: (d, ctx) => {
    const name = firstName(d.athleteName, "A new athlete");
    const rows: SummaryRow[] = [
      { label: "Athlete", value: d.athleteName },
      ...(d.codeLabel === null || d.codeLabel.trim() === "" ? [] : [{ label: "Code label", value: d.codeLabel }]),
      { label: "Joined", value: ukTime(d.joinedAt) },
      ...(d.codesLeft === null ? [] : [{ label: "Codes left", value: codesLeftLine(d.codesLeft) }]),
    ];
    return [
      headline(`${name} has joined using your code`),
      paragraph(
        d.onRoster
          ? "They created a Sticks N Boulders account with an early-access code issued under your name, and they are on your roster now."
          : "They created a Sticks N Boulders account with an early-access code issued under your name, but the link to your roster did not complete. I will sort it out and they will appear on the roster once I have.",
      ),
      summaryCard(rows),
      ...(d.codesLeft === 0 ? [paragraph("That was your last unused code. Reply to this email if you want more.", "muted")] : []),
      button({ label: "Open your roster", href: `${ctx.appUrl}/coach/roster` }),
      signoff("Joey", "Sticks N Boulders"),
    ];
  },
});
