/**
 * When a clip that never uploaded stops being retried by itself.
 *
 * A clip is never deleted for being slow to upload. After PARK_AFTER_DAYS it is
 * parked: the app stops retrying it on its own, and the file stays in
 * IndexedDB until the athlete chooses to retry it or remove it. Nothing here
 * deletes anything.
 *
 * Pure on purpose. The IndexedDB writes live in pending-store.ts; the decision
 * lives here so it can be tested against a plain object and an injected clock.
 */

/**
 * Days a pending clip keeps retrying before it is parked. The one number to
 * change. Joey and Mr. Mackey set the final value (see the retention flag in
 * the video upload fix proposal); 14 is the proposal's suggestion.
 */
export const PARK_AFTER_DAYS = 14;

export const PARK_AFTER_MS = PARK_AFTER_DAYS * 24 * 60 * 60 * 1000;

/** The fields of a pending entry the park decision reads. */
export interface Parkable {
  /** Epoch ms the upload first started. Absent on entries from older builds. */
  startedAt?: number;
  /** Epoch ms the app stopped retrying it, or absent while it is still retrying. */
  parkedAt?: number;
  /** Epoch ms of the last retry-now. Restarts the clock; `startedAt` is left alone. */
  unparkedAt?: number;
  /**
   * Epoch ms of the last app start at which the clip was waiting on health
   * consent. Keeps the age clock from running while the clip cannot go up, so a
   * clip held for a month is retried, not parked, when consent returns.
   */
  heldAt?: number;
}

const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** True once the app has stopped retrying this clip by itself. */
export function isParked(entry: Parkable): boolean {
  return isTime(entry.parkedAt);
}

/**
 * Where the age is counted from: the latest of the first start, the last
 * retry-now and the last time it was held for consent, so a clip the athlete
 * just chose to retry, or that has only now been let go, is not parked on the
 * next app start. Null when neither is a usable time, which is how an entry
 * with no `startedAt` shows up; the caller then starts the clock (see
 * `resumeInterruptedUploads`).
 */
export function ageAnchor(entry: Parkable): number | null {
  const times = [entry.startedAt, entry.unparkedAt, entry.heldAt].filter(isTime);
  return times.length === 0 ? null : Math.max(...times);
}

/**
 * Whether a clip has been retrying for longer than the limit and should stop.
 *
 * False for a clip already parked, for one with no usable start time (it is
 * never parked on missing data), and for one whose start time is in the future
 * (a clock that moved back), because only a measured age parks a clip.
 */
export function shouldPark(entry: Parkable, now: number, limitMs: number = PARK_AFTER_MS): boolean {
  if (isParked(entry)) return false;
  const anchor = ageAnchor(entry);
  return anchor !== null && now - anchor >= limitMs;
}
