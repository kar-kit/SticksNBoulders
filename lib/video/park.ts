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

/**
 * Counted failed passes at which the cap acts. The one number to change.
 *
 * What the cap does (Joey's rule: the athlete sees the "clips waiting" prompt
 * before anything is removed):
 *
 * - A clip that has NEVER been parked is PARKED at the cap, file kept. It then
 *   shows up in the prompt like any parked clip.
 * - A clip that HAS been parked (`hasBeenParked`: parked now, or parked once and
 *   retried by the athlete) AND that the athlete has been shown the waiting
 *   popup for (`isPrompted`, set by `markParkedPrompted`) is DELETED at the cap,
 *   with a notice written first. In practice that is a clip the athlete chose Try
 *   again on, which then reached the cap again.
 * - Until `promptedAt` is set the cap NEVER deletes: it only keeps the clip
 *   parked, however many times it is reached (Mr. Mackey's gate).
 * - Retry-now restarts the count at 0, so every cycle ends: the cap bites again
 *   after the next MAX_ATTEMPTS counted failures, and a retried clip cannot be
 *   looped forever.
 * - Park by age (PARK_AFTER_DAYS) is checked before the cap. A clip held for
 *   health consent is never parked or deleted by the cap.
 *
 * What counts as an attempt, exactly: ONE FULL PASS through the upload that
 * ended in a failure which points at the file or the server, counted when the
 * pass ends. A pass does not count, and so can never burn the cap, when it:
 *
 * - was killed before it ended (a locked phone, iOS suspending the PWA, a closed
 *   tab): nothing ended, so nothing is counted;
 * - ended for lack of a session (`authExpired`);
 * - ended while the phone was offline (`navigator.onLine === false`, or the
 *   transport's own "Offline" result);
 * - confirmed new chunks with the server (`uploadedCount` above what an earlier
 *   pass confirmed): a clip that is moving is not broken;
 * - was held for health consent (those passes never start).
 *
 * Counted at the END of a pass, never the start, so the rate of passes does not
 * matter. The chunk retries inside a pass (PR C) are part of that one pass, and
 * the foreground and `online` resumes PR D adds start more passes but cannot
 * make a moving clip count. Parked clips are not retried, so their count stops.
 */
export const MAX_ATTEMPTS = 100;

/**
 * What the transport (resumable-upload.ts) says when the phone stayed offline
 * for a chunk's whole budget. TEMPORARY: matched by message until the transport
 * returns a typed marker. Change both together.
 */
export const OFFLINE_MESSAGE = "Offline";

/** The fields of a pending entry the park decision reads. */
export interface Parkable {
  /** Epoch ms the upload first started. Absent on entries from older builds. */
  startedAt?: number;
  /** Epoch ms the app stopped retrying it, or absent while it is still retrying. */
  parkedAt?: number;
  /** Epoch ms of the last retry-now. Restarts the clock; `startedAt` is left alone. */
  unparkedAt?: number;
  /**
   * Epoch ms the athlete was last shown the waiting popup for this clip
   * (`markParkedPrompted`). The cap deletes only a clip with this set.
   */
  promptedAt?: number;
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

/**
 * True for a clip that is parked now or was parked once and retried (`unparkedAt`
 * is only ever set by retry-now). The cap deletes only such a clip.
 */
export function hasBeenParked(entry: Parkable): boolean {
  return isParked(entry) || isTime(entry.unparkedAt);
}

/** True once the athlete has been shown the waiting popup for this clip. */
export function isPrompted(entry: Parkable): boolean {
  return isTime(entry.promptedAt);
}

/** True once a clip has had MAX_ATTEMPTS counted failures. False on missing data. */
export function capReached(attempts: number): boolean {
  return isTime(attempts) && attempts >= MAX_ATTEMPTS;
}

/** The parts of a failed pass the counting rule reads (see MAX_ATTEMPTS). */
export interface FailedPass {
  authExpired?: true;
  message?: string;
  /** Chunks the server has confirmed, as the transport saw them. */
  uploadedCount?: number;
}

/**
 * Whether a failed pass counts as an attempt against the file. `confirmedBefore`
 * is the most chunks any earlier pass confirmed (`chunksConfirmed`).
 */
export function failureCounts(
  failure: FailedPass,
  { confirmedBefore, online }: { confirmedBefore: number | undefined; online: boolean },
): boolean {
  if (failure.authExpired) return false;
  if (!online || failure.message === OFFLINE_MESSAGE) return false;
  const confirmed = isTime(failure.uploadedCount) ? failure.uploadedCount : 0;
  return !(confirmed > (isTime(confirmedBefore) ? confirmedBefore : 0));
}
