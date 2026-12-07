import { stateFromRows, type ConsentState } from "@/lib/legal/consent";
import { HEALTH_BUCKETS, HEALTH_FIELD_COLUMNS, HOLD_COLUMNS, healthAllowed, heldValuesOf, type HoldColumn } from "@/lib/legal/health-gate";
import { posterIdFor } from "./poster";
import { circleCanRead, videoPermissions, withheldVideoPermissions } from "./policy";
import { athleteOfFile } from "./health-verdict";
import { proxyIdFor } from "./proxy";
import type { Row } from "./provenance";
import {
  clearHealthColumns,
  createHealthHold,
  deleteHealthHold,
  healthHoldRowId,
  restoreHealthColumns,
  revealBodyweightEntry,
  withholdBodyweightEntry,
} from "./health-write";
import { SESSION_NOTES_MAX, SET_NOTES_MAX, type WriteDeps } from "./write";

/**
 * The withdrawal and re-grant sync (docs/health-consent-gate.md).
 *
 * Appwrite stamps access per row and has no column-level permission, so
 * "hidden from the coach" is something this module makes true, row by row,
 * rather than something a policy states:
 *
 *   - a weigh-in is all health data, so it is re-stamped without the circle's
 *     read (and re-stamped back on re-grant);
 *   - a set's or a session's note and a set's clip pointers are health data
 *     inside an otherwise ordinary row, so the values are moved into
 *     `health_holds`, which only the athlete can read, and the row's columns
 *     are cleared. The clip, its poster and its proxy are files, so their own
 *     stamps lose the circle's read too;
 *   - on re-grant everything goes back where it was, and the hold is dropped.
 *
 * Nothing is deleted. Every step is idempotent and ordered so that a crash
 * leaves the value in two places rather than none: hold before clear, restore
 * before drop. Running it again finishes the job, so the route answers
 * `complete: false` on a large account and the client calls it again.
 *
 * Which direction to go is decided by the consent table, read at the start,
 * never by what the caller says it just did. A caller that withdrew and
 * re-granted in quick succession gets whatever the latest row says.
 *
 * No SDK here, so the Functions bundle and the tests can both use it. The
 * store port is implemented over node-appwrite in health-sync-admin.ts.
 */

const PAGE = 50;

/**
 * What moving one row needs: the write helper's deps, a point read and a file
 * re-stamp. The validate-row Function implements this over fetch
 * (rest-tables.ts); the sync implements the larger store below over the SDK.
 */
export interface HealthRowPort {
  deps: WriteDeps;
  getRow(tableId: string, rowId: string): Promise<Row | null>;
  /** Re-stamps a file. "missing" is a file that is not there, which is fine. */
  setFilePermissions(bucketId: string, fileId: string, permissions: string[]): Promise<"ok" | "missing">;
}

export interface HealthSyncStore extends HealthRowPort {
  /** The athlete's current consent state. */
  consentState(athleteId: string): Promise<ConsentState>;
  /** A page of the athlete's weigh-ins after `after` (a row id), in a stable order. */
  bodyweightPage(athleteId: string, after: string | null, limit: number): Promise<Row[]>;
  /** A page of the athlete's sets that carry a note or a clip pointer. */
  setsPage(athleteId: string, after: string | null, limit: number): Promise<Row[]>;
  /** A page of the athlete's sessions that carry notes. */
  sessionsPage(athleteId: string, after: string | null, limit: number): Promise<Row[]>;
  /** A page of the athlete's holds. */
  holdsPage(athleteId: string, after: string | null, limit: number): Promise<Row[]>;
  /**
   * A page of the files in a health bucket, after `after` (a file id). Not
   * filtered by owner: storage cannot filter on a stamp, so the caller does.
   */
  filesPage(bucketId: string, after: string | null, limit: number): Promise<Array<{ $id: string; $permissions: string[]; $updatedAt?: string }>>;
}

export type SyncDirection = "withhold" | "restore";

