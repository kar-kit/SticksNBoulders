"use client";

/**
 * Clips that started uploading and have not finished.
 *
 * The blob itself is kept, not just a reference: a `File` from an `<input>` is
 * gone the moment the page reloads, and an upload you cannot resume after a
 * reload only survives the failures that were never going to lose it anyway.
 * IndexedDB stores Blobs, which is what makes resume real.
 *
 * Separate database from the offline write queue on purpose. That one holds
 * small rows and must stay fast and evictable-last; this one holds tens of
 * megabytes per entry, and mixing a 40MB blob into the store the logger reads
 * on every render is how the log screen gets slow on a phone.
 *
 * Hand-rolled against raw IndexedDB to match lib/offline/idb-store.ts -- the
 * repo has six dependencies on purpose and this is four operations.
 */

import { isParked } from "./park";

const DB_NAME = "snb-video";
const DB_VERSION = 1;
const STORE = "pending";

export interface SetLabel {
  exerciseName?: string;
  setNumber?: number;
}

export interface PendingUpload {
  /** The storage file id, which is also Appwrite's upload id. The key. */
  fileId: string;
  setId: string;
  athleteId: string;
  name: string;
  type: string;
  size: number;
  blob: Blob;
  /**
   * Epoch ms, so a stale entry can be aged out rather than retried forever.
   * Entries written by older builds may lack it; see `ageAnchor` in park.ts.
   */
  startedAt: number;
  /**
   * Counted failed passes (park.ts, MAX_ATTEMPTS says what counts). At the cap
   * the clip is deleted with a notice; below it the count decides nothing.
   */
  attempts: number;
  /**
   * The most chunks the server has confirmed for this clip across passes. A pass
   * that confirms more than this made progress and is not counted.
   */
  chunksConfirmed?: number;
  /**
   * What the athlete would call this set, if the caller knew it when the clip
   * was attached. Copied into a deletion notice so a card can name the clip
   * without looking the set up. Optional: the UI can resolve it from `setId`.
   */
  setLabel?: SetLabel;
  /**
   * Epoch ms the app stopped retrying this clip by itself (park.ts). Absent
   * while it is still retrying. A parked clip is kept on the phone, blob and
   * all, until the athlete retries or removes it. Read it with `isParked`.
   */
  parkedAt?: number;
  /**
   * Epoch ms of the last retry-now on a parked clip. Restarts the age clock so
   * the clip is not parked again at once; `startedAt` stays the recording time.
   */
  unparkedAt?: number;
  /**
   * Epoch ms the athlete was last shown the waiting popup for this clip
   * (`markPrompted`, called through `markParkedPrompted`). The attempt cap
   * deletes only a clip with this set; until then it only keeps it parked. It
   * survives retry-now: the athlete has seen the clip.
   */
  promptedAt?: number;
  /**
   * Epoch ms of the last app start where the clip was waiting on health
   * consent (`markHeld`). Folded into the age clock by park.ts, so time spent
   * unable to upload does not count towards parking.
   */
  heldAt?: number;
}

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "fileId" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB could not be opened"));
    request.onblocked = () => reject(new Error("IndexedDB is blocked by another tab"));
  });
}

function transact<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const tx = db.transaction(STORE, mode);
  const done = run(tx.objectStore(STORE));
  // A failed request rejects this while the transaction's own error rejects the
  // result below; without this the first is reported as unhandled.
  done.catch(() => {});
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => done.then(resolve, reject);
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

const listeners = new Set<() => void>();

/**
 * Calls `listener` after every write to the store, from any function below.
 * IndexedDB raises no change events of its own, so a screen that shows the
 * count of waiting clips has no other way to stay current. Same tab only.
 */
export function subscribePendingUploads(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function notifyPendingChanged(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // One bad listener must not cost the others, or the write that fired it.
    }
  }
}

/**
 * Every operation swallows its own failure.
 *
 * A browser that refuses storage -- private mode, a full quota, a locked-down
 * device -- must cost the athlete resume, not the ability to attach a video at
 * all. The upload still runs; it just cannot be picked up again.
 */
async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<T>,
  fallback: T,
): Promise<T> {
  if (typeof indexedDB === "undefined") return fallback;
  try {
    const db = await openDatabase();
    try {
      const result = await transact(db, mode, run);
      if (mode === "readwrite") notifyPendingChanged();
      return result;
    } finally {
      db.close();
    }
  } catch {
    return fallback;
  }
}

export async function rememberUpload(entry: PendingUpload): Promise<void> {
  await withStore("readwrite", async (store) => void (await promisify(store.put(entry))), undefined);
}

export async function forgetUpload(fileId: string): Promise<void> {
  await withStore("readwrite", async (store) => void (await promisify(store.delete(fileId))), undefined);
}

