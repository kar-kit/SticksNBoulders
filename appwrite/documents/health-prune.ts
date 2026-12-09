import { healthAllowed, HEALTH_BUCKETS, isHealthRow } from "@/lib/legal/health-gate";
import { circleCanRead } from "./policy";
import { athleteOfFile } from "./health-verdict";
import { FILE_PAGE, FileScan, heldFileRefs, ownedFile, walkFiles, type FileScanCursor, type HealthSyncStore } from "./health-sync";
import { deleteHealthHold } from "./health-write";
import type { Row } from "./provenance";

/**
 * The hold limit (docs/health-consent-gate.md): what is held after a
 * WITHDRAWAL is deleted 90 days after it, or sooner when the athlete asks.
 *
 * Held means four things: the holds (a set's, a session's or a sick day's
 * note, and a set's clip pointers), the weigh-ins and the athlete's own
 * replies on clip threads (both stamped athlete-only), and the clip, poster
 * and proxy files stamped athlete-only. This deletes all four, for one
 * athlete.
 *
 * Whose clock, and whose data (Joey, 8 Dec 2026):
 *
 *   - An athlete who WITHDREW (the latest health consent row is a withdrawal)
 *     has a date: the withdrawal's. Once it is 90 days old everything
 *     health-gated for them is due, however late it was held.
 *   - An athlete who never agreed, or whose consent is outdated (a grant to
 *     older wording), has no withdrawal row and so no date. Nothing of theirs
 *     is auto-deleted: it stays hidden from the coach, in `health_holds` and
 *     under athlete-only stamps, and the prune skips them and says so
 *     ("kept, not deleted"). They can delete it themselves ("Delete what's
 *     held now", `force`) or by a DSAR erasure, or get it back by agreeing.
 *
 * `force` is the athlete's own request: the age check is skipped, but only
 * what is actually withheld goes, and never while the consent is held.
 *
 * Never deletes for an athlete who holds the consent, and stops if the consent
 * comes back part way (re-read before each kind of item), because the restore
 * sync would then be looking for what this had removed.
 *
 * Never deletes a file that is not stamped as the athlete's own: a hold, like
 * a set, names its files in columns the athlete could write, so the name
 * proves nothing (`ownedFile`).
 *
 * Order, so a crash never loses track of anything: a hold's files go before
 * the hold, and the files pass after it also catches any withheld file nothing
 * points at. Running it again finishes the job. Pure of the SDK: the store is
 * implemented over node-appwrite in health-sync-admin.ts.
 */

export const HOLD_DAYS = 90;
const DAY_MS = 86_400_000;
const PAGE = 50;

export interface HealthPruneStore extends HealthSyncStore {
  /** Deletes a file. One that is not there is fine. */
  deleteFile(bucketId: string, fileId: string): Promise<void>;
}

export interface HealthPruneOptions {
  now: Date;
  /** The athlete asked: skip the age check. Still refused while the consent is held; deletes only what is withheld. */
  force?: boolean;
  /** Count and write nothing. */
  dryRun?: boolean;
  /**
   * Deletions in one call: every hold, weigh-in, reply and file counts as one
   * (round-4 N6; a hold and its three files used to be one unit and four
   * deletions). A route has a time limit; the caller asks again while
   * `complete` is false. `SNB_HEALTH_PRUNE_MAX_DELETIONS` is this, summed.
   */
  budget?: number;
  /**
   * For an athlete whose held data is kept (never agreed, or outdated), count
   * what is kept so the dry run can say so. Reads only; off for the route.
   */
  countKept?: boolean;
  /**
   * List calls the bucket scans may spend in this call (`REQUEST_FILE_PAGES`
   * for the athlete's own request). Unset, which is the operator's run, the
   * scan walks every bucket. Past the ceiling the scan stops, the result says
   * `filesLimited` and is not `complete`, and `fileCursor` says where the next
   * call carries on (pass it back as `fileCursor`).
   */
  maxFilePages?: number;
  /** Where an earlier, ceiling-limited call stopped. Ignored unless it was written by a prune. */
  fileCursor?: FileScanCursor | null;
}

