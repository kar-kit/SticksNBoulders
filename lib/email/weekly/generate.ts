import type { EmailOutbox, Log } from "@/lib/email/producers/ports";
import { buildWeeklySummary, type WeeklySource } from "./source";
import { isLate, weekForRun, weekRunOf, parseMonday, type WeekRun } from "./week";

/**
 * Email 4, the Sunday summary: decides who gets one and queues a row for each.
 * It does not send, and it does not store the figures: the row is
 * (`weekly_summary`, the London Monday, the athlete, seq 1), and the flusher
 * rebuilds the numbers at send time with `buildWeeklySummary`, so what is sent
 * is what the data says then.
 *
 * Rules (design D4, G4):
 *   - an athlete with no finished session that week gets no row;
 *   - the row id is deterministic, so a rerun, a retry or a `Persistent` catch-up
 *     of the timer creates nothing new;
 *   - a run more than 12 hours after Sunday 18:00 (London) queues nothing:
 *     `late`, so a Monday email never says "Sunday";
 *   - no promotion of any kind: the email's own test pins that.
 *
 * A failure for one athlete is counted and logged by user id and never stops
 * the rest.
 */

export interface WeeklyRunOptions {
  source: WeeklySource;
  outbox: EmailOutbox;
  now: Date;
  /** Count only: read everything, write nothing. */
  dryRun: boolean;
  /** A London Monday ("2027-03-22") to run for instead of the week `now` implies. A named week is never `late`. */
  week?: string;
  log: Log;
}

/** Counts only: nothing here can carry a name or an address. */
export interface WeeklyRunResult {
  week: string;
  dryRun: boolean;
  late: boolean;
  /** Athletes looked at. */
  candidates: number;
  /** Athletes with at least one finished session that week. */
  eligible: number;
  /** Rows written (0 in a dry run). */
  created: number;
  /** Rows that were already there from an earlier run. */
  alreadyQueued: number;
  /** Athletes with no finished session that week. */
  noSession: number;
  failed: number;
}

export async function runWeekly(options: WeeklyRunOptions): Promise<WeeklyRunResult> {
  const { source, outbox, now, dryRun, log } = options;
  let week: WeekRun;
  if (options.week !== undefined) {
    const monday = parseMonday(options.week);
    if (monday === null) throw new Error("the week must be a Monday as YYYY-MM-DD");
    week = weekRunOf(monday);
  } else {
    week = weekForRun(now);
  }

  const result: WeeklyRunResult = {
    week: week.monday,
    dryRun,
    late: options.week === undefined && isLate(week, now),
    candidates: 0,
    eligible: 0,
    created: 0,
    alreadyQueued: 0,
    noSession: 0,
    failed: 0,
  };
  if (result.late) return result;

  for await (const athlete of source.athletes()) {
    result.candidates++;
    try {
      const data = await buildWeeklySummary(source, athlete, week);
      if (data === null) {
        result.noSession++;
        continue;
      }
      result.eligible++;
      if (dryRun) continue;
      const outcome = await outbox.create({
        kind: "weekly_summary",
        recipientId: athlete.userId,
        subjectId: week.monday,
        refId: null,
        seq: 1,
        dueAt: now,
      });
      if (outcome === "created") result.created++;
      else result.alreadyQueued++;
    } catch (error) {
      result.failed++;
      log(`[weekly] could not queue the summary for ${athlete.userId}`, error);
    }
  }
  return result;
}

/** The result as the script prints it. Counts and the week label only. */
export function formatWeeklyResult(r: WeeklyRunResult): string {
  if (r.late) {
    return [
      `weekly summary, week of ${r.week}${r.dryRun ? " (dry run: nothing written)" : ""}`,
      "late: more than 12 hours after Sunday 18:00 London, nothing queued",
    ].join("\n");
  }
  const lines = [
    `weekly summary, week of ${r.week}${r.dryRun ? " (dry run: nothing written)" : ""}`,
    `candidates ${r.candidates}`,
    `with a finished session ${r.eligible}`,
    `no finished session ${r.noSession}`,
    r.dryRun ? `would queue ${r.eligible}` : `queued ${r.created}, already queued ${r.alreadyQueued}`,
    `failed ${r.failed}`,
  ];
  return lines.join("\n");
}
