/**
 * Erasing one person: plan, check, apply, verify.
 *
 * The plan is read-only and is what the dry run prints. Applying it runs in
 * five phases, and the order is the safety argument (docs/dsar-runbook.md):
 *
 *   1. Access. Every other member leaves the person's circle and the person
 *      leaves every other circle, then both are re-read. Nothing is deleted
 *      unless access is confirmed gone: a coach must never keep reading data
 *      the record says is being erased, and data must never vanish while the
 *      run cannot say who could still see it.
 *   2. Files, before the rows that point at them. The rows are how a re-run
 *      finds a clip; deleting them first and then failing on the file would
 *      leave the clip findable only by its stamp.
 *   3. Rows, in ERASE_ORDER (children first). Deletes and anonymisations.
 *   4. A fresh plan. Anything still matching (a Function that wrote a rollup
 *      meanwhile, a row a failed call left) stops the run here.
 *   5. The circle team, then the account. Last, because while any row or file
 *      still grants `team:circle_<id>` or `user:<id>`, removing them would make
 *      every later `appwrite:backup` refuse its own dump, and because the
 *      account is what lets a re-run find anything left behind.
 *
 * Every call treats a 404 as already done, and the plan is recomputed from the
 * instance on every run, so re-running after any failure finishes the job.
 */
import { circleTeamId } from "../../appwrite/documents/circle";
import { collectSubject, type SubjectData } from "./collect";
import { ERASE_ORDER, actionFor, anonymisePatch, type Action } from "./scope";
import type { DsarReader, DsarStore, StoredFile, StoredMembership } from "./store";

export interface PlannedRow {
  tableId: string;
  rowId: string;
  action: Action;
  columns: string[];
  patch?: { data: Record<string, unknown>; permissions: string[] };
}

export interface CoachedAthlete {
  athleteId: string;
  name: string | null;
}

export interface ErasurePlan {
  userId: string;
  accountExists: boolean;
  rows: PlannedRow[];
  files: StoredFile[];
  /** Pointed at by their rows but stamped to somebody else too: left alone. */
  foreignFiles: SubjectData["foreignFiles"];
  /** Athletes with an ACTIVE link to this person as their coach. */
  coachedAthletes: CoachedAthlete[];
  /** The person's memberships of teams other than their own circle. */
  memberships: StoredMembership[];
  /** Other people's memberships of the person's own circle. */
  circleMembers: StoredMembership[];
  circleExists: boolean;
  /** Other people's sets and prescriptions that use one of this person's custom exercises. */
  exerciseReferences: number;
}

export async function planErasure(reader: DsarReader, userId: string): Promise<ErasurePlan> {
  const account = await reader.account(userId);
  const data = await collectSubject(reader, userId);

  const rows: PlannedRow[] = [];
  for (const tableId of ERASE_ORDER) {
    for (const { row, columns } of data.tables.get(tableId) ?? []) {
      const action = actionFor(tableId, columns);
      rows.push({
        tableId,
        rowId: row.$id,
        action,
        columns,
        ...(action === "anonymise" ? { patch: anonymisePatch(tableId, row, userId) } : {}),
      });
    }
  }

  const coachedIds = (data.tables.get("coach_athlete_links") ?? [])
    .map(({ row }) => row)
    .filter((row) => row.coach_id === userId && row.status === "active" && typeof row.athlete_id === "string")
    .map((row) => row.athlete_id as string);
  const coachedAthletes: CoachedAthlete[] = [];
  for (const athleteId of [...new Set(coachedIds)].sort()) {
    coachedAthletes.push({ athleteId, name: await reader.displayName(athleteId).catch(() => null) });
  }

  const own = circleTeamId(userId);
  const memberships = (await reader.membershipsOfUser(userId)).filter((m) => m.teamId !== own);
  const circle = await reader.membersOfTeam(own);
  const circleMembers = (circle ?? []).filter((m) => m.userId !== userId);

  const exerciseIds = (data.tables.get("exercises") ?? []).map(({ row }) => row.$id);
  let exerciseReferences = 0;
  if (exerciseIds.length > 0) {
    for (const [tableId, column] of [
      ["sets", "athlete_id"],
      ["prescriptions", "coach_id"],
    ] as const) {
      const using = await reader.rowsWhere(tableId, "exercise_id", exerciseIds);
      exerciseReferences += using.filter((row) => row[column] !== userId).length;
    }
  }

  return {
    userId,
    accountExists: account !== null,
    rows,
    files: data.files.map((f) => f.file),
    foreignFiles: data.foreignFiles,
    coachedAthletes,
    memberships,
    circleMembers,
    circleExists: circle !== null,
    exerciseReferences,
  };
}

export interface Flags {
  yes: boolean;
  coachOk: boolean;
}

/** Why `--yes` must not proceed, or null. Pure, so the CLI and tests share it. */
export function refusal(plan: ErasurePlan, flags: Flags): string | null {
  if (plan.coachedAthletes.length > 0 && !flags.coachOk) {
    return (
      `This account coaches ${plan.coachedAthletes.length} linked athlete(s). Erasing it deletes the ` +
      `programs, comments and reviews it wrote for them. Re-run with --coach-ok once you have decided ` +
      `to go ahead, and tell those athletes (docs/dsar-runbook.md).`
    );
  }
  return null;
}

export interface PlanSummary {
  tables: Record<string, { delete: number; anonymise: number; retain: number }>;
  buckets: Record<string, number>;
  memberships: number;
  circle: boolean;
  account: boolean;
}

