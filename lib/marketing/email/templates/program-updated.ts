import { appScreenshot, button, clip, defineBlockEmail, firstName, headline, paragraph, steps, summaryCard, type Block } from "../kit";

/**
 * Email 2, "Program updated", to the athlete (docs: Email Notifications Design,
 * A1 row 2). Sent when a coach publishes a program or a week, or edits a week
 * that is already published. A draft edit sends nothing, and that decision
 * belongs to the producer, not to this file.
 *
 * The input is deliberately closed. It has names, a count, a week number, a date
 * and day names, and no field for a message, a note or a prescription: the coach
 * wrote those for the athlete's screen, and an email is a copy nobody can recall
 * (B2). program-updated.test.ts pins the key list so a free-text field cannot be
 * added without that test failing.
 */
export type ProgramChange = "block-published" | "week-published" | "week-edited";

export interface ProgramUpdatedData {
  coachName: string;
  athleteName: string;
  programName: string;
  change: ProgramChange;
  /** The week that changed, or the first week of a block. Counted from 1. */
  weekNumber: number;
  /** Training days in that week. */
  trainingDays: number;
  /** The first day affected, as `YYYY-MM-DD` (or any ISO instant). Read as a UK calendar day. */
  firstDay: string;
  /** The first day affected is today, so the button goes to Today rather than the week. */
  startsToday?: boolean;
  /** Names of the days in the changed week, day names only. At most six are shown. */
  dayNames?: readonly string[];
}

const MAX_DAYS = 6;

const oneLine = (text: string, max: number): string => clip(text.replace(/\s+/g, " ").trim(), max);

/** "Monday 14 Dec", the UK calendar day of an ISO date or instant, or null when it cannot be read. */
function ukDay(iso: string): string | null {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00Z`) : new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "long", day: "numeric", month: "short" }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")}`;
}

const wholeNumber = (n: number, min: number, max: number): boolean => Number.isInteger(n) && n >= min && n <= max;

function daysLabel(n: number): string {
  if (!wholeNumber(n, 0, 7)) return "";
  if (n === 0) return "no training days";
  return n === 1 ? "1 training day" : `${n} training days`;
}

function words(d: ProgramUpdatedData) {
  const coach = firstName(d.coachName, "Your coach");
  const athlete = firstName(d.athleteName, "there");
  const week = wholeNumber(d.weekNumber, 1, 99) ? `Week ${d.weekNumber}` : null;
  const day = ukDay(d.firstDay);
  return { coach, athlete, week, day };
}

