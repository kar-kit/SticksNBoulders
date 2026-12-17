import { Query } from "node-appwrite";
import { serverAppwriteConfig, type ServerAppwriteConfig } from "../appwrite/env";
import { runProgramOp, type ProgramTables } from "../appwrite/documents/program-admin";
import {
  byPosition,
  parseDay,
  parseProgram,
  parseRows,
  parseWeek,
  type Prescription,
  type ProgramOpInput,
} from "../lib/programming/program";
import { headerOf, planGroup, runPlan } from "../lib/programming/set-rows";
import {
  classifyLine,
  type ClassifyOptions,
  fieldOf,
  hash8,
  LINE_FIELDS,
  lineSignature,
  parseArgs,
  parseLines,
  planMigration,
  projectFingerprint,
  projectGuard,
  renderPlan,
  type DayRef,
  type Flags,
  type Plan,
  type ProgramRef,
  type RawRow,
} from "./migrate-per-set-core";

/**
 * The reads, the backup, the writes and the rollback. Everything that touches
 * Appwrite or a file goes through the injected `ProgramTables` and `Files`, so
 * the tests run against fakes and the real script only wires the SDK in.
 *
 * Writes use `runProgramOp`, the function the app's /api/program route calls:
 * the same zod schema, the same "caller is this program's coach, still linked"
 * check, the same permission stamping. It does not go through the route, so no
 * notification email is queued (that half lives in the route).
 *
 * It never writes sessions or sets. It reads sessions only to find days that
 * have been started, and leaves those days alone.
 */

const DB_PAGE = 100;

export interface Files {
  /** Creates the directory (mode 700) if needed. */
  mkdir(dir: string): Promise<void>;
  /** Writes a new file (mode 600), flushed to disk. Refuses to overwrite. */
  writeNew(path: string, content: string): Promise<void>;
  append(path: string, line: string): Promise<void>;
  read(path: string): Promise<string | null>;
}

export interface CliDeps {
  /** Only called once the production guard has passed. */
  makeTables(config: ServerAppwriteConfig): ProgramTables;
  files: Files;
  log(line: string): void;
  now(): Date;
  newId(): string;
}

/* -------------------------------------------------------------------------
 * Reading (read-only: the tables are wrapped so a write throws)
 * ---------------------------------------------------------------------- */

export function readOnly(tables: ProgramTables): ProgramTables {
  const refuse = () => {
    throw new Error("a dry run tried to write");
  };
  return {
    listRows: (params) => tables.listRows(params),
    getRow: (params) => tables.getRow(params),
    writer: { createRow: refuse, updateRow: refuse, deleteRow: refuse },
  };
}

async function listAll(
  tables: ProgramTables,
  databaseId: string,
  tableId: string,
  filters: string[],
  select?: string[],
): Promise<RawRow[]> {
  const rows: RawRow[] = [];
  let cursor: string | null = null;
  for (;;) {
    const queries = [...filters, Query.orderAsc("$id"), Query.limit(DB_PAGE)];
    if (select) queries.push(Query.select(select));
    if (cursor) queries.push(Query.cursorAfter(cursor));
    const page = await tables.listRows({ databaseId, tableId, queries });
    rows.push(...(page.rows as RawRow[]));
    if (page.rows.length < DB_PAGE) return rows;
    cursor = String(page.rows[page.rows.length - 1].$id);
  }
}

export interface AthleteData {
  programs: ProgramRef[];
  days: DayRef[];
  lines: Prescription[];
  rawLines: RawRow[];
  exerciseNames: Map<string, string>;
  sessionsByDay: Map<string, { total: number; open: number; newest: string | null }>;
}

const sessionSummary = (rows: readonly RawRow[]) => {
  const byDay = new Map<string, { total: number; open: number; newest: string | null }>();
  for (const session of rows) {
    const dayId = typeof session.program_day_id === "string" ? session.program_day_id : null;
    if (!dayId) continue;
    const entry = byDay.get(dayId) ?? { total: 0, open: 0, newest: null };
    entry.total++;
    if (!session.finished_at) entry.open++;
    const started = typeof session.started_at === "string" ? session.started_at : null;
    if (started && (!entry.newest || started > entry.newest)) entry.newest = started;
    byDay.set(dayId, entry);
  }
  return byDay;
};

export async function readSessions(tables: ProgramTables, databaseId: string, athleteId: string) {
  const rows = await listAll(
    tables,
    databaseId,
    "sessions",
    [Query.equal("athlete_id", athleteId), Query.isNotNull("program_day_id")],
    ["$id", "program_day_id", "started_at", "finished_at"],
  );
  return sessionSummary(rows);
}

