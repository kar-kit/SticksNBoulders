"use client";

import type { PendingUpload, SetLabel } from "./pending-store";

/**
 * A record that the app deleted a clip from the phone, so it is never silent.
 *
 * Written BEFORE the clip is deleted. A card can then say which clip went, for
 * which set, and offer to add a clip to that set again. This module is the
 * data only: no UI, no wording.
 *
 * Why its own database (`snb-video-notices`) and not a key prefix in
 * `snb-video/pending`: notice rows would appear in the `getAll` that every
 * reader of the pending store uses, including the resume loop, which would hand
 * a row with no blob to the uploader, and an older build in another tab has no
 * filter for them. A second object store in `snb-video` needs a version bump,
 * which runs `onupgradeneeded` against the database holding the blobs and is
 * blocked while another tab keeps the old version open. A separate database
 * needs neither. The cost is no single transaction across the two; the order
 * (notice first, then delete, notice keyed by the clip's file id and written
 * only if absent) makes a crash between them harmless: the clip is still there,
 * and the next pass finishes the delete without a second notice. Like the
 * pending store, it can be evicted under storage pressure, and it is empty in a
 * browser that refuses storage; `writeDeletionNotice` then says `false` and the
 * caller must not delete.
 *
 * What a notice holds: ids, a set label the caller gave, times, a reason and an
 * acknowledged flag. Never the video, the file name, the type, the size or a
 * token. A notice that has never been shown never expires, so a set id stays on
 * the phone after its video is gone until the athlete has seen the notice. Once
 * it has been shown, an unacknowledged notice is removed 90 days after that first
 * showing (`firstShownAt`), so a notice does not sit on the phone for ever. The
 * count starts at the first showing, not at the deletion, because pruning runs
 * on app open before anything is displayed: counting from the deletion would
 * erase a notice that was never seen after a long absence.
 */

export const NOTICES_DB = "snb-video-notices";
const NOTICES_STORE = "notices";
const NOTICES_VERSION = 1;

/** Days an acknowledged notice is kept before `pruneDeletionNotices` removes it. */
export const NOTICE_PRUNE_AFTER_DAYS = 7;

/** Days an unacknowledged notice is kept after it was first shown, then `pruneDeletionNotices` removes it. */
export const NOTICE_EXPIRE_AFTER_SHOWN_DAYS = 90;

/** Why the app deleted the clip. Only the cap deletes today; new reasons extend this union. */
export type DeletionReason = "max-attempts";

export interface DeletionNotice {
  /** The deleted clip's file id. The key, so a second write for it is a no-op. */
  id: string;
  athleteId: string;
  /** What the attach flow needs to add a clip to this set again (with `athleteId`). */
  setId: string;
  /** Present when the caller knew the set's exercise and number at attach time. */
  setLabel?: SetLabel;
  /** When the upload first started, or null for an entry from an older build. */
  clipStartedAt: number | null;
  deletedAt: number;
  reason: DeletionReason;
  acknowledged: boolean;
  acknowledgedAt?: number;
  /** When a notice was first on screen. Absent until then; set once, never moved. */
  firstShownAt?: number;
}

const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The notice for a clip about to be deleted. Copies only what is listed above. */
export function noticeFor(entry: PendingUpload, now: number, reason: DeletionReason): DeletionNotice {
  return {
    id: entry.fileId,
    athleteId: entry.athleteId,
    setId: entry.setId,
    ...(entry.setLabel && { setLabel: entry.setLabel }),
    clipStartedAt: isTime(entry.startedAt) ? entry.startedAt : null,
    deletedAt: now,
    reason,
    acknowledged: false,
  };
}

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NOTICES_DB, NOTICES_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(NOTICES_STORE)) db.createObjectStore(NOTICES_STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB could not be opened"));
    request.onblocked = () => reject(new Error("IndexedDB is blocked by another tab"));
  });
}

/**
 * Runs one transaction and resolves with its result only once the transaction
 * has completed, so a value is never reported for a write that did not land.
 * Any failure resolves with `fallback`, as the pending store does.
 */
