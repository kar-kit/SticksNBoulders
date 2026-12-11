import { appScreenshot, button, defineBlockEmail, firstName, headline, paragraph, prBadges, statTiles, summaryCard, weekChart, type PrBadge, type StatTile, type SummaryRow } from "../kit";

/**
 * Email 4, "Your week": the Sunday 18:00 (Europe/London) summary to an athlete.
 * Weeks run Monday to Sunday in London time, as the rollups do
 * (lib/strength/rollup.ts). Every figure is a number the app can compute from
 * the week's sets and sessions (lib/email/weekly-input.ts builds this input).
 *
 * The input has no free-text body, no notes, no bodyweight, no comment text and
 * no clip data, by construction: the only strings are a first name, a lift name
 * and a session name, and the subject and preheader use at most the first name.
 * That is rule B2 row 4 of the design (docs/email-kit.md, "Subjects and preheaders").
 */

export type WeeklyPrKind = "e1rm" | "weight" | "reps";
export type WeeklyDay = "Monday" | "Tuesday" | "Wednesday" | "Thursday" | "Friday" | "Saturday" | "Sunday";

export interface WeeklyPr {
  /** The exercise name, "Squat". */
  lift: string;
  loadKg: number;
  reps: number;
  kind: WeeklyPrKind;
  /** The estimate behind an "e1rm" record. */
  e1rmKg?: number | null;
}

export interface WeeklyTopSet {
  loadKg: number;
  reps: number;
}

/** Monday to Sunday tonnage in kilos, in that order. */
export type DayTonnage = readonly [number, number, number, number, number, number, number];

export interface WeeklySummaryData {
  athleteName: string;
  /** The Monday and Sunday of the week, "2026-12-07" and "2026-12-13". */
  weekStart: string;
  weekEnd: string;
  /** Finished sessions that week. A week with none is never sent. */
  sessions: number;
  /**
   * Sessions the program planned for the week. Null when unknown (no program, or no plan for that week).
   *
   * [Unverified source] Nothing defines where "planned" comes from yet. The tiles show "of N planned"
   * and the summary line says "You did 1 of 3 planned sessions", so a wrong N is a wrong claim to the
   * athlete. The wiring PR must define it (for example the training days in that week's published
   * program, `docs/programs.md`) and check the program was published, or pass null so neither line appears.
   */
  sessionsPlanned: number | null;
  /** Working sets, warm-ups excluded, the way the rollups count them. */
  sets: number;
  /** Equals the sum of `dayTonnageKg`. */
  tonnageKg: number;
  /** Tonnage against the week before, as a signed percentage (12 is +12%). Null when there is nothing to compare with. */
  changePct: number | null;
  /** True for an athlete's first week with a logged session. */
  firstWeek: boolean;
  dayTonnageKg: DayTonnage;
  /** Up to five. More are cut. */
  prs: readonly WeeklyPr[];
  /** The heaviest set of the week per competition lift. Null for a lift not trained. */
  topSets: { squat: WeeklyTopSet | null; bench: WeeklyTopSet | null; deadlift: WeeklyTopSet | null };
  next: { day: WeeklyDay; name: string } | null;
}

export const MAX_PRS = 5;
const DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "+12%", "-8%", "0%". Null for nothing to compare with (null, NaN, infinite). A plain hyphen, never a dash. */
export function formatChange(pct: number | null | undefined): string | null {
  if (typeof pct !== "number" || !Number.isFinite(pct)) return null;
  const rounded = Math.round(pct);
  if (rounded === 0) return "0%";
  return rounded > 0 ? `+${rounded}%` : `-${Math.abs(rounded)}%`;
}