export async function readAthlete(tables: ProgramTables, databaseId: string, athleteId: string): Promise<AthleteData> {
  const programRows = await listAll(tables, databaseId, "programs", [Query.equal("athlete_id", athleteId)]);
  const programs: ProgramRef[] = [];
  for (const raw of programRows) {
    const parsed = parseProgram(raw);
    if (parsed) programs.push({ id: parsed.id, coachId: parsed.coachId, status: parsed.status });
  }
  const days: DayRef[] = [];
  const rawLines: RawRow[] = [];
  const sessionsByDay = await readSessions(tables, databaseId, athleteId);
  for (const program of programs) {
    const byProgram = [Query.equal("program_id", program.id)];
    const weeks = parseRows(await listAll(tables, databaseId, "program_weeks", byProgram), parseWeek);
    const weekPosition = new Map(weeks.map((w) => [w.id, w.position]));
    for (const day of parseRows(await listAll(tables, databaseId, "program_days", byProgram), parseDay)) {
      days.push({
        id: day.id,
        programId: program.id,
        weekPosition: weekPosition.get(day.weekId) ?? 0,
        position: day.position,
        sessions: sessionsByDay.get(day.id) ?? { total: 0, open: 0, newest: null },
      });
    }
    rawLines.push(...(await listAll(tables, databaseId, "prescriptions", byProgram)));
  }
  const lines = parseLines(rawLines);
  const exerciseNames = new Map<string, string>();
  for (const id of new Set(lines.map((l) => l.exerciseId))) {
    const row = await tables.getRow({ databaseId, tableId: "exercises", rowId: id }).catch(() => null);
    if (row && typeof row.name === "string") exerciseNames.set(id, row.name);
  }
  return { programs, days, lines, rawLines, exerciseNames, sessionsByDay };
}

/* -------------------------------------------------------------------------
 * Backup
 * ---------------------------------------------------------------------- */

export interface Backup {
  version: 1;
  tool: "migrate-per-set";
  createdAt: string;
  label: "production" | "non-production";
  project: string;
  athlete: string;
  /** Every prescription row of every day the run could write, whole, as read. */
  days: { dayId: string; programId: string; rows: RawRow[] }[];
}

const stamp = (date: Date) => date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

export function backupName(athlete: string, now: Date): string {
  return `snb-per-set-${athlete}-${stamp(now)}.json`;
}

function buildBackup(plan: Plan, data: AthleteData, config: ServerAppwriteConfig, label: Backup["label"], now: Date): Backup {
  const touched = new Map<string, string>();
  for (const c of plan.conversions) touched.set(c.dayId, c.programId);
  return {
    version: 1,
    tool: "migrate-per-set",
    createdAt: now.toISOString(),
    label,
    project: projectFingerprint(config.projectId),
    athlete: plan.athlete,
    days: [...touched].map(([dayId, programId]) => ({
      dayId,
      programId,
      rows: data.rawLines.filter((row) => row.day_id === dayId).sort((a, b) => Number(a.position) - Number(b.position)),
    })),
  };
}

/** The exact command that puts the backup back. */
export function rollbackCommand(path: string, label: Backup["label"]): string {
  return `npm run programs:per-set -- --rollback ${path} --apply --i-have-a-typed-go${label === "production" ? " --production" : ""}`;
}

/* -------------------------------------------------------------------------
 * Apply
 * ---------------------------------------------------------------------- */

class Abort extends Error {}

/** `runProgramOp` answered with a refusal. It refuses before it writes, so this is the only failure that is safe to step past. */
class Refused extends Error {}

export interface ApplyResult {
  converted: number;
  changedMeanwhile: number;
  refused: number;
  rowsCreated: number;
}

async function dayLines(tables: ProgramTables, databaseId: string, dayId: string) {
  const raw = await listAll(tables, databaseId, "prescriptions", [Query.equal("day_id", dayId)]);
  return byPosition(parseLines(raw));
}

const shape = (line: Prescription) => `${line.exerciseId}|${line.setCount}|${line.load ?? ""}`;

