import { stateFromRows, type ConsentState } from "@/lib/legal/consent";
import {
  HEALTH_BUCKETS,
  HOLD_COLUMNS,
  healthAllowed,
  heldValuesOf,
  isHealthFieldTable,
  isHealthRow,
  sourceColumnOf,
  type HealthFieldTable,
  type HoldColumn,
} from "@/lib/legal/health-gate";
import { posterIdFor } from "./poster";
import { circleCanRead, videoPermissions, withheldVideoPermissions } from "./policy";
import { athleteOfFile } from "./health-verdict";
import { proxyIdFor } from "./proxy";
import { isAuthentic, type Row } from "./provenance";
import {
  clearHealthColumns,
  createHealthHold,
  deleteHealthHold,
  healthHoldRowId,
  restoreHealthColumns,
  revealAthleteComment,
  revealBodyweightEntry,
  withholdAthleteComment,
  withholdBodyweightEntry,
} from "./health-write";
import { SESSION_NOTES_MAX, SET_NOTES_MAX, type WriteDeps } from "./write";

/** `sick_days.note`'s column size (schema). */
export const SICK_NOTE_MAX = 200;

/**
 * The withdrawal and re-grant sync (docs/health-consent-gate.md).
 *
 * Appwrite stamps access per row and has no column-level permission, so
 * "hidden from the coach" is something this module makes true, row by row,
 * rather than something a policy states:
 *
 *   - a weigh-in is all health data, so it is re-stamped without the circle's
 *     read (and re-stamped back on re-grant);
 *   - an athlete's own reply on a clip thread is likewise all health text, so
 *     it is re-stamped without the circle's read (a coach's own comment is
 *     never touched);
 *   - a set's, a session's or a sick day's note and a set's clip pointers are
 *     health data inside an otherwise ordinary row (the call-in itself stays
 *     visible), so the values are moved into `health_holds`, which only the
 *     athlete can read, and the row's columns are cleared. The clip, its
 *     poster and its proxy are files, so their own stamps lose the circle's
 *     read too;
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
 * Whose it is, checked before anything is acted on with the API key. A set,
 * session or sick day is touched only if its stamp proves its athlete wrote it
 * (`isAuthentic`), and a file is restamped or deleted only if its own stamp
 * names the athlete (`ownedFile`). Both columns are the athlete's to write
 * freely, so a pointer to somebody else's file id, or a row that claims
 * somebody else as its athlete, must never make the key act on what is not
 * theirs.
 *
 * No SDK here, so the Functions bundle and the tests can both use it. The
 * store port is implemented over node-appwrite in health-sync-admin.ts.
 */

const PAGE = 50;

/**
 * Files per list call in the bucket scans. The store asks Appwrite for 100 at
 * a time (its ceiling), so a page of 50 read the same 100 twice: this is one
 * call per 100 files instead of about two.
 */
export const FILE_PAGE = 100;

/**
 * A ceiling on the bucket scans of one call (round-2 finding 4). Storage
 * cannot filter on a stamp, an owner or a name that carries one (file ids are
 * random, the name is the athlete's own file name), so finding the files an
 * athlete owns means walking the whole bucket, three times per call. For the
 * operator scripts that is right and unbounded (`maxFilePages` unset). For a
 * request the athlete can repeat, it is a cost they set, so the routes pass
 * `REQUEST_FILE_PAGES`: when the scan stops at the cap the result says so
 * (`filesLimited`), is NOT complete, and carries a `fileCursor` the browser
 * hands back so the next request carries on from there (round-4 N1). The cap
 * is shared by the three buckets, read round-robin, so none starves another.
 */
export const REQUEST_FILE_PAGES = 30;

export type HealthBucket = (typeof HEALTH_BUCKETS)[number];

/**
 * Where a ceiling-limited file scan stopped, so the next request carries on
 * from there instead of walking the same first files again (round-4 N1).
 * `buckets` lists the buckets still to scan, each with the file id to resume
 * after ("" = from the start); a bucket that is not listed is finished.
 * `direction` says what the scan was doing, and a cursor for a different
 * direction is ignored (the consent moved between the two requests).
 *
 * The browser hands it back, so it is the caller's to forge. That is harmless:
 * a cursor only decides where the walk starts, ownership is still checked on
 * every file, and skipping files only leaves the caller's own unscanned.
 */