export interface HealthPruneResult {
  athleteId: string;
  /** "consent-held": nothing is held, nothing was touched. "consent-returned": the consent came back part way. */
  refused: "consent-held" | "consent-returned" | null;
  /** The athlete's withdrawal is 90 days old, or `force`. */
  due: boolean;
  /** When the withdrawal's 90 days end, ISO; null when there is no withdrawal row. */
  dueAt: string | null;
  /**
   * True for an athlete who never agreed or whose consent is outdated (no
   * withdrawal row) and who did not ask: their held data is kept, not deleted.
   */
  kept: boolean;
  /** What is kept for such an athlete, when `countKept` was asked; 0 otherwise. */
  keptItems: number;
  /**
   * The oldest time any of it was hidden, ISO, when `countKept` was asked and
   * something is kept; null otherwise. A floor (see `countKept`).
   */
  oldestKeptAt: string | null;
  holds: number;
  bodyweight: number;
  comments: number;
  files: number;
  failures: number;
  /** Nothing left to do. False when the budget ran out, something failed, or the consent came back. */
  complete: boolean;
  /** The bucket scan stopped at `maxFilePages`: files beyond it were not looked at yet, so `complete` is false. */
  filesLimited: boolean;
  /** Buckets still to scan and where, for the next call; null when every bucket was read to its end. */
  fileCursor: FileScanCursor | null;
}

const str = (row: Row, key: string): string => (typeof row[key] === "string" ? (row[key] as string) : "");
const perms = (row: Row): string[] => (Array.isArray(row.$permissions) ? row.$permissions.filter((p): p is string => typeof p === "string") : []);

/**
 * What is held for an athlete whose data is kept: holds, withheld weigh-ins and
 * replies, withheld files. Reads only. Also the oldest date any of it was
 * hidden, so a limit on never-agreed data (an open decision, docs/health-consent-gate.md,
 * "Never-agreed data has no end date") has a number to be set against. The date
 * is a hold's `held_at`, or else the row's or file's `$updatedAt`, which is when
 * it was last re-stamped and so can only be later than the first hiding: the age
 * printed is a floor, not an exact figure.
 */
async function countKept(store: HealthPruneStore, athleteId: string): Promise<{ n: number; oldest: number | null }> {
  let n = 0;
  let oldest: number | null = null;
  const seen = (value: unknown) => {
    const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
    if (!Number.isNaN(at) && (oldest === null || at < oldest)) oldest = at;
  };
  for (let after: string | null = null; ; ) {
    const page: Row[] = await store.holdsPage(athleteId, after, PAGE);
    n += page.length;
    for (const hold of page) seen(hold.held_at ?? hold.$createdAt);
    if (page.length < PAGE) break;
    after = str(page[page.length - 1], "$id");
  }
  for (let after: string | null = null; ; ) {
    const page: Row[] = await store.bodyweightPage(athleteId, after, PAGE);
    const hidden = page.filter((row) => !circleCanRead(athleteId, perms(row)));
    n += hidden.length;
    for (const row of hidden) seen(row.$updatedAt);
    if (page.length < PAGE) break;
    after = str(page[page.length - 1], "$id");
  }
  for (let after: string | null = null; ; ) {
    const page: Row[] = await store.commentsPage(athleteId, after, PAGE);
    const hidden = page.filter((row) => isHealthRow("set_comments", row) && !circleCanRead(athleteId, perms(row)));
    n += hidden.length;
    for (const row of hidden) seen(row.$updatedAt);
    if (page.length < PAGE) break;
    after = str(page[page.length - 1], "$id");
  }
  for (const bucketId of HEALTH_BUCKETS) {
    for (let after: string | null = null; ; ) {
      const page = await store.filesPage(bucketId, after, FILE_PAGE);
      const hidden = page.filter((file) => athleteOfFile(file.$permissions) === athleteId && !circleCanRead(athleteId, file.$permissions));
      n += hidden.length;
      for (const file of hidden) seen(file.$updatedAt);
      if (page.length < FILE_PAGE) break;
      after = page[page.length - 1].$id;
    }
  }
  return { n, oldest };
}

