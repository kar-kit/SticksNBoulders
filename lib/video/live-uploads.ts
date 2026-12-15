/**
 * Uploads running in this tab, by set, with when their percent last moved.
 *
 * The pending store says a clip is unfinished; it cannot say one is moving
 * right now, and the Clips tab and the Feedback row want to tell the two
 * apart ("Sending 37%" against "Not sent yet"). The camera that owns the
 * upload reports here as it goes. A resumed upload reports nothing (it is
 * deliberately quiet, lib/video/upload.ts), so it reads as not sent yet.
 *
 * In memory only: a reload ends the transfer, and with it this.
 */

export interface LiveUpload {
  percent: number;
  /** Epoch ms the percent last changed. A repeat of the same number does not count. */
  movedAt: number;
}

type Snapshot = ReadonlyMap<string, LiveUpload>;

let snapshot: Snapshot = new Map();
const listeners = new Set<() => void>();

function publish(next: Snapshot): void {
  snapshot = next;
  for (const listener of [...listeners]) listener();
}

export function reportLiveUpload(setId: string, percent: number, now: number): void {
  const before = snapshot.get(setId);
  if (before && before.percent === percent) return;
  publish(new Map(snapshot).set(setId, { percent, movedAt: now }));
}

export function clearLiveUpload(setId: string): void {
  if (!snapshot.has(setId)) return;
  const next = new Map(snapshot);
  next.delete(setId);
  publish(next);
}

export function subscribeLiveUploads(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The same object until something changes, as `useSyncExternalStore` needs. */
export function liveUploadsSnapshot(): Snapshot {
  return snapshot;
}

const EMPTY: Snapshot = new Map();
export const serverLiveUploads = (): Snapshot => EMPTY;

/** For tests. */
export function resetLiveUploads(): void {
  snapshot = new Map();
  listeners.clear();
}