export async function applyPlan(
  plan: Plan,
  data: AthleteData,
  config: ServerAppwriteConfig,
  label: Backup["label"],
  deps: CliDeps,
  backupDir: string,
  athleteId: string,
  classify: ClassifyOptions = {},
): Promise<{ result: ApplyResult; ok: boolean }> {
  const { tables, files, log } = { tables: deps.makeTables(config), files: deps.files, log: deps.log };
  const databaseId = config.databaseId;
  const result: ApplyResult = { converted: 0, changedMeanwhile: 0, refused: 0, rowsCreated: 0 };

  // 1. Backup first, verified by reading it back, before any write exists.
  const backup = buildBackup(plan, data, config, label, deps.now());
  await files.mkdir(backupDir);
  const path = `${backupDir.replace(/\/$/, "")}/${backupName(plan.athlete, deps.now())}`;
  const journal = `${path}.journal.jsonl`;
  await files.writeNew(path, JSON.stringify(backup, null, 2));
  const back = JSON.parse((await files.read(path)) ?? "null") as Backup | null;
  if (!back || back.days.length !== backup.days.length || back.days.some((d, i) => d.rows.length !== backup.days[i].rows.length)) {
    throw new Abort("the backup could not be read back intact. Nothing was written.");
  }
  await files.writeNew(journal, JSON.stringify({ t: "start", at: deps.now().toISOString() }) + "\n");
  log(`Backup written and verified: ${path}`);
  log(`Rollback command: ${rollbackCommand(path, label)}`);

  try {
    const byDay = new Map<string, typeof plan.conversions>();
    for (const c of plan.conversions) byDay.set(c.dayId, [...(byDay.get(c.dayId) ?? []), c]);
    for (const [dayId, conversions] of byDay) {
      // An athlete may have started this day since the plan was read.
      if ((await readSessions(tables, databaseId, athleteId)).has(dayId)) {
        result.changedMeanwhile += conversions.length;
        log(`  skipped, a session was started on this day meanwhile: ${conversions[0].label.program} W${conversions[0].label.week} D${conversions[0].label.day}`);
        continue;
      }
      for (const c of conversions) {
        // Re-read just before writing: a line someone edited since the plan is left alone.
        const current = await dayLines(tables, databaseId, dayId);
        const fresh = current.find((l) => l.id === c.lineId);
        const verdict = fresh ? classifyLine(fresh, classify) : null;
        if (!fresh || lineSignature(fresh) !== c.signature || verdict?.kind !== "convert") {
          result.changedMeanwhile++;
          log(`  skipped, changed meanwhile: ${c.label.program} W${c.label.week} D${c.label.day} line ${c.label.line}`);
          continue;
        }
        const groupPlan = planGroup([fresh], verdict.sets, headerOf([fresh]));
        let sent = 0;
        const send = async (op: ProgramOpInput) => {
          const outcome = await runProgramOp(tables, databaseId, c.coachId, op, { newId: deps.newId, now: deps.now });
          if (outcome.status !== "ok") {
            throw new Refused(`${op.op}: ${outcome.status}${"reason" in outcome ? ` (${outcome.reason})` : ""}`);
          }
          sent++;
          if (op.op === "addPrescription") {
            await files.append(journal, JSON.stringify({ t: "created", dayId, rowId: outcome.rowId }) + "\n");
            result.rowsCreated++;
          }
          return { rowId: outcome.rowId };
        };
        try {
          await runPlan(groupPlan, { send, dayId, dayLineIds: current.map((l) => l.id) }, [fresh]);
        } catch (error) {
          // Only a returned refusal on the very first write is safe to step past. Anything thrown
          // (a timeout, a dropped connection) may have been applied by Appwrite after we stopped listening.
          if (error instanceof Refused && sent === 0) {
            result.refused++;
            log(`  refused, nothing written: ${c.label.program} W${c.label.week} D${c.label.day} line ${c.label.line}: ${(error as Error).message}`);
            continue;
          }
          throw new Abort(`a conversion failed after ${sent} confirmed write(s) (the next one may or may not have landed): ${(error as Error).message}`);
        }
        // Verify: the day must now hold exactly what the plan said, in order.
        const after = await dayLines(tables, databaseId, dayId);
        const expected = current.flatMap((l) =>
          l.id === c.lineId ? c.after.map((a) => `${l.exerciseId}|${a.setCount}|${a.load}`) : [shape(l)],
        );
        if (JSON.stringify(after.map(shape)) !== JSON.stringify(expected)) {
          throw new Abort("the day does not read back as planned after the write");
        }
        result.converted++;
        log(`  converted: ${c.label.program} W${c.label.week} D${c.label.day} line ${c.label.line} · ${c.label.exercise}`);
      }
    }
  } catch (error) {
    if (error instanceof Abort) {
      log(`STOPPED: ${error.message}`);
      log(`Put everything back with: ${rollbackCommand(path, label)}`);
      return { result, ok: false };
    }
    log(`STOPPED unexpectedly: ${(error as Error).message}`);
    log(`Put everything back with: ${rollbackCommand(path, label)}`);
    return { result, ok: false };
  }
  return { result, ok: result.refused === 0 };
}