export async function pendingUploads(): Promise<PendingUpload[]> {
  return withStore(
    "readonly",
    async (store) => (await promisify(store.getAll())) as PendingUpload[],
    [],
  );
}

/**
 * Writes what a failed pass learned, in one write: the count goes up by one only
 * if the pass `counted` (park.ts decides), and the confirmed-chunk mark only
 * ever rises, because a failed lookup reads as zero.
 */
export async function recordPassEnd(
  fileId: string,
  { counted, uploadedCount }: { counted: boolean; uploadedCount: number },
): Promise<void> {
  await withStore(
    "readwrite",
    async (store) => {
      const existing = (await promisify(store.get(fileId))) as PendingUpload | undefined;
      if (!existing) return;
      const attempts = Number.isFinite(existing.attempts) ? existing.attempts : 0;
      const before = Number.isFinite(existing.chunksConfirmed) ? (existing.chunksConfirmed as number) : 0;
      await promisify(
        store.put({
          ...existing,
          attempts: counted ? attempts + 1 : attempts,
          chunksConfirmed: Number.isFinite(uploadedCount) ? Math.max(before, uploadedCount) : before,
        }),
      );
    },
    undefined,
  );
}

/**
 * The clips the app has stopped retrying by itself (park.ts), for a card to
 * list. Not scoped to an athlete: filter on `athleteId`, as the other readers do.
 */
export async function parkedUploads(): Promise<PendingUpload[]> {
  return (await pendingUploads()).filter(isParked);
}

/**
 * Marks a clip parked: no more automatic retries, the blob stays.
 * No-op when it is gone or already parked, so a second pass keeps the first time.
 */
export async function parkUpload(fileId: string, now: number): Promise<void> {
  await withStore(
    "readwrite",
    async (store) => {
      const existing = (await promisify(store.get(fileId))) as PendingUpload | undefined;
      if (existing && !isParked(existing)) await promisify(store.put({ ...existing, parkedAt: now }));
    },
    undefined,
  );
}

/**
 * Takes a clip out of the parked state so the next resume pass retries it.
 *
 * Records `unparkedAt` rather than rewriting `startedAt`: the age clock restarts
 * (park.ts counts from the later of the two), and the recording time is kept.
 * Also restarts the attempt count, and `unparkedAt` is what marks the clip as
 * having been parked once, which is what lets the cap delete it later.
 * No-op for a clip that is not parked, so a stray call cannot reset the clock.
 */
export async function unparkUpload(fileId: string, now: number): Promise<void> {
  await withStore(
    "readwrite",
    async (store) => {
      const existing = (await promisify(store.get(fileId))) as PendingUpload | undefined;
      if (!existing || !isParked(existing)) return;
      // The count restarts: a retried clip gets a fresh run at the cap, so that
      // retry-now always ends (park.ts, MAX_ATTEMPTS). `chunksConfirmed` stays.
      const unparked: PendingUpload = { ...existing, unparkedAt: now, attempts: 0 };
      delete unparked.parkedAt;
      await promisify(store.put(unparked));
    },
    undefined,
  );
}

/**
 * Gives an entry with no usable `startedAt` one, so it can age normally.
 * Only fills a missing or invalid value; a real start time is never overwritten.
 */
export async function stampStartedAt(fileId: string, now: number): Promise<void> {
  await withStore(
    "readwrite",
    async (store) => {
      const existing = (await promisify(store.get(fileId))) as PendingUpload | undefined;
      if (existing && !(typeof existing.startedAt === "number" && Number.isFinite(existing.startedAt))) {
        await promisify(store.put({ ...existing, startedAt: now }));
      }
    },
    undefined,
  );
}

/**
 * Notes that a clip was waiting on health consent just now, so the age clock
 * does not run while it cannot go up. Touches only `heldAt`: no attempt is
 * counted, nothing is parked or deleted. No-op for a clip that is gone or parked.
 */
export async function markHeld(fileId: string, now: number): Promise<void> {
  await withStore(
    "readwrite",
    async (store) => {
      const existing = (await promisify(store.get(fileId))) as PendingUpload | undefined;
      if (existing && !isParked(existing)) await promisify(store.put({ ...existing, heldAt: now }));
    },
    undefined,
  );
}

/**
 * Notes that the athlete was shown the waiting popup for a clip, so the attempt
 * cap is allowed to delete it later (park.ts). Touches only `promptedAt`.
 */
export async function markPrompted(fileId: string, now: number): Promise<void> {
  await withStore(
    "readwrite",
    async (store) => {
      const existing = (await promisify(store.get(fileId))) as PendingUpload | undefined;
      if (existing) await promisify(store.put({ ...existing, promptedAt: now }));
    },
    undefined,
  );
}