export function summarise(plan: ErasurePlan): PlanSummary {
  const tables: PlanSummary["tables"] = {};
  for (const row of plan.rows) {
    const entry = (tables[row.tableId] ??= { delete: 0, anonymise: 0, retain: 0 });
    entry[row.action] += 1;
  }
  const buckets: Record<string, number> = {};
  for (const file of plan.files) buckets[file.bucketId] = (buckets[file.bucketId] ?? 0) + 1;
  return {
    tables,
    buckets,
    memberships: plan.memberships.length + plan.circleMembers.length,
    circle: plan.circleExists,
    account: plan.accountExists,
  };
}

/** True when there is nothing left to do but (maybe) the circle and account. */
export function nothingLeft(plan: ErasurePlan): boolean {
  return (
    plan.files.length === 0 &&
    plan.memberships.length === 0 &&
    plan.circleMembers.length === 0 &&
    plan.rows.every((r) => r.action === "retain")
  );
}

export interface ApplyResult {
  rowsDeleted: Record<string, number>;
  rowsAnonymised: Record<string, number>;
  rowsRetained: number;
  filesDeleted: Record<string, number>;
  membershipsRemoved: number;
  circleRemoved: boolean;
  accountRemoved: boolean;
  /** Messages for the operator's terminal. Never written to the operator log. */
  errors: string[];
  /** The phase the run stopped in, or "done". */
  stoppedAt: "access" | "files-and-rows" | "verify" | "circle" | "account" | "done";
}

export async function applyErasure(store: DsarStore, plan: ErasurePlan): Promise<ApplyResult> {
  const result: ApplyResult = {
    rowsDeleted: {},
    rowsAnonymised: {},
    rowsRetained: plan.rows.filter((r) => r.action === "retain").length,
    filesDeleted: {},
    membershipsRemoved: 0,
    circleRemoved: false,
    accountRemoved: false,
    errors: [],
    stoppedAt: "access",
  };
  const bump = (into: Record<string, number>, key: string) => (into[key] = (into[key] ?? 0) + 1);
  const attempt = async (label: string, run: () => Promise<unknown>): Promise<boolean> => {
    try {
      await run();
      return true;
    } catch (error) {
      result.errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  };
  const own = circleTeamId(plan.userId);

  // 1. Access.
  for (const m of [...plan.circleMembers, ...plan.memberships]) {
    if (await attempt(`leave ${m.teamId}`, () => store.removeMembership(m.teamId, m.$id))) {
      result.membershipsRemoved += 1;
    }
  }
  const reread = async <T>(read: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> => {
    try {
      return { ok: true, value: await read() };
    } catch {
      return { ok: false };
    }
  };
  const mine = await reread(() => store.membershipsOfUser(plan.userId));
  if (!mine.ok) result.errors.push("could not re-read the account's memberships");
  else if (mine.value.some((m) => m.teamId !== own)) result.errors.push("still a member of another team");
  const circle = await reread(() => store.membersOfTeam(own));
  if (!circle.ok) result.errors.push("could not re-read the circle's members");
  else if ((circle.value ?? []).some((m) => m.userId !== plan.userId)) {
    result.errors.push("somebody else is still in the circle");
  }
  if (result.errors.length > 0) return result;

  // 2. Files, then 3. rows. Errors are collected and the run carries on, so
  // one bad call does not leave everything after it in place; but nothing
  // past this point runs unless every call here succeeded.
  result.stoppedAt = "files-and-rows";
  for (const file of plan.files) {
    if (await attempt(`delete ${file.bucketId}/${file.$id}`, () => store.removeFile(file.bucketId, file.$id))) {
      bump(result.filesDeleted, file.bucketId);
    }
  }
  for (const row of plan.rows) {
    if (row.action === "delete") {
      if (await attempt(`delete ${row.tableId}/${row.rowId}`, () => store.removeRow(row.tableId, row.rowId))) {
        bump(result.rowsDeleted, row.tableId);
      }
    } else if (row.action === "anonymise" && row.patch) {
      const patch = row.patch;
      if (
        await attempt(`anonymise ${row.tableId}/${row.rowId}`, () =>
          store.patchRow(row.tableId, row.rowId, patch.data, patch.permissions),
        )
      ) {
        bump(result.rowsAnonymised, row.tableId);
      }
    }
  }
  if (result.errors.length > 0) return result;

  // 4. Verify against the instance, not against what the calls returned.
  result.stoppedAt = "verify";
  const after = await planErasure(store, plan.userId);
  if (!nothingLeft(after)) {
    const left = after.rows.filter((r) => r.action !== "retain").length;
    result.errors.push(
      `${left} row(s), ${after.files.length} file(s) and ${after.memberships.length + after.circleMembers.length} ` +
        `membership(s) still present after the run. Re-run to finish.`,
    );
    return result;
  }

  // 5. The circle, then the account.
  result.stoppedAt = "circle";
  if (!(await attempt(`delete team ${own}`, async () => {
    result.circleRemoved = (await store.removeTeam(own)) === "removed";
  }))) {
    return result;
  }
  result.stoppedAt = "account";
  if (!(await attempt("delete account", async () => {
    result.accountRemoved = (await store.removeAccount(plan.userId)) === "removed";
  }))) {
    return result;
  }
  result.stoppedAt = "done";
  return result;
}