export interface FileScanCursor {
  direction: SyncDirection | "prune";
  buckets: Partial<Record<HealthBucket, string>>;
  /**
   * How many times this scan has restarted a bucket on a cursor it could not
   * confirm (a refused list, or a cursor file that could not be looked up);
   * absent for none. The server keeps no state between requests, so this is
   * what bounds those restarts (`MAX_UNCONFIRMED_RESTARTS`).
   */
  retries?: number;
}

/** Restarts on an unconfirmed cursor a scan may carry across requests before it fails loudly instead of looping. */
export const MAX_UNCONFIRMED_RESTARTS = 2;

const FILE_ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/;

/** A cursor from a request body, or null when it is absent or not the shape this module writes. */
export function parseFileScanCursor(input: unknown): FileScanCursor | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const { direction, buckets } = input as { direction?: unknown; buckets?: unknown };
  if (direction !== "withhold" && direction !== "restore" && direction !== "prune") return null;
  if (typeof buckets !== "object" || buckets === null || Array.isArray(buckets)) return null;
  const out: FileScanCursor["buckets"] = {};
  for (const bucketId of HEALTH_BUCKETS) {
    const after = (buckets as Record<string, unknown>)[bucketId];
    if (after === undefined) continue;
    if (typeof after !== "string" || (after !== "" && !FILE_ID_SHAPE.test(after))) return null;
    out[bucketId] = after;
  }
  const { retries } = input as { retries?: unknown };
  if (retries !== undefined && !(Number.isInteger(retries) && (retries as number) >= 0 && (retries as number) <= MAX_UNCONFIRMED_RESTARTS)) return null;
  // The scan never writes a cursor with nothing left (it writes none), so an
  // empty one is forged: read as a cursor it would make a scan that read
  // nothing report complete.
  if (Object.keys(out).length === 0) return null;
  return { direction, buckets: out, ...(retries ? { retries: retries as number } : {}) };
}

/** A store's answer when a list cursor names a file that is not there (as against a bucket that is not there). */
export class FileCursorNotFound extends Error {
  constructor(bucketId: string, cursor: string) {
    super(`list cursor ${cursor} not found in ${bucketId}`);
  }
}

type ScanDirection = FileScanCursor["direction"];
type ListedFile = { $id: string; $permissions: string[]; $updatedAt?: string };

/**
 * One call's walk over the three health buckets: how many list calls it may
 * still spend, which buckets are left and where each stands. The buckets are
 * read round-robin, one list call each per turn, so a bucket that is empty or
 * short finishes at once and a big one cannot starve the others of the
 * ceiling (a set_videos of 3,000 clips used to use all of it, and a poster or
 * a proxy was never looked at).
 */