/* -------------------------------------------------------------------------
 * Rollback
 * ---------------------------------------------------------------------- */

export interface RollbackReport {
  restored: number;
  removed: number;
  reordered: number;
  skippedDays: number;
  notRestored: number;
  foreignRows: number;
}

export async function rollbackBackup(
  backup: Backup,
  journalText: string | null,
  config: ServerAppwriteConfig,
  apply: boolean,
  deps: CliDeps,
): Promise<{ report: RollbackReport; ok: boolean }> {
  const tables = apply ? deps.makeTables(config) : readOnly(deps.makeTables(config));
  const databaseId = config.databaseId;
  const report: RollbackReport = { restored: 0, removed: 0, reordered: 0, skippedDays: 0, notRestored: 0, foreignRows: 0 };
  const created = new Set<string>();
  for (const line of (journalText ?? "").split("\n").filter(Boolean)) {
    try {
      const entry = JSON.parse(line) as { t?: string; rowId?: string };
      if (entry.t === "created" && entry.rowId) created.add(entry.rowId);
    } catch {
      // A torn last line from a crash: nothing to learn from it.
    }
  }
  if (journalText === null) deps.log("  note: no journal file found, so rows the run created are not known and will not be removed.");

  const athleteSessions = new Map<string, { total: number; open: number; newest: string | null }>();
  // The sessions of the athlete, found through the backed-up rows' own athlete column.
  const athleteId = backup.days.flatMap((d) => d.rows).map((r) => r.athlete_id).find((id): id is string => typeof id === "string");
  if (athleteId) for (const [k, v] of await readSessions(tables, databaseId, athleteId)) athleteSessions.set(k, v);

  for (const day of backup.days) {
    const sessions = athleteSessions.get(day.dayId);
    const startedAfter = sessions?.newest && sessions.newest > backup.createdAt;
    if (sessions && (sessions.open > 0 || startedAfter)) {
      report.skippedDays++;
      deps.log(`  skipped day (${hash8(day.dayId)}): ${sessions.open > 0 ? "a session is in progress" : "a session started after the migration, its sets may point at the new rows"}`);
      continue;
    }
    const program = parseProgram(await tables.getRow({ databaseId, tableId: "programs", rowId: day.programId }).catch(() => null));
    if (!program) {
      report.skippedDays++;
      deps.log(`  skipped day (${hash8(day.dayId)}): its program is gone`);
      continue;
    }
    const send = async (op: ProgramOpInput) => {
      const outcome = await runProgramOp(tables, databaseId, program.coachId, op, { newId: deps.newId, now: deps.now });
      if (outcome.status !== "ok") throw new Error(`${op.op}: ${outcome.status}${"reason" in outcome ? ` (${outcome.reason})` : ""}`);
      return outcome.rowId;
    };

    const original = byPosition(parseLines(day.rows));
    const originalIds = new Set(original.map((l) => l.id));
    const current = await dayLines(tables, databaseId, day.dayId);
    const currentById = new Map(current.map((l) => [l.id, l]));

    for (const line of original) {
      const now = currentById.get(line.id);
      if (!now) {
        report.notRestored++;
        continue;
      }
      const changed = LINE_FIELDS.filter((key) => key !== "exerciseId").filter((key) => fieldOf(now, key) !== fieldOf(line, key));
      if (changed.length === 0) continue;
      const op: Record<string, unknown> = { op: "updatePrescription", prescriptionId: line.id };
      for (const key of changed) op[key] = fieldOf(line, key);
      // A range needs its bottom: send both whenever either moves.
      if (changed.includes("reps") || changed.includes("repMax")) {
        op.reps = fieldOf(line, "reps");
        op.repMax = fieldOf(line, "repMax");
      }
      report.restored++;
      if (apply) await send(op as ProgramOpInput);
    }
    const removeIds = new Set<string>();
    for (const line of current) {
      if (originalIds.has(line.id)) continue;
      if (created.has(line.id)) {
        report.removed++;
        removeIds.add(line.id);
        if (apply) await send({ op: "removePrescription", prescriptionId: line.id });
      } else report.foreignRows++;
    }
    // What is left, in its current order, against the order the backup had.
    const remaining = current.filter((l) => !removeIds.has(l.id)).map((l) => l.id);
    const present = new Set(remaining);
    const wanted = [
      ...original.filter((l) => present.has(l.id)).map((l) => l.id),
      ...remaining.filter((id) => !originalIds.has(id)),
    ];
    if (JSON.stringify(wanted) !== JSON.stringify(remaining)) {
      report.reordered++;
      if (apply) await send({ op: "reorder", level: "prescriptions", parentId: day.dayId, orderedIds: wanted });
    }
  }
  return { report, ok: true };
}

