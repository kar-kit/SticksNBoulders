import { weekStart, WEEK_TIME_ZONE } from "@/lib/strength/rollup";

/**
 * The week the Sunday summary is about, and whether it is still Sunday evening.
 *
 * The summary leaves at 18:00 Sunday, Europe/London (design D4). Everything here
 * is London wall-clock arithmetic done on calendar dates, never by adding
 * multiples of 24 hours to an instant, so the two clock changes (2027-03-28 and
 * 2027-10-31 are the next) cannot move a week by an hour.
 *
 * A week is named by its Monday, "2027-03-22", the same label `weekStart`
 * (lib/strength/rollup.ts) gives it, so the email, the rollups and this
 * agree on what a week is.
 */

export const SEND_HOUR_LONDON = 18;
/** A run later than this after Sunday 18:00 is skipped, so a Monday email never says "Sunday" (design D4). */
export const LATE_AFTER_MS = 12 * 60 * 60_000;

const DAY_MS = 86_400_000;

interface Wall {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function londonWall(instant: Date): Wall {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: WEEK_TIME_ZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute") };
}

/** The instant at which London's wall clock reads this date and time. Not for times inside a clock-change gap (18:00 never is). */
export function londonWallToInstant(year: number, month: number, day: number, hour: number, minute = 0): Date {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const w = londonWall(new Date(guess));
    const shown = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
    if (shown === target) break;
    guess += target - shown;
  }
  return new Date(guess);
}

/** "2027-03-22" for a UTC-midnight label. */
export const isoDay = (label: Date): string => label.toISOString().slice(0, 10);

/** A London Monday label ("2027-03-22") as a UTC-midnight Date, or null when it is not a Monday date. */
export function parseMonday(text: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || isoDay(date) !== text) return null;
  return date.getUTCDay() === 1 ? date : null;
}

const addDays = (label: Date, days: number): Date => new Date(label.getTime() + days * DAY_MS);

export interface WeekRun {
  /** The Monday of the week the email covers, "2027-03-22". */
  monday: string;
  /** Monday 00:00 London to the next Monday 00:00 London, as instants. The next week starts at `end`. */
  start: Date;
  end: Date;
  /** The next Monday, "2027-03-29". */
  nextMonday: string;
  /** That week's Sunday, "2027-03-28". */
  sunday: string;
  /** Sunday 18:00 London of that week, as an instant. */
  sundayEvening: Date;
}

/** The facts of the week whose Monday is `mondayLabel` (a UTC-midnight label). */
export function weekRunOf(mondayLabel: Date): WeekRun {
  const next = addDays(mondayLabel, 7);
  const sunday = addDays(mondayLabel, 6);
  const at = (label: Date, hour: number) => londonWallToInstant(label.getUTCFullYear(), label.getUTCMonth() + 1, label.getUTCDate(), hour);
  return {
    monday: isoDay(mondayLabel),
    start: at(mondayLabel, 0),
    end: at(next, 0),
    nextMonday: isoDay(next),
    sunday: isoDay(sunday),
    sundayEvening: at(sunday, SEND_HOUR_LONDON),
  };
}

/**
 * The week a run at `now` is for: the one whose Sunday 18:00 (London) most
 * recently passed. A run at Sunday 18:00:05 is for the week just ending; a
 * catch-up run on Monday 08:00 is for the same week, and is late.
 */
export function weekForRun(now: Date): WeekRun {
  const thisWeek = weekRunOf(weekStart(now));
  if (thisWeek.sundayEvening.getTime() <= now.getTime()) return thisWeek;
  return weekRunOf(addDays(weekStart(now), -7));
}

/** Whether `now` is more than 12 hours past the week's Sunday 18:00 (London). */
export function isLate(week: WeekRun, now: Date): boolean {
  return now.getTime() - week.sundayEvening.getTime() > LATE_AFTER_MS;
}

/** The same test from a row's `subject_id` (the Monday label), for the flusher. False for a label that is not a Monday. */
export function weeklyRowIsLate(subjectId: string, now: Date): boolean {
  const monday = parseMonday(subjectId);
  return monday !== null && isLate(weekRunOf(monday), now);
}