export interface HealthSyncResult {
  athleteId: string;
  direction: SyncDirection;
  /** The consent state the work followed: true when health consent is held. */
  consentHeld: boolean;
  bodyweight: number;
  /** Rows moved into or out of `health_holds`. */
  holds: number;
  files: number;
  /** Holds whose source row had been deleted, dropped on restore. */
  orphans: number;
  /**
   * Holds left in place on restore because the row now carries a different
   * value in a held column. Nothing is overwritten and nothing is dropped;
   * they need a person to look (the audit script lists them).
   */
  kept: number;
  failures: number;
  /** Nothing left to do. False when the budget ran out or something failed. */
  complete: boolean;
}

const str = (row: Row, key: string): string => (typeof row[key] === "string" ? (row[key] as string) : "");
const perms = (row: Row): string[] => (Array.isArray(row.$permissions) ? row.$permissions.filter((p): p is string => typeof p === "string") : []);
const isConflict = (error: unknown) => (error as { code?: unknown } | null)?.code === 409;

/** The clip, its poster and its proxy: derived ids, so a file with no column still follows its clip. */
export function clipFilesOf(clipId: string): Array<{ bucketId: (typeof HEALTH_BUCKETS)[number]; fileId: string }> {
  const [clip, poster, proxy] = HEALTH_BUCKETS;
  const files: Array<{ bucketId: (typeof HEALTH_BUCKETS)[number]; fileId: string }> = [{ bucketId: clip, fileId: clipId }];
  // Null when the clip's id is too long to derive one from: there is none.
  const posterId = posterIdFor(clipId);
  const proxyId = proxyIdFor(clipId);
  if (posterId) files.push({ bucketId: poster, fileId: posterId });
  if (proxyId) files.push({ bucketId: proxy, fileId: proxyId });
  return files;
}

class Budget {
  constructor(private left: number) {}
  spend(): boolean {
    if (this.left <= 0) return false;
    this.left -= 1;
    return true;
  }
  get spent(): boolean {
    return this.left <= 0;
  }
}

export type SyncCounters = Pick<HealthSyncResult, "bodyweight" | "holds" | "files" | "orphans" | "kept" | "failures">;

async function restampFiles(
  store: HealthRowPort,
  athleteId: string,
  clipId: string,
  to: "withheld" | "shared",
  c: SyncCounters,
): Promise<boolean> {
  const permissions = to === "withheld" ? withheldVideoPermissions({ athleteId }) : videoPermissions({ athleteId });
  let ok = true;
  for (const file of clipFilesOf(clipId)) {
    try {
      const outcome = await store.setFilePermissions(file.bucketId, file.fileId, permissions);
      if (outcome === "ok") c.files += 1;
    } catch {
      ok = false;
      c.failures += 1;
    }
  }
  return ok;
}

type Values = Partial<Record<HoldColumn, string>>;

/** Whether an existing hold is for this row and already carries these values. */
function holdCovers(existing: Row | null, tableId: string, sourceId: string, values: Values): boolean {
  if (existing === null) return false;
  if (str(existing, "source_table") !== tableId || str(existing, "source_id") !== sourceId) return false;
  return (Object.keys(values) as HoldColumn[]).every((column) => str(existing, column) === values[column]);
}

/**
 * Makes sure a hold carrying `values` exists for the row and returns its id.
 * Nothing is overwritten and nothing is skipped: if the row's own hold is
 * already there with different values (the row was written again while the
 * first hold waited), the new values get a second hold with a derived id, so a
 * retry finds the same one. A value is never left only on the row for lack of
 * a place to put it.
 */
async function ensureHold(port: HealthRowPort, athleteId: string, tableId: "sets" | "sessions", sourceId: string, values: Values): Promise<string> {
  const primary = healthHoldRowId(sourceId);
  try {
    await createHealthHold(port.deps, { athleteId, sourceTable: tableId, sourceId, values, holdId: primary });
    return primary;
  } catch (error) {
    if (!isConflict(error)) throw error;
  }
  if (holdCovers(await port.getRow("health_holds", primary), tableId, sourceId, values)) return primary;
  const extra = healthHoldRowId(sourceId, values);
  try {
    await createHealthHold(port.deps, { athleteId, sourceTable: tableId, sourceId, values, holdId: extra });
    return extra;
  } catch (error) {
    if (!isConflict(error)) throw error;
  }
  if (holdCovers(await port.getRow("health_holds", extra), tableId, sourceId, values)) return extra;
  throw new Error(`health hold ${extra} exists for something else`);
}