/* -------------------------------------------------------------------------
 * The command
 * ---------------------------------------------------------------------- */

export async function runCli(argv: readonly string[], env: Record<string, string | undefined>, deps: CliDeps): Promise<number> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    deps.log(`Refused: ${parsed.error}`);
    return 2;
  }
  const flags: Flags = parsed.flags;

  let config: ServerAppwriteConfig;
  try {
    config = serverAppwriteConfig(env);
  } catch (error) {
    deps.log(`Refused: ${(error as Error).message}`);
    return 2;
  }
  // Before any client exists: nothing below this line has touched Appwrite yet.
  const guard = projectGuard(config.projectId, flags.production);
  if (!guard.ok) {
    deps.log(`Refused: ${guard.reason}`);
    return 3;
  }
  deps.log(`Target: ${guard.label} Appwrite project.`);

  if (flags.rollback !== null) {
    const text = await deps.files.read(flags.rollback);
    if (text === null) {
      deps.log("Refused: that backup file does not exist.");
      return 2;
    }
    let backup: Backup;
    try {
      backup = JSON.parse(text) as Backup;
    } catch {
      deps.log("Refused: that backup file is not valid JSON.");
      return 2;
    }
    if (backup.tool !== "migrate-per-set" || backup.version !== 1) {
      deps.log("Refused: not a backup this tool wrote.");
      return 2;
    }
    if (backup.project !== projectFingerprint(config.projectId)) {
      deps.log("Refused: that backup was taken from a different Appwrite project.");
      return 3;
    }
    const journal = await deps.files.read(`${flags.rollback}.journal.jsonl`);
    deps.log(`${flags.apply ? "ROLLBACK" : "ROLLBACK DRY RUN (nothing is written)"}: ${backup.days.length} day(s) from the backup of ${backup.createdAt}`);
    const { report } = await rollbackBackup(backup, journal, config, flags.apply, deps);
    deps.log(
      `${flags.apply ? "Done" : "Would do"}: ${report.restored} line(s) restored, ${report.removed} created row(s) removed, ${report.reordered} day(s) reordered, ` +
        `${report.skippedDays} day(s) skipped, ${report.notRestored} backed-up row(s) no longer exist (not restored), ${report.foreignRows} row(s) not made by the run left alone.`,
    );
    return 0;
  }

  const athleteId = flags.athlete!;
  const tables = readOnly(deps.makeTables(config));
  const data = await readAthlete(tables, config.databaseId, athleteId);
  if (data.programs.length === 0) {
    deps.log(`No programs found for athlete ${hash8(athleteId)}. Nothing to do.`);
    return 0;
  }
  const plan = planMigration({
    athleteId,
    programs: data.programs,
    days: data.days,
    lines: data.lines,
    exerciseNames: data.exerciseNames,
    coachFilter: flags.coach,
    classify: { bareRpe: flags.bareRpe },
  });
  const coaches = new Set(data.programs.filter((p) => !flags.coach || p.coachId === flags.coach).map((p) => p.coachId));
  deps.log(renderPlan(plan, flags.apply ? "apply" : "dry run"));
  deps.log(`\nPrograms written by ${coaches.size} distinct coach account(s): ${[...coaches].map(hash8).join(", ")}. A line is written as its own program's coach.`);

  if (!flags.apply) {
    deps.log("\nDry run only. Nothing was written.");
    return 0;
  }
  if (plan.conversions.length === 0) {
    deps.log("\nNothing to convert, so no backup was made and nothing was written.");
    return 0;
  }
  const dir = flags.backupDir ?? ".migrate-per-set-backups";
  deps.log("");
  const { result, ok } = await applyPlan(plan, data, config, guard.label, deps, dir, athleteId, { bareRpe: flags.bareRpe });
  deps.log(
    `\n${result.converted} line(s) converted, ${result.rowsCreated} row(s) created, ${result.changedMeanwhile} changed meanwhile (skipped), ${result.refused} refused.`,
  );
  return ok ? 0 : 1;
}
