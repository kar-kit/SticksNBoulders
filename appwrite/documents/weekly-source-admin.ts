import { Query, TablesDB, type Client } from "node-appwrite";
import { isAuthentic } from "./provenance";
import { parseDay, parseProgram, parseWeek } from "@/lib/programming/program";
import { competitionLiftOf, type WeeklyExerciseInfo, type WeeklySessionRow, type WeeklySetRow } from "@/lib/email/weekly-input";
import type { WeeklyAthlete, WeeklySource } from "@/lib/email/weekly/source";

/**
 * The weekly summary's data, read from Appwrite with the API key. Server only,
 * reads only: this file has no write call.
 *
 * Rows are filtered through `isAuthentic` as every other admin-key reader does
 * (rollup-admin.ts): the key sees rows a stranger wrote carrying an athlete's
 * id, and a forged set must not become a record in someone's email.
 */

const PAGE = 100;
/** Sets read per athlete. Past this the read is marked incomplete and no record is claimed. */
export const MAX_SETS = 5000;

type Row = Record<string, unknown> & { $id: string };

export function appwriteWeeklySource(client: Client, databaseId: string): WeeklySource {
  const db = new TablesDB(client);
  const list = async (tableId: string, queries: string[]) =>
    (await db.listRows({ databaseId, tableId, queries })).rows as unknown as Row[];

  return {
    async *athletes() {
      let cursor: string | null = null;
      for (;;) {
        const queries = [Query.orderAsc("$id"), Query.limit(PAGE), ...(cursor ? [Query.cursorAfter(cursor)] : [])];
        const rows = await list("profiles", queries);
        for (const row of rows) {
          if (!isAuthentic("profiles", row) || typeof row.user_id !== "string") continue;
          yield { userId: row.user_id, displayName: typeof row.display_name === "string" ? row.display_name : "" } satisfies WeeklyAthlete;
        }
        if (rows.length < PAGE) return;
        cursor = rows[rows.length - 1].$id;
      }
    },

    async sessions(athleteId, from, to): Promise<WeeklySessionRow[]> {
      const rows = await list("sessions", [
        Query.equal("athlete_id", athleteId),
        Query.greaterThanEqual("started_at", from.toISOString()),
        Query.lessThan("started_at", to.toISOString()),
        Query.orderAsc("started_at"),
        Query.limit(PAGE),
      ]);
      return rows
        .filter((row) => isAuthentic("sessions", row))
        .map((row) => ({ id: row.$id, startedAt: new Date(String(row.started_at)), finished: typeof row.finished_at === "string" && row.finished_at !== "" }))
        .filter((s) => !Number.isNaN(s.startedAt.getTime()));
    },

    async sets(athleteId, until) {
      const out: WeeklySetRow[] = [];
      let cursor: string | null = null;
      for (;;) {
        const queries = [
          Query.equal("athlete_id", athleteId),
          Query.lessThan("logged_at", until.toISOString()),
          Query.orderAsc("logged_at"),
          Query.limit(PAGE),
          ...(cursor ? [Query.cursorAfter(cursor)] : []),
        ];
        const rows = await list("sets", queries);
        for (const row of rows) {
          if (!isAuthentic("sets", row)) continue;
          const loggedAt = new Date(String(row.logged_at));
          if (Number.isNaN(loggedAt.getTime())) continue;
          out.push({
            clientSetId: String(row.client_set_id ?? row.$id),
            sessionId: String(row.session_id),
            exerciseId: String(row.exercise_id),
            loadKg: Number(row.load_kg) || 0,
            reps: Number(row.reps) || 0,
            rpe: typeof row.rpe === "number" ? row.rpe : null,
            isWarmup: row.is_warmup === true,
            failed: row.failed === true,
            e1rmKg: typeof row.e1rm_kg === "number" ? row.e1rm_kg : null,
            loggedAt,
            durationSeconds: typeof row.duration_seconds === "number" ? row.duration_seconds : null,
            level: typeof row.level === "number" ? row.level : null,
          });
        }
        if (rows.length < PAGE) return { rows: out, complete: true };
        if (out.length >= MAX_SETS) return { rows: out, complete: false };
        cursor = rows[rows.length - 1].$id;
      }
    },

    async exercises(ids) {
      const found = new Map<string, WeeklyExerciseInfo>();
      for (const id of ids) {
        const row = (await db.getRow({ databaseId, tableId: "exercises", rowId: id }).catch(() => null)) as Row | null;
        if (!row || typeof row.name !== "string") continue;
        found.set(id, {
          name: row.name,
          lift: competitionLiftOf({ normalisedName: String(row.normalised_name ?? ""), isGlobal: row.is_global === true }),
        });
      }
      return found;
    },

    async plannedSessions(athleteId, monday, sunday) {
      // Days dated in the week, from the athlete's own calendar index. `sunday`
      // is inclusive, so the upper bound is the day after it as a string.
      const dayAfter = new Date(Date.parse(`${sunday}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      const rows = await list("program_days", [
        Query.equal("athlete_id", athleteId),
        Query.greaterThanEqual("scheduled_on", monday),
        Query.lessThan("scheduled_on", dayAfter),
        Query.limit(PAGE),
      ]);
      const days = rows.map((row) => parseDay(row)).filter((d): d is NonNullable<ReturnType<typeof parseDay>> => d !== null);
      if (days.length === 0) return null;
      // A day counts only if the athlete could see it: its week and its program are both published.
      const visibleWeek = new Map<string, boolean>();
      const visibleProgram = new Map<string, boolean>();
      let planned = 0;
      for (const day of days) {
        if (!visibleWeek.has(day.weekId)) {
          const week = parseWeek(await db.getRow({ databaseId, tableId: "program_weeks", rowId: day.weekId }).catch(() => null));
          visibleWeek.set(day.weekId, week?.status === "published");
        }
        if (!visibleProgram.has(day.programId)) {
          const program = parseProgram(await db.getRow({ databaseId, tableId: "programs", rowId: day.programId }).catch(() => null));
          visibleProgram.set(day.programId, program?.status === "published" && program.athleteId === athleteId);
        }
        if (visibleWeek.get(day.weekId) && visibleProgram.get(day.programId)) planned++;
      }
      return planned > 0 ? planned : null;
    },
  };
}
