import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { MANIFEST, listBackups } from "./files";

/**
 * The two guards on the unattended health prune (round-2 L4, docs/health-consent-gate.md,
 * "Scheduling the prune").
 *
 * The prune runs from a timer at 05:00 and deletes health data for good. It
 * relies on the 03:15 backup having run, so that what it removes is covered for
 * the retention window and a bad run can be undone from a dump. Nothing checked
 * that, nor limited how much one run may remove if its premise is wrong (a bad
 * consent read, a bug). Both are here, pure of the SDK, and both only ever make
 * the prune delete less.
 */

/** A nightly dump plus two hours of slack: the same figure the orphan sweep uses (`FRESH_BACKUP_HOURS`). */
export const PRUNE_BACKUP_MAX_HOURS = 26;

/** Deletions one run may make unless `SNB_HEALTH_PRUNE_MAX_DELETIONS` says otherwise. */
export const DEFAULT_MAX_DELETIONS = 200;

export interface BackupFreshness {
  ok: boolean;
  /** Age of the newest finished dump in hours, or null when there is none. */
  ageHours: number | null;
  message: string;
}

/**
 * Whether the newest finished dump under `root` (`SNB_BACKUP_DIR`) is no older
 * than `maxHours`. "Finished" is `listBackups`' own rule: a manifest is
 * present, and it is written last. A directory with no dump, an unreadable
 * manifest or an undatable one is not fresh: an unknown age is never grounds
 * to delete.
 */
export async function backupFreshness(root: string, now: Date, maxHours = PRUNE_BACKUP_MAX_HOURS): Promise<BackupFreshness> {
  const names = await listBackups(root);
  const newest = names.at(-1);
  if (!newest) {
    return { ok: false, ageHours: null, message: `no finished backup under ${root} (set SNB_BACKUP_DIR to where appwrite:backup writes)` };
  }
  let takenAt = Number.NaN;
  try {
    takenAt = Date.parse(String(JSON.parse(await readFile(join(root, newest, MANIFEST), "utf8"))?.takenAt));
  } catch {
    // fall through: undatable
  }
  if (Number.isNaN(takenAt)) return { ok: false, ageHours: null, message: `the newest backup, ${newest}, has no readable date` };
  const ageHours = (now.getTime() - takenAt) / 3_600_000;
  if (ageHours < -1) return { ok: false, ageHours, message: `the newest backup, ${newest}, is dated in the future` };
  if (ageHours > maxHours) {
    return { ok: false, ageHours, message: `the newest backup, ${newest}, is ${Math.floor(ageHours)} hours old; the prune needs one from the last ${maxHours}` };
  }
  return { ok: true, ageHours, message: `the newest backup, ${newest}, is ${Math.floor(Math.max(0, ageHours))} hours old` };
}

/** `SNB_HEALTH_PRUNE_MAX_DELETIONS`: a positive whole number, else the default. Never zero: zero would be a prune that cannot prune. */
export function maxDeletionsFrom(env: Record<string, string | undefined>): number {
  const raw = env.SNB_HEALTH_PRUNE_MAX_DELETIONS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_MAX_DELETIONS;
  const n = Number(raw);
  return n > 0 ? n : DEFAULT_MAX_DELETIONS;
}