export async function pruneHeldHealth(store: HealthPruneStore, athleteId: string, options: HealthPruneOptions): Promise<HealthPruneResult> {
  if (!athleteId) throw new Error("pruneHeldHealth: athleteId is required");
  const out: HealthPruneResult = {
    athleteId, refused: null, due: false, dueAt: null, kept: false, keptItems: 0, oldestKeptAt: null,
    holds: 0, bodyweight: 0, comments: 0, files: 0, failures: 0, complete: false, filesLimited: false, fileCursor: null,
  };
  const state = await store.consentState(athleteId);
  if (healthAllowed(state)) return { ...out, refused: "consent-held", complete: true };

  const withdrawn = state.health && !state.health.granted ? Date.parse(state.health.acceptedAt) : null;
  const cutoff = options.now.getTime() - HOLD_DAYS * DAY_MS;
  out.dueAt = withdrawn === null ? null : new Date(withdrawn + HOLD_DAYS * DAY_MS).toISOString();
  const force = Boolean(options.force);
  // The withdrawal is 90 days old: everything health-gated is due, held yet or
  // not, because the policy says 90 days from the withdrawal.
  const withdrawalDue = withdrawn !== null && withdrawn <= cutoff;
  out.due = withdrawalDue || force;

  // No withdrawal row (never agreed, or outdated) and the athlete did not ask:
  // nothing is deleted. Their held data stays hidden and is counted.
  if (withdrawn === null && !force) {
    out.kept = true;
    if (options.countKept) {
      const kept = await countKept(store, athleteId);
      out.keptItems = kept.n;
      out.oldestKeptAt = kept.oldest === null ? null : new Date(kept.oldest).toISOString();
    }
    return { ...out, complete: true };
  }
  // Withdrew, but not 90 days ago, and did not ask: not yet.
  if (!out.due) return { ...out, complete: true };

  /** Everything health-gated is due, or only what is withheld (the athlete's own request). */
  const eligible = (withheld: boolean): boolean => withdrawalDue || (force && withheld);

  let left = options.budget ?? 200;
  const spend = (): boolean => {
    if (left <= 0) return false;
    left -= 1;
    return true;
  };
  const dry = Boolean(options.dryRun);
  const stillWithdrawn = async () => !healthAllowed(await store.consentState(athleteId));
  const scan = new FileScan(options.maxFilePages, "prune", options.fileCursor);
  // A walk the ceiling stopped is not complete: a withheld file may still be
  // there, so nothing may say "deleted" (round-4 N1).
  const finish = (complete: boolean): HealthPruneResult => ({
    ...out,
    filesLimited: scan.limited,
    fileCursor: scan.cursor(),
    complete: complete && out.failures === 0 && scan.finished,
  });

  // A dry run deletes nothing, so what a hold's files would take is remembered
  // here and not counted again by the files pass: the plan agrees with the run.
  const planned = new Set<string>();
  /**
   * Deletes one file if it is the athlete's. A file that is not theirs, or not
   * there, is left, costs nothing and is not a failure. `stop`: the budget ran
   * out before this deletion, and nothing was done.
   */
  const removeFile = async (bucketId: string, fileId: string): Promise<{ ok: boolean; counted: boolean; stop?: boolean }> => {
    try {
      if ((await ownedFile(store, athleteId, bucketId, fileId)) !== "mine") return { ok: true, counted: false };
      if (!spend()) return { ok: false, counted: false, stop: true };
      if (dry) {
        planned.add(`${bucketId}/${fileId}`);
        return { ok: true, counted: true };
      }
      await store.deleteFile(bucketId, fileId);
      return { ok: true, counted: true };
    } catch {
      out.failures += 1;
      return { ok: false, counted: false };
    }
  };

  // 1. Holds. A hold that goes leaves the query, so the cursor is the last one
  // that is still there: a page of holds that could not be deleted does not
  // stop the pass, and a cursor is never a row that was deleted.
  for (let cursor: string | null = null; ; ) {
    const page: Row[] = await store.holdsPage(athleteId, cursor, PAGE);
    for (const hold of page) {
      const holdId = str(hold, "$id");
      if (!eligible(true)) {
        cursor = holdId;
        continue;
      }
      let gone = true;
      for (const file of heldFileRefs(hold)) {
        const result = await removeFile(file.bucketId, file.fileId);
        if (result.stop) return finish(false);
        gone = result.ok && gone;
        if (result.counted) out.files += 1;
      }
      // The hold is a deletion of its own (the files above were each one).
      if (gone && !spend()) return finish(false);
      if (gone && !dry) {
        try {
          await deleteHealthHold(store.deps, holdId);
        } catch {
          out.failures += 1;
          gone = false;
        }
      }
      if (gone) out.holds += 1;
      if (!gone || dry) cursor = holdId;
    }
    if (page.length < PAGE) break;
  }
  if (!dry && !(await stillWithdrawn())) return { ...out, refused: "consent-returned", complete: false };

  // 2. Weigh-ins, then the athlete's own replies: rows that are health data in
  // full. Before the 90 days, only one that was withheld is held: one still
  // shared with the coach is not the athlete's own request to delete.
  const rowPasses = [
    { tableId: "bodyweight_entries" as const, page: store.bodyweightPage.bind(store), isHealth: () => true, count: () => (out.bodyweight += 1) },
    { tableId: "set_comments" as const, page: store.commentsPage.bind(store), isHealth: (row: Row) => isHealthRow("set_comments", row), count: () => (out.comments += 1) },
  ];
  for (const pass of rowPasses) {
    for (let cursor: string | null = null; ; ) {
      const page: Row[] = await pass.page(athleteId, cursor, PAGE);
      for (const row of page) {
        const rowId = str(row, "$id");
        if (!pass.isHealth(row) || !eligible(!circleCanRead(athleteId, perms(row)))) {
          cursor = rowId;
          continue;
        }
        if (!spend()) return finish(false);
        let gone = true;
        if (!dry) {
          try {
            await store.deps.writer.deleteRow({ databaseId: store.deps.databaseId, tableId: pass.tableId, rowId });
          } catch {
            out.failures += 1;
            gone = false;
          }
        }
        if (gone) pass.count();
        if (!gone || dry) cursor = rowId;
      }
      if (page.length < PAGE) break;
    }
    if (!dry && !(await stillWithdrawn())) return { ...out, refused: "consent-returned", complete: false };
  }

  // 3. Every file the athlete owns in a health bucket that is withheld (or any,
  // when due by the withdrawal): a clip and a poster that a hold named were
  // removed with it; this is what nothing named. The cursor is the last file
  // that is still there, owned or not.
  const walked = await walkFiles(store, scan, async (bucketId, page, after) => {
    let cursor = after;
    for (const file of page) {
      const mine = athleteOfFile(file.$permissions) === athleteId && !planned.has(`${bucketId}/${file.$id}`);
      if (!mine || !eligible(!circleCanRead(athleteId, file.$permissions))) {
        cursor = file.$id;
        continue;
      }
      const result = await removeFile(bucketId, file.$id);
      if (result.stop) return "stop";
      if (result.counted) out.files += 1;
      if (!result.ok || dry) cursor = file.$id;
    }
    return cursor;
  });
  if (!walked) return finish(false);
  return finish(true);
}