async function withNotices<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<T>,
  fallback: T,
): Promise<T> {
  if (typeof indexedDB === "undefined") return fallback;
  try {
    const db = await openDatabase();
    try {
      const tx = db.transaction(NOTICES_STORE, mode);
      const done = run(tx.objectStore(NOTICES_STORE));
      // A failed request rejects this and the transaction's own error rejects
      // the result below; without this the first would be reported unhandled.
      done.catch(() => {});
      return await new Promise<T>((resolve, reject) => {
        tx.oncomplete = () => done.then(resolve, reject);
        tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
        tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      });
    } finally {
      db.close();
    }
  } catch {
    return fallback;
  }
}

/**
 * Stores a notice unless one for this clip already exists, which is what makes
 * a retry after a crash safe: the first deletion time and any acknowledgement
 * are kept. Resolves `true` only when the notice is stored (or was already);
 * `false` means it is NOT stored, and the clip must not be deleted.
 */
export async function writeDeletionNotice(notice: DeletionNotice): Promise<boolean> {
  return withNotices(
    "readwrite",
    async (store) => {
      const existing = await promisify(store.get(notice.id));
      if (!existing) await promisify(store.put(notice));
      return true;
    },
    false,
  );
}

/** This athlete's notices they have not acknowledged, oldest deletion first. */
export async function pendingDeletionNotices(athleteId: string): Promise<DeletionNotice[]> {
  const all = await withNotices(
    "readonly",
    async (store) => (await promisify(store.getAll())) as DeletionNotice[],
    [] as DeletionNotice[],
  );
  return all
    .filter((notice) => notice.athleteId === athleteId && !notice.acknowledged)
    .sort((a, b) => a.deletedAt - b.deletedAt);
}

/**
 * Marks a notice as seen. Refuses (false, nothing changed) another athlete's
 * notice or one that is not there. `now` is the clock, injectable for tests.
 */
export async function acknowledgeDeletionNotice(
  athleteId: string,
  id: string,
  now: () => number = Date.now,
): Promise<boolean> {
  return withNotices(
    "readwrite",
    async (store) => {
      const existing = (await promisify(store.get(id))) as DeletionNotice | undefined;
      if (!existing || existing.athleteId !== athleteId) return false;
      await promisify(store.put({ ...existing, acknowledged: true, acknowledgedAt: now() }));
      return true;
    },
    false,
  );
}

/**
 * Records that these notices were on screen, so their 90 days start. Sets
 * `firstShownAt` only where it is absent: a second showing never moves it.
 * Skips another athlete's notice and ids that are not there. Resolves with
 * nothing, and quietly does nothing when storage is unavailable.
 */
export async function markNoticesShown(athleteId: string, ids: readonly string[], now: number): Promise<void> {
  if (ids.length === 0) return;
  await withNotices(
    "readwrite",
    async (store) => {
      for (const id of ids) {
        const existing = (await promisify(store.get(id))) as DeletionNotice | undefined;
        if (!existing || existing.athleteId !== athleteId || isTime(existing.firstShownAt)) continue;
        await promisify(store.put({ ...existing, firstShownAt: now }));
      }
    },
    undefined,
  );
}

/**
 * Removes notices that have outlived their window: acknowledged more than
 * NOTICE_PRUNE_AFTER_DAYS ago, or unacknowledged and first shown at least
 * NOTICE_EXPIRE_AFTER_SHOWN_DAYS ago. Never one that has not been shown, however
 * old, and never an acknowledged one with no acknowledgement time.
 */
export async function pruneDeletionNotices(now: number): Promise<void> {
  const day = 24 * 60 * 60 * 1000;
  const acknowledgedCutoff = now - NOTICE_PRUNE_AFTER_DAYS * day;
  const shownCutoff = now - NOTICE_EXPIRE_AFTER_SHOWN_DAYS * day;
  await withNotices(
    "readwrite",
    async (store) => {
      const all = (await promisify(store.getAll())) as DeletionNotice[];
      for (const notice of all) {
        const acknowledgedLongAgo =
          notice.acknowledged && isTime(notice.acknowledgedAt) && notice.acknowledgedAt <= acknowledgedCutoff;
        const shownLongAgo = !notice.acknowledged && isTime(notice.firstShownAt) && notice.firstShownAt <= shownCutoff;
        if (acknowledgedLongAgo || shownLongAgo) await promisify(store.delete(notice.id));
      }
    },
    undefined,
  );
}
