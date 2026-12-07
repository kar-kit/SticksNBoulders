import { healthAllowed, HEALTH_BUCKETS } from "@/lib/legal/health-gate";
import { circleCanRead } from "./policy";
import { athleteOfFile } from "./health-verdict";
import { clipFilesOf, type HealthSyncStore } from "./health-sync";
import { deleteHealthHold } from "./health-write";
import type { Row } from "./provenance";

/**
 * The hold limit (docs/health-consent-gate.md): what is held after a
 * withdrawal is deleted 90 days after it, or sooner when the athlete asks.
 *
 * Held means three things: the holds (a set's or a session's note and clip
 * pointers), the weigh-ins stamped athlete-only, and the clip, poster and
 * proxy files stamped athlete-only. This deletes all three, for one athlete.
 *
 * Which clock. The 90 days run from the athlete's withdrawal (the latest
 * health consent row, when it is a withdrawal), the same date for every item
 * however late it was held, and once it has passed everything health-gated is
 * due. Before then (the athlete asked, or there is no withdrawal row) only an
 * item that is actually withheld from the coach is deleted. An athlete with no withdrawal row (an account that
 * predates the gate and never agreed, or one on older wording) has no such
 * date, so there each item is judged by its own stamp (`$updatedAt` of the
 * re-stamp that withheld it) and only if it is withheld. An item with no stamp
 * is never due: unknown age is not grounds to delete.
 *
 * Never deletes for an athlete who holds the consent, and stops if the consent
 * comes back part way (re-read before each kind of item), because the restore
 * sync would then be looking for what this had removed.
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
  /** The athlete asked: skip the age check. Still refused while the consent is held. */
  force?: boolean;
  /** Count and write nothing. */
  dryRun?: boolean;
  /** Items touched in one call. A route has a time limit; the caller asks again while `complete` is false. */
  budget?: number;
}

export interface HealthPruneResult {
  athleteId: string;
  /** "consent-held": nothing is held, nothing was touched. "consent-returned": the consent came back part way. */
  refused: "consent-held" | "consent-returned" | null;
  /** The athlete's withdrawal is 90 days old, or `force`. */
  due: boolean;
  /** When the withdrawal's 90 days end, ISO; null when there is no withdrawal row. */
  dueAt: string | null;
  holds: number;
  bodyweight: number;
  files: number;
  failures: number;
  /** Nothing left to do. False when the budget ran out, something failed, or the consent came back. */
  complete: boolean;
}

const str = (row: Row, key: string): string => (typeof row[key] === "string" ? (row[key] as string) : "");
const perms = (row: Row): string[] => (Array.isArray(row.$permissions) ? row.$permissions.filter((p): p is string => typeof p === "string") : []);