/**
 * Moves one row's health values out of the shared row: hold, re-stamp the
 * files, clear the columns, in that order, so a crash leaves a value in two
 * places and never in none. Then checks the hold is still there, because a
 * restore running at the same moment can delete the hold this reused
 * (docs/health-consent-gate.md, "Races"); if it is gone the hold is made again
 * from the values in hand.
 */
export async function withholdOne(
  port: HealthRowPort,
  athleteId: string,
  tableId: "sets" | "sessions",
  row: Row,
  c: SyncCounters,
): Promise<"moved" | "empty" | "left"> {
  const values = heldValuesOf(tableId, row);
  const columns = Object.keys(values) as HoldColumn[];
  if (columns.length === 0) return "empty";
  const sourceId = str(row, "$id");
  try {
    const holdId = await ensureHold(port, athleteId, tableId, sourceId, values);
    if (values.video_file_id && !(await restampFiles(port, athleteId, values.video_file_id, "withheld", c))) {
      // The clip is still readable by the coach. Do not clear the pointer and
      // call it done: the next run retries this row.
      return "left";
    }
    await clearHealthColumns(port.deps, { tableId, rowId: sourceId, columns });
    if ((await port.getRow("health_holds", holdId)) === null) await ensureHold(port, athleteId, tableId, sourceId, values);
    c.holds += 1;
    return "moved";
  } catch {
    c.failures += 1;
    return "left";
  }
}

async function withhold(store: HealthSyncStore, athleteId: string, budget: Budget, c: SyncCounters): Promise<boolean> {
  // 1. Weigh-ins: the whole row is health data, so the stamp is what changes.
  for (let after: string | null = null; ; ) {
    const page: Row[] = await store.bodyweightPage(athleteId, after, PAGE);
    for (const row of page) {
      if (!circleCanRead(athleteId, perms(row))) continue;
      if (!budget.spend()) return false;
      try {
        await withholdBodyweightEntry(store.deps, { athleteId, rowId: str(row, "$id") });
        c.bodyweight += 1;
      } catch {
        c.failures += 1;
      }
    }
    if (page.length < PAGE) break;
    after = str(page[page.length - 1], "$id");
  }

  // 2. Sets and sessions: move the values out, clear the columns. The rows
  // stay (only their columns are cleared), so a cursor over them stays valid
  // and a page of rows that could not be moved does not stop the pass.
  for (const tableId of ["sets", "sessions"] as const) {
    const pageOf = tableId === "sets" ? store.setsPage.bind(store) : store.sessionsPage.bind(store);
    for (let after: string | null = null; ; ) {
      const page: Row[] = await pageOf(athleteId, after, PAGE);
      for (const row of page) {
        if (Object.keys(heldValuesOf(tableId, row)).length === 0) continue;
        if (!budget.spend()) return false;
        await withholdOne(store, athleteId, tableId, row, c);
      }
      if (page.length < PAGE) break;
      after = str(page[page.length - 1], "$id");
    }
  }

  // 3. Every file the athlete owns in a health bucket that the circle can
  // read, whether or not a row points at it: a clip uploaded and never
  // attached, a poster left by an upload that stopped. A file stamped to the
  // athlete alone is already withheld.
  for (const bucketId of HEALTH_BUCKETS) {
    for (let after: string | null = null; ; ) {
      const page = await store.filesPage(bucketId, after, PAGE);
      for (const file of page) {
        if (athleteOfFile(file.$permissions) !== athleteId || !circleCanRead(athleteId, file.$permissions)) continue;
        if (!budget.spend()) return false;
        try {
          if ((await store.setFilePermissions(bucketId, file.$id, withheldVideoPermissions({ athleteId }))) === "ok") c.files += 1;
        } catch {
          c.failures += 1;
        }
      }
      if (page.length < PAGE) break;
      after = page[page.length - 1].$id;
    }
  }
  return true;
}