/** "5,400", with the thousands grouped by hand so the runtime's locale cannot change it. */
export function formatKgTotal(kg: number): string {
  return String(Math.max(0, Math.round(kg))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** "180 kg", "142.5 kg": at most one decimal, no trailing zero. */
export function formatLoad(kg: number): string {
  return `${Math.round(kg * 10) / 10} kg`;
}

/** "5.4t" for a bar label, "0" for a rest day. */
export function formatTonnes(kg: number): string {
  return kg <= 0 ? "0" : `${(kg / 1000).toFixed(1)}t`;
}

const count = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0);
/** A name typed by a person, as one short line: no control characters or angle brackets, at most `max` characters. */
const oneLine = (value: string, max: number): string => [...value.replace(/[<>]/g, "").replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim()].slice(0, max).join("").trimEnd();
const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

function parseDay(iso: string): { d: number; m: number; y: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return m >= 1 && m <= 12 && d >= 1 && d <= 31 ? { d, m, y } : null;
}

/** "7 to 13 Dec 2026", "30 Nov to 6 Dec 2026", "28 Dec 2026 to 3 Jan 2027". Null for a date it cannot read. */
export function weekRange(startIso: string, endIso: string): string | null {
  const a = parseDay(startIso);
  const b = parseDay(endIso);
  if (!a || !b) return null;
  if (a.y !== b.y) return `${a.d} ${MONTHS[a.m - 1]} ${a.y} to ${b.d} ${MONTHS[b.m - 1]} ${b.y}`;
  if (a.m !== b.m) return `${a.d} ${MONTHS[a.m - 1]} to ${b.d} ${MONTHS[b.m - 1]} ${b.y}`;
  return `${a.d} to ${b.d} ${MONTHS[b.m - 1]} ${b.y}`;
}

function summaryLine(d: WeeklySummaryData, prCount: number): string {
  const sessions = count(d.sessions);
  const planned = d.sessionsPlanned === null ? null : count(d.sessionsPlanned);
  let line: string;
  if (d.firstWeek) {
    line = "That was your first week on Sticks N Boulders. These are your first numbers, so there is nothing to compare them with yet.";
  } else if (planned !== null && planned > 0) {
    line = sessions >= planned ? `You did all ${planned} planned ${plural(planned, "session", "sessions")} this week.` : `You did ${sessions} of ${planned} planned ${plural(planned, "session", "sessions")} this week.`;
  } else {
    line = `You logged ${sessions} ${plural(sessions, "session", "sessions")} this week.`;
  }
  if (prCount > 0) line += ` ${prCount} personal ${plural(prCount, "record", "records")} in there.`;
  return line;
}

function prNote(pr: WeeklyPr): string {
  if (pr.kind === "weight") return "Heaviest yet";
  if (pr.kind === "reps") return "Most reps at this weight or heavier";
  return typeof pr.e1rmKg === "number" && Number.isFinite(pr.e1rmKg) ? `Estimated max ${formatLoad(pr.e1rmKg)}` : "Estimated max";
}

export const weeklySummaryTemplate = defineBlockEmail<WeeklySummaryData>({
  id: "weekly-summary",
  title: "Your week",
  audience: "athlete",
  sentTo: "An athlete, every Sunday at 18:00 UK time, when they finished at least one session that week.",
  note: "Sessions, sets, tonnage by day, personal records and the heaviest set per lift, for a Monday to Sunday week in London time. A week with zero sessions sends nothing, so it has no sample: the generator skips it (lib/email/weekly-input.ts returns null). No notes, bodyweight, comment text or clip data, and no promotion, so it stays a service message. Subject and preheader are fixed words and a first name. The planned count (of N planned) has no defined source yet [Unverified]. The three samples are three different athletes, so their figures never contradict each other.",
  samples: [
    {
      id: "strong-week",
      label: "Strong week with PRs",
      data: {
        athleteName: "Priya Sample",
        weekStart: "2026-12-07",
        weekEnd: "2026-12-13",
        sessions: 4,
        sessionsPlanned: 4,
        sets: 58,
        tonnageKg: 24350,
        changePct: 12,
        firstWeek: false,
        dayTonnageKg: [5400, 0, 7200, 0, 8650, 3100, 0],
        prs: [
          { lift: "Squat", loadKg: 180, reps: 3, kind: "weight" },
          { lift: "Bench press", loadKg: 100, reps: 6, kind: "reps" },
          { lift: "Deadlift", loadKg: 205, reps: 3, kind: "e1rm", e1rmKg: 227.1 },
        ],
        topSets: { squat: { loadKg: 180, reps: 3 }, bench: { loadKg: 112.5, reps: 2 }, deadlift: { loadKg: 205, reps: 3 } },
        next: { day: "Monday", name: "Squat and accessories" },
      },
    },
    {
      id: "light-week",
      label: "Light week",
      data: {
        athleteName: "Dana Fixture",
        weekStart: "2026-11-30",
        weekEnd: "2026-12-06",
        sessions: 1,
        sessionsPlanned: 3,
        sets: 14,
        tonnageKg: 5320,
        changePct: null,
        firstWeek: false,
        dayTonnageKg: [0, 0, 5320, 0, 0, 0, 0],
        prs: [],
        topSets: { squat: { loadKg: 120, reps: 5 }, bench: null, deadlift: null },
        next: { day: "Tuesday", name: "Upper body" },
      },
    },
    {
      id: "first-week",
      label: "First ever week",
      data: {
        athleteName: "Alexandria-Josephine Longname-Example",
        weekStart: "2026-12-28",
        weekEnd: "2027-01-03",
        sessions: 2,
        sessionsPlanned: null,
        sets: 22,
        tonnageKg: 14109,
        changePct: null,
        firstWeek: true,
        dayTonnageKg: [6800, 0, 0, 7309, 0, 0, 0],
        prs: [],
        topSets: { squat: { loadKg: 100, reps: 5 }, bench: { loadKg: 62.5, reps: 8 }, deadlift: null },
        next: null,
      },
    },
  ],
  subject: (d) => {
    const name = firstName(d.athleteName, "");
    return name === "" ? "Your week" : `Your week, ${name}`;
  },
  preheader: (d) => {
    const name = firstName(d.athleteName, "");
    return `${name === "" ? "Your" : `${name}, your`} sessions, sets, tonnage and any records from the week.`;
  },
  reason: () => "You are getting this because you logged training this week. It comes on Sunday evenings.",
  blocks: (d, ctx) => {
    const name = firstName(d.athleteName, "");
    const range = weekRange(d.weekStart, d.weekEnd);
    const prs = d.prs.slice(0, MAX_PRS);
    const change = d.firstWeek ? null : formatChange(d.changePct);
    const sessions = count(d.sessions);
    const planned = d.sessionsPlanned === null ? null : count(d.sessionsPlanned);

    const tiles: StatTile[] = [
      { label: "Sessions", value: String(sessions), ...(planned !== null && planned > 0 ? { note: `of ${planned} planned` } : {}) },
      { label: "Sets", value: String(count(d.sets)) },
      { label: "Tonnage", value: formatKgTotal(d.tonnageKg), ...(change ? { note: `${change} on last week` } : {}) },
    ];

    const top: SummaryRow[] = (
      [
        ["Squat", d.topSets.squat],
        ["Bench", d.topSets.bench],
        ["Deadlift", d.topSets.deadlift],
      ] as const
    ).flatMap(([label, set]): SummaryRow[] => (set && set.loadKg > 0 ? [{ label, value: `${formatLoad(set.loadKg)} x ${count(set.reps)}` }] : []));

    const heaviestDay = d.dayTonnageKg.reduce((best, v, i) => (v > (d.dayTonnageKg[best] ?? 0) ? i : best), 0);
    const badges: PrBadge[] = prs.map((pr) => ({ lift: oneLine(pr.lift, 60) || "Lift", result: `${formatLoad(pr.loadKg)} x ${count(pr.reps)}`, note: prNote(pr) }));
    const nextName = d.next ? oneLine(d.next.name, 60) : "";

    return [
      headline(name === "" ? "Your week" : `Your week, ${name}`),
      ...(range ? [paragraph(range, "muted")] : []),
      paragraph(summaryLine(d, prs.length)),
      statTiles(tiles),
      weekChart({
        title: "Tonnage by day",
        days: d.dayTonnageKg.map((kg, i) => ({ label: DAY_LABELS[i], value: Math.max(0, kg), display: formatTonnes(kg), highlight: i === heaviestDay && kg > 0 })),
      }),
      ...(badges.length > 0 ? [paragraph("Personal records this week:"), prBadges(badges)] : []),
      ...(top.length > 0 ? [paragraph("Heaviest set of the week, by lift:"), summaryCard(top)] : []),
      ...(d.next ? [paragraph(nextName === "" ? `Next up: ${d.next.day}.` : `Next up: ${d.next.day}, ${nextName}.`)] : []),
      // The This week card, real UI over invented figures, captioned as an example. After the recipient's own
      // numbers and small, so it cannot be read as part of them. An optional slot (ctx.appImages).
      appScreenshot({ name: "app-week-card", href: `${ctx.appUrl}/log` }),
      button({ label: "Open your week", href: `${ctx.appUrl}/log` }),
      paragraph("Tonnage is in kilos. Warm-up sets are not counted in sets or tonnage.", "small"),
    ];
  },
});