export class FileScan {
  /** The ceiling stopped the walk before every bucket was read to its end. */
  limited = false;
  private left: number;
  private direction: ScanDirection;
  private todo = new Map<HealthBucket, string>();
  private resumed = new Map<HealthBucket, string>();
  private retries = 0;
  constructor(max: number | undefined, direction: ScanDirection, resume?: FileScanCursor | null) {
    this.left = max === undefined ? Number.POSITIVE_INFINITY : Math.max(0, max);
    this.direction = direction;
    this.begin(direction, resume);
  }
  /** Starts the walk again for `direction` (the ceiling already spent stays spent), from `resume` when it is for that direction. */
  begin(direction: ScanDirection, resume?: FileScanCursor | null): void {
    this.direction = direction;
    this.limited = false;
    this.todo.clear();
    this.resumed.clear();
    this.retries = 0;
    const usable = resume && resume.direction === direction ? resume : null;
    this.retries = usable?.retries ?? 0;
    for (const bucketId of HEALTH_BUCKETS) {
      const at = usable?.buckets[bucketId];
      if (usable === null) this.todo.set(bucketId, "");
      else if (at !== undefined) {
        this.todo.set(bucketId, at);
        if (at) this.resumed.set(bucketId, at);
      }
    }
  }
  /** The buckets still to read, in bucket order. */
  pending(): HealthBucket[] {
    return HEALTH_BUCKETS.filter((bucketId) => this.todo.has(bucketId));
  }
  /** Every bucket was read to its end. */
  get finished(): boolean {
    return this.todo.size === 0;
  }
  /** The file id the next list call for this bucket starts after. */
  after(bucketId: HealthBucket): string | null {
    return this.todo.get(bucketId) || null;
  }
  /** Spends one list call. False, and `limited`, when the ceiling is reached; the walk stops there. */
  take(): boolean {
    if (this.left <= 0) {
      this.limited = true;
      return false;
    }
    this.left -= 1;
    return true;
  }
  advance(bucketId: HealthBucket, after: string | null): void {
    this.todo.set(bucketId, after ?? "");
  }
  done(bucketId: HealthBucket): void {
    this.todo.delete(bucketId);
  }
  /**
   * A page of the bucket. A cursor carried over from an earlier request may
   * name a file that has since been deleted. Whether the store says so (a
   * refusal, or `FileCursorNotFound`) or answers with an empty list, that is
   * not "nothing left": the bucket is read again from its start, never taken
   * as finished. A missing bucket is a different answer and is the store's to
   * give (no files); it never reaches here as an error.
   *
   * An empty list for a carried cursor is also what the real end of a bucket
   * looks like when the ceiling stopped the last request exactly at its last
   * file, so it is not restarted on sight (that never finishes, round-5 R5-1):
   * the cursor file is looked up. Gone, the bucket restarts. Still there, with
   * nothing after it, the bucket is done. A lookup that fails is unconfirmed
   * and restarts, at most `MAX_UNCONFIRMED_RESTARTS` times across the requests
   * of one scan, then fails the call rather than loop. The lookup and a restart
   * are one extra call each, at most once per bucket per request, and are not
   * charged to the list-call ceiling.
   */
  async page(
    store: Pick<HealthSyncStore, "filesPage" | "getFilePermissions">,
    bucketId: HealthBucket,
    after: string | null,
  ): Promise<ListedFile[]> {
    if (after === null) return store.filesPage(bucketId, null, FILE_PAGE);
    const carried = this.resumed.get(bucketId) === after;
    if (carried) this.resumed.delete(bucketId);
    let page: ListedFile[];
    try {
      page = await store.filesPage(bucketId, after, FILE_PAGE);
    } catch (error) {
      if (error instanceof FileCursorNotFound) return this.restart(store, bucketId);
      // A carried-over cursor's refusal cannot be told from a stale cursor, so it restarts.
      if (carried) return this.restart(store, bucketId, true);
      throw error;
    }
    // Only a carried-over cursor is doubted when it lists nothing: one this
    // scan wrote itself names a file it just listed.
    if (!carried || page.length > 0) return page;
    let there: boolean;
    try {
      there = (await store.getFilePermissions(bucketId, after)) !== null;
    } catch {
      return this.restart(store, bucketId, true);
    }
    return there ? page : this.restart(store, bucketId);
  }
  private restart(store: Pick<HealthSyncStore, "filesPage">, bucketId: HealthBucket, unconfirmed = false): Promise<ListedFile[]> {
    if (unconfirmed) {
      if (this.retries >= MAX_UNCONFIRMED_RESTARTS) {
        throw new Error(`file scan of ${bucketId}: the carried cursor could not be confirmed after ${this.retries} restarts`);
      }
      this.retries += 1;
    }
    this.todo.set(bucketId, "");
    return store.filesPage(bucketId, null, FILE_PAGE);
  }
  /** Where to carry on, or null when every bucket is done. */
  cursor(): FileScanCursor | null {
    if (this.todo.size === 0) return null;
    return {
      direction: this.direction,
      buckets: Object.fromEntries(this.todo) as FileScanCursor["buckets"],
      ...(this.retries > 0 ? { retries: this.retries } : {}),
    };
  }
}

/**
 * Reads the pending buckets round-robin, one list call per bucket per turn,
 * handing each page to `visit`, which returns the cursor for the bucket's
 * next page (its last file id, or for the prune the last file still there) or
 * "stop" to end the walk (the row budget ran out). False when stopped. A
 * ceiling stop is not "stop": it leaves `scan.limited` set and the buckets
 * pending, and `scan.cursor()` says where to carry on.
 */
export async function walkFiles(
  store: Pick<HealthSyncStore, "filesPage" | "getFilePermissions">,
  scan: FileScan,
  visit: (bucketId: HealthBucket, page: ListedFile[], after: string | null) => Promise<string | null | "stop">,
): Promise<boolean> {
  while (!scan.finished) {
    for (const bucketId of scan.pending()) {
      if (!scan.take()) return true;
      const page = await scan.page(store, bucketId, scan.after(bucketId));
      const next = await visit(bucketId, page, scan.after(bucketId));
      if (next === "stop") return false;
      if (page.length < FILE_PAGE) scan.done(bucketId);
      else scan.advance(bucketId, next);
    }
  }
  return true;
}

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
  /** A file's stamp, or null when the file is not there. */
  getFilePermissions(bucketId: string, fileId: string): Promise<string[] | null>;
}