/** A hold's files: its clip's derived ones, and any poster or proxy id it names itself. */
function heldFilesOf(hold: Row): Array<{ bucketId: string; fileId: string }> {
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

export async function pruneHeldHealth(store: HealthPruneStore, athleteId: string, options: HealthPruneOptions): Promise<HealthPruneResult> {
  if (!athleteId) throw new Error("pruneHeldHealth: athleteId is required");
  const out: HealthPruneResult = { athleteId, refused: null, due: false, dueAt: null, holds: 0, bodyweight: 0, files: 0, failures: 0, complete: false };
  const state = await store.consentState(athleteId);
  if (healthAllowed(state)) return { ...out, refused: "consent-held", complete: true };

  const withdrawn = state.health && !state.health.granted ? Date.parse(state.health.acceptedAt) : null;
  const cutoff = options.now.getTime() - HOLD_DAYS * DAY_MS;
  out.dueAt = withdrawn === null ? null : new Date(withdrawn + HOLD_DAYS * DAY_MS).toISOString();
  // The withdrawal is 90 days old: everything health-gated is due, held yet or
  // not, because the policy says 90 days from the withdrawal.
  const withdrawalDue = withdrawn !== null && withdrawn <= cutoff;
  const athleteDue = withdrawalDue || Boolean(options.force);
  out.due = athleteDue;
  // With a withdrawal row, only its date counts. Without one, an item is due
  // on its own stamp. An athlete's own request makes every held item due.
  const itemDue = (stamp: unknown): boolean =>
    athleteDue || (withdrawn === null && typeof stamp === "string" && !Number.isNaN(Date.parse(stamp)) && Date.parse(stamp) <= cutoff);
  if (!athleteDue && withdrawn !== null) return { ...out, complete: true };

  let left = options.budget ?? 200;
  const spend = (): boolean => {
    if (left <= 0) return false;
    left -= 1;
    return true;
  };
  const dry = Boolean(options.dryRun);
  const stillWithdrawn = async () => !healthAllowed(await store.consentState(athleteId));
  const finish = (complete: boolean): HealthPruneResult => ({ ...out, complete: complete && out.failures === 0 });

  // A dry run deletes nothing, so what a hold's files would take is remembered
  // here and not counted again by the files pass: the plan agrees with the run.
  const planned = new Set<string>();
  const removeFile = async (bucketId: string, fileId: string): Promise<boolean> => {
    if (dry) {
      planned.add(`${bucketId}/${fileId}`);
      return true;
    }
    try {
      await store.deleteFile(bucketId, fileId);
      return true;
    } catch {
      out.failures += 1;
      return false;
    }
  };

  // 1. Holds. A hold that goes leaves the query, so the cursor is the last one
  // that is still there: a page of holds that could not be deleted does not
  // stop the pass, and a cursor is never a row that was deleted.
  for (let cursor: string | null = null; ; ) {
    const page: Row[] = await store.holdsPage(athleteId, cursor, PAGE);
    for (const hold of page) {
      const holdId = str(hold, "$id");
      if (!itemDue(hold.held_at ?? hold.$updatedAt)) {
        cursor = holdId;
        continue;
      }
      if (!spend()) return finish(false);
      let gone = true;
      for (const file of heldFilesOf(hold)) gone = (await removeFile(file.bucketId, file.fileId)) && gone;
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

  // 2. Weigh-ins.
  for (let cursor: string | null = null; ; ) {
    const page: Row[] = await store.bodyweightPage(athleteId, cursor, PAGE);
    for (const row of page) {
      const rowId = str(row, "$id");
      // Before the 90 days, only a weigh-in that was withheld is held: one
      // still shared with the coach is not this run's to delete.
      const eligible = withdrawalDue || (itemDue(row.$updatedAt) && !circleCanRead(athleteId, perms(row)));
      if (!eligible) {
        cursor = rowId;
        continue;
      }
      if (!spend()) return finish(false);
      let gone = true;
      if (!dry) {
        try {
          await store.deps.writer.deleteRow({ databaseId: store.deps.databaseId, tableId: "bodyweight_entries", rowId });
        } catch {
          out.failures += 1;
          gone = false;
        }
      }
      if (gone) out.bodyweight += 1;
      if (!gone || dry) cursor = rowId;
    }
    if (page.length < PAGE) break;
  }
  if (!dry && !(await stillWithdrawn())) return { ...out, refused: "consent-returned", complete: false };

  // 3. Every file the athlete owns in a health bucket that is withheld (or any,
  // when due by the withdrawal): a clip and a poster that a hold named were
  // removed with it; this is what nothing named. The cursor is the last file
  // that is still there, owned or not.
  for (const bucketId of HEALTH_BUCKETS) {
    for (let cursor: string | null = null; ; ) {
      const page = await store.filesPage(bucketId, cursor, PAGE);
      for (const file of page) {
        const mine = athleteOfFile(file.$permissions) === athleteId && !planned.has(`${bucketId}/${file.$id}`);
        const eligible = mine && (withdrawalDue || (itemDue(file.$updatedAt) && !circleCanRead(athleteId, file.$permissions)));
        if (!eligible) {
          cursor = file.$id;
          continue;
        }
        if (!spend()) return finish(false);
        const gone = await removeFile(bucketId, file.$id);
        if (gone) out.files += 1;
        if (!gone || dry) cursor = file.$id;
      }
      if (page.length < PAGE) break;
    }
  }
  return finish(true);
}