/** `existing` and `held` joined, when the two notes are different and both fit the column. */
function mergedNote(tableId: "sets" | "sessions", existing: string, held: string): string | null {
  const max = tableId === "sets" ? SET_NOTES_MAX : SESSION_NOTES_MAX;
  const joined = `${existing}\n\n${held}`;
  return joined.length <= max ? joined : null;
}

async function restore(store: HealthSyncStore, athleteId: string, budget: Budget, c: SyncCounters): Promise<boolean> {
  // 1. Weigh-ins get the circle's read back.
  for (let after: string | null = null; ; ) {
    const page: Row[] = await store.bodyweightPage(athleteId, after, PAGE);
    for (const row of page) {
      if (circleCanRead(athleteId, perms(row))) continue;
      if (!budget.spend()) return false;
      try {
        await revealBodyweightEntry(store.deps, { athleteId, rowId: str(row, "$id") });
        c.bodyweight += 1;
      } catch {
        c.failures += 1;
      }
    }
    if (page.length < PAGE) break;
    after = str(page[page.length - 1], "$id");
  }

  // 2. Holds go back to their rows. A finished hold is deleted, so the cursor
  // is the last hold that is still there: later pages start after it, and a
  // page of stuck holds does not stop the pass.
  let cursor: string | null = null;
  const seen = new Set<string>();
  for (;;) {
    const page: Row[] = await store.holdsPage(athleteId, cursor, PAGE);
    let fresh = 0;
    for (const hold of page) {
      const holdId = str(hold, "$id");
      if (seen.has(holdId)) {
        cursor = holdId;
        continue;
      }
      fresh += 1;
      seen.add(holdId);
      if (!budget.spend()) return false;
      const done = await restoreOne(store, athleteId, hold, c, seen);
      if (!done) cursor = holdId; // still there: pages resume after it
    }
    if (page.length < PAGE || fresh === 0) break;
  }
  return true;
}

/** One hold back onto its row. True when the hold is gone, false when it is left. */
async function restoreOne(store: HealthSyncStore, athleteId: string, hold: Row, c: SyncCounters, seen: Set<string>): Promise<boolean> {
  const holdId = str(hold, "$id");
  const sourceId = str(hold, "source_id");
  const tableId = str(hold, "source_table");
  if ((tableId !== "sets" && tableId !== "sessions") || !sourceId) {
    c.failures += 1;
    return false;
  }
  try {
    const source = await store.getRow(tableId, sourceId);
    if (!source) {
      // Deleted while held. The athlete removed the row, so its note goes and
      // its clip is left unreferenced for the orphan sweep, which checks a
      // fresh backup before it deletes anything.
      await deleteHealthHold(store.deps, holdId);
      c.orphans += 1;
      return true;
    }
    const toWrite: Values = {};
    const heldValues: Values = {};
    let differs = false;
    for (const column of HOLD_COLUMNS) {
      if (!(HEALTH_FIELD_COLUMNS[tableId] as readonly string[]).includes(column)) continue;
      const value = str(hold, column);
      if (!value) continue;
      heldValues[column] = value;
      const now = str(source, column);
      // Never over a value the row has now: it is newer than the hold and not
      // this sync's to overwrite. Two different notes are joined when they fit;
      // anything else that differs is kept for a person to look at.
      if (!now) toWrite[column] = value;
      else if (now === value || (column === "notes" && now.includes(value))) continue;
      else if (column === "notes" && mergedNote(tableId, now, value) !== null) toWrite[column] = mergedNote(tableId, now, value) as string;
      else differs = true;
    }
    if (differs) {
      c.kept += 1;
      return false;
    }
    const clipId = str(hold, "video_file_id");
    if (clipId && !(await restampFiles(store, athleteId, clipId, "shared", c))) return false;
    if (Object.keys(toWrite).length > 0) await restoreHealthColumns(store.deps, { tableId, rowId: sourceId, values: toWrite });
    await deleteHealthHold(store.deps, holdId);
    // A withhold running at the same moment may have reused this hold and then
    // cleared the row. Check the row still carries what was restored; if not,
    // the hold is made again from the values in hand.
    const after = await store.getRow(tableId, sourceId);
    const lost = (Object.keys(heldValues) as HoldColumn[]).filter((column) => !after || !str(after, column));
    if (lost.length > 0) {
      const again: Values = {};
      for (const column of lost) again[column] = heldValues[column];
      seen.add(await ensureHold(store, athleteId, tableId, sourceId, again));
      return false;
    }
    c.holds += 1;
    return true;
  } catch {
    c.failures += 1;
    return false;
  }
}