/**
 * Whose a file is, from its own stamp, which only its uploader could have
 * written (`delete("user:<id>")`, athleteOfFile). "foreign" is a file stamped
 * for somebody else or for nobody: never acted on, whatever a row says about
 * it.
 */
export async function ownedFile(
  port: Pick<HealthRowPort, "getFilePermissions">,
  athleteId: string,
  bucketId: string,
  fileId: string,
): Promise<"mine" | "foreign" | "missing"> {
  const permissions = await port.getFilePermissions(bucketId, fileId);
  if (permissions === null) return "missing";
  return athleteOfFile(permissions) === athleteId ? "mine" : "foreign";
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
  /** A page of the athlete's sick days that carry a note. */
  sickDaysPage(athleteId: string, after: string | null, limit: number): Promise<Row[]>;
  /** A page of the comments on the athlete's sets that the athlete wrote themselves. */
  commentsPage(athleteId: string, after: string | null, limit: number): Promise<Row[]>;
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
  /** The athlete's own replies on clip threads re-stamped. */
  comments: number;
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
  /**
   * The bucket scan stopped at its ceiling (`maxFilePages`), so files beyond it
   * were not looked at yet. Rows, holds and the files they name were. Only a
   * request sets a ceiling. The result is then not `complete`, and
   * `fileCursor` says where the next call carries on.
   */
  filesLimited: boolean;
  /** Buckets still to scan and where, for the next call (`options.fileCursor`); null when every bucket was read to its end. */
  fileCursor: FileScanCursor | null;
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

/**
 * The files a hold names: its clip's derived poster and proxy, and any poster
 * or proxy id it names itself. Only names: whether a file is the athlete's is
 * `ownedFile`'s question, asked before any is touched.
 */
export function heldFileRefs(hold: Row): Array<{ bucketId: string; fileId: string }> {
  const [clipBucket, posterBucket, proxyBucket] = HEALTH_BUCKETS;
  const files: Array<{ bucketId: string; fileId: string }> = [];
  const clipId = str(hold, "video_file_id");
  if (clipId) files.push(...clipFilesOf(clipId));
  for (const [bucketId, column] of [
    [clipBucket, "video_file_id"],
    [posterBucket, "video_poster_id"],
    [proxyBucket, "video_proxy_id"],
  ] as const) {
    const fileId = str(hold, column);
    if (fileId && !files.some((f) => f.bucketId === bucketId && f.fileId === fileId)) files.push({ bucketId, fileId });
  }
  return files;
}

/**
 * Whether a weigh-in is this athlete's own and proves it (`isAuthentic`: its
 * stamp carries `update("user:<athlete_id>")`, which only that account could
 * have stamped). The withhold and reveal helpers write a fresh stamp that
 * carries that proof, so a forged row (naming this athlete, stamped for
 * somebody else) that the sync re-stamped would come out looking authentic.
 * A row that does not prove itself is never re-stamped, either way.
 */
const ownWeighIn = (athleteId: string, row: Row): boolean => str(row, "athlete_id") === athleteId && isAuthentic("bodyweight_entries", row);

/** The same for an athlete's own reply on a clip thread (author and athlete are this athlete, stamp proves the author). */
const ownReply = (athleteId: string, row: Row): boolean =>
  isHealthRow("set_comments", row) && str(row, "athlete_id") === athleteId && isAuthentic("set_comments", row);

/** The tables whose values move into holds, in the order the sync visits them. */
const HOLD_TABLES = ["sets", "sessions", "sick_days"] as const;

function pagerFor(store: HealthSyncStore, tableId: HealthFieldTable) {
  const pager = tableId === "sets" ? store.setsPage : tableId === "sessions" ? store.sessionsPage : store.sickDaysPage;
  return pager.bind(store);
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

export type SyncCounters = Pick<HealthSyncResult, "bodyweight" | "comments" | "holds" | "files" | "orphans" | "kept" | "failures">;

export const newCounters = (): SyncCounters => ({ bodyweight: 0, comments: 0, holds: 0, files: 0, orphans: 0, kept: 0, failures: 0 });

async function restampFiles(
  store: HealthRowPort,
  athleteId: string,
  refs: ReadonlyArray<{ bucketId: string; fileId: string }>,
  to: "withheld" | "shared",
  c: SyncCounters,
): Promise<boolean> {
  const permissions = to === "withheld" ? withheldVideoPermissions({ athleteId }) : videoPermissions({ athleteId });
  let ok = true;
  for (const file of refs) {
    try {
      // The pointer is the athlete's to write, so it proves nothing about the
      // file. Only a file that is stamped as this athlete's is touched; one
      // that is somebody else's is left exactly as it is (and the caller still
      // clears the pointer, so the row stops naming it).
      if ((await ownedFile(store, athleteId, file.bucketId, file.fileId)) !== "mine") continue;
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
async function ensureHold(port: HealthRowPort, athleteId: string, tableId: HealthFieldTable, sourceId: string, values: Values): Promise<string> {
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
  tableId: HealthFieldTable,
  row: Row,
  c: SyncCounters,
): Promise<"moved" | "empty" | "left" | "foreign"> {
  const values = heldValuesOf(tableId, row);
  const columns = Object.keys(values) as HoldColumn[];
  if (columns.length === 0) return "empty";
  // A row that does not prove its athlete wrote it is not this athlete's data,
  // whoever it names: a forged row naming the athlete, with a pointer at their
  // clip, would otherwise get that clip held (and, on its deletion, removed).
  if (str(row, "athlete_id") !== athleteId || !isAuthentic(tableId, row)) return "foreign";
  const sourceId = str(row, "$id");
  try {
    const holdId = await ensureHold(port, athleteId, tableId, sourceId, values);
    // Every file the row names: the clip with its derived poster and proxy, and
    // a poster or proxy named on its own (an update that carried only
    // `video_proxy_id` or `video_poster_id`, which the browser never writes but
    // a modified client can). A pointer held without its file withheld leaves
    // the footage readable by the coach through the file's own id.
    const refs = heldFileRefs(values as Row);
    if (refs.length > 0 && !(await restampFiles(port, athleteId, refs, "withheld", c))) {
      // A file is still readable by the coach. Do not clear the pointer and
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

async function withhold(store: HealthSyncStore, athleteId: string, budget: Budget, c: SyncCounters, scan: FileScan): Promise<boolean> {
  // 1. Weigh-ins: the whole row is health data, so the stamp is what changes.
  for (let after: string | null = null; ; ) {
    const page: Row[] = await store.bodyweightPage(athleteId, after, PAGE);
    for (const row of page) {
      if (!ownWeighIn(athleteId, row) || !circleCanRead(athleteId, perms(row))) continue;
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

  // 1b. The athlete's own replies on clip threads: the row is the health text,
  // so the stamp is what changes.
  for (let after: string | null = null; ; ) {
    const page: Row[] = await store.commentsPage(athleteId, after, PAGE);
    for (const row of page) {
      if (!ownReply(athleteId, row) || !circleCanRead(athleteId, perms(row))) continue;
      if (!budget.spend()) return false;
      try {
        await withholdAthleteComment(store.deps, { athleteId, rowId: str(row, "$id") });
        c.comments += 1;
      } catch {
        c.failures += 1;
      }
    }
    if (page.length < PAGE) break;
    after = str(page[page.length - 1], "$id");
  }

  // 2. Sets, sessions and sick days: move the values out, clear the columns.
  // The rows stay (only their columns are cleared), so a cursor over them
  // stays valid and a page of rows that could not be moved does not stop the
  // pass.
  for (const tableId of HOLD_TABLES) {
    const pageOf = pagerFor(store, tableId);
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
  return walkFiles(store, scan, async (bucketId, page) => {
    for (const file of page) {
      if (athleteOfFile(file.$permissions) !== athleteId || !circleCanRead(athleteId, file.$permissions)) continue;
      if (!budget.spend()) return "stop";
      try {
        if ((await store.setFilePermissions(bucketId, file.$id, withheldVideoPermissions({ athleteId }))) === "ok") c.files += 1;
      } catch {
        c.failures += 1;
      }
    }
    return page.length > 0 ? page[page.length - 1].$id : null;
  });
}

const NOTE_MAX = { sets: SET_NOTES_MAX, sessions: SESSION_NOTES_MAX, sick_days: SICK_NOTE_MAX } as const;

/** `existing` and `held` joined, when the two notes are different and both fit the column. */
function mergedNote(tableId: HealthFieldTable, existing: string, held: string): string | null {
  const joined = `${existing}\n\n${held}`;
  return joined.length <= NOTE_MAX[tableId] ? joined : null;
}

/**
 * Whether `note` is already on the row, as the whole note or as one of the
 * blank-line separated parts a join made. Exact, not a substring: a held note
 * that only happens to be contained in a longer one ("knee" in "knee hurt
 * badly") is a different note and must survive. Parts, so a join that was
 * written before a crash is not joined a second time.
 */
export function hasNote(existing: string, note: string): boolean {
  const have = existing.trim();
  const want = note.trim();
  if (!want) return true;
  return have === want || have.split("\n\n").some((part) => part.trim() === want);
}

async function restore(store: HealthSyncStore, athleteId: string, budget: Budget, c: SyncCounters, scan: FileScan): Promise<boolean> {
  // 1. Weigh-ins get the circle's read back.
  for (let after: string | null = null; ; ) {
    const page: Row[] = await store.bodyweightPage(athleteId, after, PAGE);
    for (const row of page) {
      if (!ownWeighIn(athleteId, row) || circleCanRead(athleteId, perms(row))) continue;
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

  // 1b. The athlete's own replies get the circle's read back.
  for (let after: string | null = null; ; ) {
    const page: Row[] = await store.commentsPage(athleteId, after, PAGE);
    for (const row of page) {
      if (!ownReply(athleteId, row) || circleCanRead(athleteId, perms(row))) continue;
      if (!budget.spend()) return false;
      try {
        await revealAthleteComment(store.deps, { athleteId, rowId: str(row, "$id") });
        c.comments += 1;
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

  // 3. Every file the athlete owns in a health bucket that the circle cannot
  // read, whether or not a hold names it: the mirror of the withdrawal's files
  // pass. A clip uploaded and never attached, or a poster nothing points at,
  // was withheld by that pass and has no hold to bring it back, so without
  // this it stays hidden from the coach for good after a re-grant.
  return walkFiles(store, scan, async (bucketId, page) => {
    for (const file of page) {
      if (athleteOfFile(file.$permissions) !== athleteId || circleCanRead(athleteId, file.$permissions)) continue;
      if (!budget.spend()) return "stop";
      try {
        if ((await store.setFilePermissions(bucketId, file.$id, videoPermissions({ athleteId }))) === "ok") c.files += 1;
      } catch {
        c.failures += 1;
      }
    }
    return page.length > 0 ? page[page.length - 1].$id : null;
  });
}

/** One hold back onto its row. True when the hold is gone, false when it is left. */
async function restoreOne(store: HealthSyncStore, athleteId: string, hold: Row, c: SyncCounters, seen: Set<string>): Promise<boolean> {
  const holdId = str(hold, "$id");
  const sourceId = str(hold, "source_id");
  const tableId = str(hold, "source_table");
  if (!isHealthFieldTable(tableId) || !sourceId) {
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
    // A hold goes back only to a row that is this athlete's and proves it. A
    // hold that names some other row (a forged one, or an id that now belongs
    // to somebody else) is left, and counted for a person to look at, rather
    // than written onto what is not theirs.
    if (str(source, "athlete_id") !== athleteId || !isAuthentic(tableId, source)) {
      c.kept += 1;
      return false;
    }
    const toWrite: Values = {};
    const heldValues: Values = {};
    let differs = false;
    for (const column of HOLD_COLUMNS) {
      const sourceColumn = sourceColumnOf(tableId, column);
      if (!sourceColumn) continue;
      const value = str(hold, column);
      if (!value) continue;
      heldValues[column] = value;
      const now = str(source, sourceColumn);
      // Never over a value the row has now: it is newer than the hold and not
      // this sync's to overwrite. Two different notes are joined when they fit;
      // anything else that differs is kept for a person to look at.
      if (!now) toWrite[column] = value;
      else if (now === value || (column === "notes" && hasNote(now, value))) continue;
      else if (column === "notes" && mergedNote(tableId, now, value) !== null) toWrite[column] = mergedNote(tableId, now, value) as string;
      else differs = true;
    }
    if (differs) {
      c.kept += 1;
      return false;
    }
    const refs = heldFileRefs(hold);
    if (refs.length > 0 && !(await restampFiles(store, athleteId, refs, "shared", c))) return false;
    if (Object.keys(toWrite).length > 0) await restoreHealthColumns(store.deps, { tableId, rowId: sourceId, values: toWrite });
    await deleteHealthHold(store.deps, holdId);
    // A withhold running at the same moment may have reused this hold and then
    // cleared the row. Check the row still carries what was restored; if not,
    // the hold is made again from the values in hand.
    const after = await store.getRow(tableId, sourceId);
    const lost = (Object.keys(heldValues) as HoldColumn[]).filter((column) => !after || !str(after, sourceColumnOf(tableId, column) ?? column));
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
  options: { budget?: number; maxFilePages?: number; fileCursor?: FileScanCursor | null } = {},
): Promise<HealthSyncResult> {
  if (!athleteId) throw new Error("syncHealthVisibility: athleteId is required");
  const budget = new Budget(options.budget ?? 200);
  const c: SyncCounters = newCounters();
  const directionOf = (held: boolean): SyncDirection => (held ? "restore" : "withhold");

  let consentHeld = healthAllowed(await store.consentState(athleteId));
  // One ceiling for the whole call, the second direction included. A cursor
  // from an earlier request is used only for the direction it was written for.
  const scan = new FileScan(options.maxFilePages, directionOf(consentHeld), options.fileCursor);
  let done = consentHeld ? await restore(store, athleteId, budget, c, scan) : await withhold(store, athleteId, budget, c, scan);

  // Consent may have moved while this ran (withdraw then re-grant within the
  // work). Follow the latest word once, rather than leave the opposite state.
  const after = healthAllowed(await store.consentState(athleteId));
  if (after !== consentHeld) {
    consentHeld = after;
    scan.begin(directionOf(consentHeld), null);
    done = consentHeld ? await restore(store, athleteId, budget, c, scan) : await withhold(store, athleteId, budget, c, scan);
  }

  return {
    athleteId,
    direction: consentHeld ? "restore" : "withhold",
    consentHeld,
    ...c,
    // A scan the ceiling stopped is not complete: files past it were not
    // looked at, so nothing may call this athlete clean (round-4 N1).
    complete: done && c.failures === 0 && !budget.spent && scan.finished,
    filesLimited: scan.limited,
    fileCursor: scan.cursor(),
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
  /** The athlete's own replies on clip threads whose stamp would change. */
  comments: number;
  /** Rows (sets, sessions, sick days) whose note or clip would be moved into (or out of) a hold. */
  rows: number;
  /** Holds that name a row that no longer exists. */
  orphanHolds: number;
  /** Files the athlete owns whose stamp would change. */
  files: number;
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
    for (const row of page) if (ownWeighIn(athleteId, row) && circleCanRead(athleteId, perms(row)) === !consentHeld) bodyweight += 1;
    if (page.length < PAGE) break;
    after = str(page[page.length - 1], "$id");
  }
  let comments = 0;
  for (let after: string | null = null; ; ) {
    const page: Row[] = await store.commentsPage(athleteId, after, PAGE);
    for (const row of page) {
      if (ownReply(athleteId, row) && circleCanRead(athleteId, perms(row)) === !consentHeld) comments += 1;
    }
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
    for (const tableId of HOLD_TABLES) {
      const pageOf = pagerFor(store, tableId);
      for (let after: string | null = null; ; ) {
        const page: Row[] = await pageOf(athleteId, after, PAGE);
        rows += page.filter(
          (row) => Object.keys(heldValuesOf(tableId, row)).length > 0 && str(row, "athlete_id") === athleteId && isAuthentic(tableId, row),
        ).length;
        if (page.length < PAGE) break;
        after = str(page[page.length - 1], "$id");
      }
    }
  }
  let files = 0;
  for (const bucketId of HEALTH_BUCKETS) {
    for (let after: string | null = null; ; ) {
      const page = await store.filesPage(bucketId, after, FILE_PAGE);
      for (const file of page) {
        if (athleteOfFile(file.$permissions) === athleteId && circleCanRead(athleteId, file.$permissions) === !consentHeld) files += 1;
      }
      if (page.length < FILE_PAGE) break;
      after = page[page.length - 1].$id;
    }
  }
  return { athleteId, consentHeld, bodyweight, comments, rows, orphanHolds, files };
}