export const programUpdatedTemplate = defineBlockEmail<ProgramUpdatedData>({
  id: "program-updated",
  title: "Program updated",
  audience: "athlete",
  sentTo: "An athlete whose coach publishes a program or a week, or edits a week that is already published. Draft edits send nothing.",
  note: "Names, a week, a count and a date only: no message, no prescriptions, no athlete data. The button goes to Today when the first day is today, otherwise to the week. An edit says what kind of change it was in words, because no diff exists.",
  samples: [
    {
      id: "block-published",
      label: "New block",
      data: {
        coachName: "Rae Coach",
        athleteName: "Sam Example",
        programName: "Winter Strength Block",
        change: "block-published",
        weekNumber: 1,
        trainingDays: 4,
        firstDay: "2026-12-14",
        dayNames: ["Squat and bench", "Deadlift and rows", "Bench and accessories", "Squat volume"],
      },
    },
    {
      id: "week-published",
      label: "New week",
      data: {
        coachName: "Rae Coach",
        athleteName: "Sam Example",
        programName: "Winter Strength Block",
        change: "week-published",
        weekNumber: 3,
        trainingDays: 3,
        firstDay: "2026-12-10",
        startsToday: true,
        dayNames: ["Heavy squat", "Bench and rows", "Deadlift"],
      },
    },
    {
      id: "week-edited",
      label: "Edited week",
      data: {
        coachName: "Rae Coach",
        athleteName: "Sam Example",
        programName: "Winter Strength Block",
        change: "week-edited",
        weekNumber: 2,
        trainingDays: 4,
        firstDay: "2026-12-15",
      },
    },
    {
      id: "long-names",
      label: "Long names",
      data: {
        coachName: "Alexandria-Josephine Featherstonehaugh-Smythe",
        athleteName: "Maximilian-Bartholomew",
        programName: "Competition Preparation Peaking Block for the Spring Regional Championships, Phase Two",
        change: "block-published",
        weekNumber: 1,
        trainingDays: 6,
        firstDay: "2027-01-04",
        dayNames: [
          "Competition-pause bench and close-grip accessories",
          "Squat singles and tempo work",
          "Deadlift off the floor",
          "Overhead press and upper back",
          "Front squat and lunges",
          "Bench volume",
          "A seventh day that must not show",
        ],
      },
    },
  ],
  subject: (d) => {
    const { coach, week } = words(d);
    if (d.change === "block-published") return `${coach} published your new program`;
    if (d.change === "week-published") return `${coach} published ${week ?? "a new week"}`;
    return `${coach} updated ${week ?? "your program"}`;
  },
  preheader: (d) => {
    const { athlete, week, day } = words(d);
    if (d.change === "week-edited") return `${athlete}, have a look before your next session.`;
    const what = d.change === "block-published" ? "your new program is ready" : `${week ?? "your new week"} is ready`;
    return day ? `${athlete}, ${what}. First session ${day}.` : `${athlete}, ${what} in the app.`;
  },
  reason: () => "You are getting this because your coach publishes and updates your program on Sticks N Boulders.",
  blocks: (d, ctx) => {
    const { coach, athlete, week, day } = words(d);
    const out: Block[] = [];

    if (d.change === "block-published") out.push(headline("Your new program is live"));
    else if (d.change === "week-published") out.push(headline(week ? `${week} is live` : "A new week is live"));
    else out.push(headline(week ? `${week} has changed` : "Your week has changed"));

    if (d.change === "block-published") out.push(paragraph(`Hi ${athlete}, ${coach} has published a new program for you. It is ready in the app now.`));
    else if (d.change === "week-published") out.push(paragraph(`Hi ${athlete}, ${coach} has published ${week ?? "a new week"} of your program. It is ready in the app now.`));
    else {
      out.push(paragraph(`Hi ${athlete}, ${coach} has changed ${week ?? "a week"} of your program, which was already live. The new version is in the app now.`));
      out.push(paragraph("This email cannot list what changed, so have a look before your next session.", "muted"));
    }

    const rows = [{ label: "Program", value: oneLine(d.programName, 80) || "Your program" }];
    const size = daysLabel(d.trainingDays);
    const weekValue = [week, size].filter(Boolean).join(", ");
    if (weekValue) rows.push({ label: d.change === "block-published" ? "First week" : "Week", value: weekValue });
    if (day) rows.push({ label: d.change === "week-edited" ? "First day changed" : "First session", value: day });
    out.push(summaryCard(rows));

    const days = (d.dayNames ?? [])
      .map((name) => oneLine(name, 40))
      .filter((name) => name !== "")
      .slice(0, MAX_DAYS);
    if (days.length > 0) {
      out.push(paragraph(d.change === "block-published" ? "The first week:" : week ? `In ${week}:` : "In the week:", "muted"));
      out.push(steps(days.map((title) => ({ title }))));
    }

    // The same address for the picture and the button.
    const href = d.startsToday ? `${ctx.appUrl}/today` : `${ctx.appUrl}/today/program`;
    // My program, from the media set: the real screen over invented data, captioned as an example. An optional slot.
    out.push(appScreenshot({ name: "app-my-program", href }));
    out.push(button({ label: d.startsToday ? "Open today" : "See your week", href }));

    const named = firstName(d.coachName, "");
    out.push(paragraph(`This is an automatic note from Sticks N Boulders. The program comes from your coach${named ? `, ${named}` : ""}.`, "small"));
    return out;
  },
});