/**
 * Brings the athlete's stored health data in line with their consent.
 *
 * `budget` caps the rows touched in one call (a route has a time limit);
 * `complete` says whether a second call has anything left to do. A second
 * direction is run once if the consent changed while the first was running.
 */
export async function syncHealthVisibility(
  store: HealthSyncStore,
  athleteId: string,
  options: { budget?: number } = {},
): Promise<HealthSyncResult> {
  if (!athleteId) throw new Error("syncHealthVisibility: athleteId is required");
  const budget = new Budget(options.budget ?? 200);
  const c: SyncCounters = { bodyweight: 0, holds: 0, files: 0, orphans: 0, kept: 0, failures: 0 };

  let consentHeld = healthAllowed(await store.consentState(athleteId));
  let done = consentHeld ? await restore(store, athleteId, budget, c) : await withhold(store, athleteId, budget, c);

  // Consent may have moved while this ran (withdraw then re-grant within the
  // work). Follow the latest word once, rather than leave the opposite state.
  const after = healthAllowed(await store.consentState(athleteId));
  if (after !== consentHeld) {
    consentHeld = after;
    done = consentHeld ? await restore(store, athleteId, budget, c) : await withhold(store, athleteId, budget, c);
  }

  return {
    athleteId,
    direction: consentHeld ? "restore" : "withhold",
    consentHeld,
    ...c,
    complete: done && c.failures === 0 && !budget.spent,
  };
}

/** Rows straight from Appwrite to a state, for a store implementation. */
export const consentStateOf = (rows: ReadonlyArray<Record<string, unknown>>, athleteId: string): ConsentState =>
  stateFromRows(rows.filter((row) => row.user_id === athleteId));

export interface HealthSyncPlan {
  athleteId: string;
  consentHeld: boolean;
  /** Weigh-ins whose stamp would change. */
  bodyweight: number;
  /** Sets and sessions whose note or clip would be moved into (or out of) a hold. */
  rows: number;
  /** Holds that name a row that no longer exists. */
  orphanHolds: number;
}

/**
 * What `syncHealthVisibility` would do for this athlete, with no write at all.
 * The operator script's dry run, and the test that the dry run and the real
 * run agree.
 */
export async function planHealthSync(store: HealthSyncStore, athleteId: string): Promise<HealthSyncPlan> {
  const consentHeld = healthAllowed(await store.consentState(athleteId));
  let bodyweight = 0;
  for (let after: string | null = null; ; ) {
    const page: Row[] = await store.bodyweightPage(athleteId, after, PAGE);
    for (const row of page) if (circleCanRead(athleteId, perms(row)) === !consentHeld) bodyweight += 1;
    if (page.length < PAGE) break;
    after = str(page[page.length - 1], "$id");
  }
  let rows = 0;
  let orphanHolds = 0;
  if (consentHeld) {
    for (let after: string | null = null; ; ) {
      const page: Row[] = await store.holdsPage(athleteId, after, PAGE);
      for (const hold of page) {
        const table = str(hold, "source_table");
        const source = table ? await store.getRow(table, str(hold, "source_id")) : null;
        if (source) rows += 1;
        else orphanHolds += 1;
      }
      if (page.length < PAGE) break;
      after = str(page[page.length - 1], "$id");
    }
  } else {
    for (const tableId of ["sets", "sessions"] as const) {
      const pageOf = tableId === "sets" ? store.setsPage.bind(store) : store.sessionsPage.bind(store);
      for (let after: string | null = null; ; ) {
        const page: Row[] = await pageOf(athleteId, after, PAGE);
        rows += page.filter((row) => Object.keys(heldValuesOf(tableId, row)).length > 0).length;
        if (page.length < PAGE) break;
        after = str(page[page.length - 1], "$id");
      }
    }
  }
  return { athleteId, consentHeld, bodyweight, rows, orphanHolds };
}
