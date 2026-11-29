import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileKey } from "./bucket";
import { FILE_STORE, MANIFEST, blobPath, listBackups, readFileList } from "./files";

/**
 * Pruning the offsite copy to its retention window.
 *
 * `appwrite:backup` never deletes anything at the offsite destination, on
 * purpose: a bad local prune must not be able to reach the far copy. So the
 * far copy is pruned by this, separately, run where that copy lives (or
 * against a mount of it). Joey set the window on 29 Nov 2026: 30 days. It is
 * also what bounds how long erased data survives offsite (docs/dsar-runbook.md).
 *
 * Three rules, each because this deletes backups:
 *
 *   1. The newest dump is never pruned, however old. A stalled backup job must
 *      not end with no offsite copy at all.
 *   2. Only directories with a readable manifest count (`listBackups`), and age
 *      comes from the manifest's own `takenAt`. A directory still being copied
 *      (the manifest goes over last) or one with an unreadable date is left
 *      alone.
 *   3. A clip in `files/` is deleted only if a pruned dump named it and no
 *      kept dump does. Never "everything no kept dump names": a clip copied
 *      for a dump whose manifest has not arrived yet is named by nothing, and
 *      is exactly the one a sweep like that would wrongly take. If any kept
 *      dump's file list cannot be read, no clip is deleted at all.
 */

export const OFFSITE_KEEP_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface OffsitePlan {
  /** Dump directories to remove, oldest first. */
  prune: Array<{ name: string; takenAt: string }>;
  keep: string[];
  /** Clips to remove from `files/`, by bucket and id. */
  blobs: Array<{ bucketId: string; fileId: string }>;
  /** Why no clip will be removed this run, when that is the case. */
  blobsRefused: string | null;
}

async function takenAtOf(root: string, name: string): Promise<number | null> {
  try {
    const manifest = JSON.parse(await readFile(join(root, name, MANIFEST), "utf8"));
    const at = Date.parse(String(manifest.takenAt));
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

export async function planOffsitePrune(
  root: string,
  options: { now?: Date; days?: number } = {},
): Promise<OffsitePlan> {
  const days = options.days ?? OFFSITE_KEEP_DAYS;
  if (!Number.isInteger(days) || days < 1) throw new Error("days must be a whole number, at least 1.");
  const cutoff = (options.now ?? new Date()).getTime() - days * DAY_MS;

  const dumps = await listBackups(root); // newest last
  const newest = dumps[dumps.length - 1];
  const prune: OffsitePlan["prune"] = [];
  const keep: string[] = [];
  for (const name of dumps) {
    const at = await takenAtOf(root, name);
    if (name !== newest && at !== null && at < cutoff) prune.push({ name, takenAt: new Date(at).toISOString() });
    else keep.push(name);
  }

  const covered = new Set<string>();
  for (const name of keep) {
    try {
      for (const file of await readFileList(join(root, name))) covered.add(fileKey(file.bucketId, file.$id));
    } catch (error) {
      return { prune, keep, blobs: [], blobsRefused: `cannot read the file list of kept dump ${name} (${String(error)})` };
    }
  }

  const blobs = new Map<string, { bucketId: string; fileId: string }>();
  for (const { name } of prune) {
    let files;
    try {
      files = await readFileList(join(root, name));
    } catch {
      continue; // its clips are unknown, so none of them is ours to delete
    }
    for (const file of files) {
      const key = fileKey(file.bucketId, file.$id);
      if (!covered.has(key)) blobs.set(key, { bucketId: file.bucketId, fileId: file.$id });
    }
  }
  return { prune, keep, blobs: [...blobs.values()], blobsRefused: null };
}

/** Dumps first, then clips: a clip never goes while a dump that names it is still on disk. */
export async function applyOffsitePrune(root: string, plan: OffsitePlan): Promise<{ dumps: number; blobs: number }> {
  for (const { name } of plan.prune) await rm(join(root, name), { recursive: true, force: true });
  let removed = 0;
  for (const { bucketId, fileId } of plan.blobs) {
    await rm(blobPath(join(root, FILE_STORE), bucketId, fileId), { force: true });
    removed += 1;
  }
  return { dumps: plan.prune.length, blobs: removed };
}
