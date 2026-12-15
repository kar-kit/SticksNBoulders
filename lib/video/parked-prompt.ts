import { markPrompted, parkedUploads, type SetLabel } from "./pending-store";

/**
 * What the "send these clips now" prompt on app open reads. Data only: the
 * popup, its wording and the Send button are a separate slice.
 *
 * Read it AFTER `resumeInterruptedUploads(athleteId)` has settled on app open,
 * because that pass is what parks a clip that has just passed the limit.
 *
 * The snooze is module memory, keyed by athlete. "Later" hides the prompt for
 * that athlete until the app is opened afresh. It resets on a cold start, not
 * on every unlock: once foreground resume (PR D) exists, a snooze will outlast
 * a phone being locked and unlocked in the same app session.
 */

/**
 * A parked clip, as a card needs it. A projection: no blob and no file name, so
 * a component can hold it in state without holding a 40MB video.
 */
export interface ParkedClip {
  fileId: string;
  /** With `athleteId`, what the attach flow needs to open this set. */
  setId: string;
  athleteId: string;
  setLabel?: SetLabel;
  /** When the upload first started; null for an entry from an older build. */
  startedAt: number | null;
  parkedAt: number;
  size: number;
}

const snoozed = new Set<string>();

/** This athlete's parked clips, oldest parked first, or none once they chose Later. */
export async function parkedUploadsForPrompt(athleteId: string): Promise<ParkedClip[]> {
  if (snoozed.has(athleteId)) return [];
  return (await parkedUploads())
    .filter((entry) => entry.athleteId === athleteId)
    .sort((a, b) => (a.parkedAt ?? 0) - (b.parkedAt ?? 0))
    .map((entry) => ({
      fileId: entry.fileId,
      setId: entry.setId,
      athleteId: entry.athleteId,
      ...(entry.setLabel && { setLabel: entry.setLabel }),
      startedAt: Number.isFinite(entry.startedAt) ? entry.startedAt : null,
      parkedAt: entry.parkedAt as number,
      size: entry.size,
    }));
}

/**
 * Call when the waiting popup is SHOWN, with the ids it lists. Records
 * `promptedAt` on this athlete's parked clips among them. The attempt cap may
 * delete a clip only once this has been called for it (park.ts); until then it
 * only keeps the clip parked. Refuses another athlete's clip, a clip that is not
 * parked, and an id that is not there. Returns how many were marked. It does
 * not snooze the popup. `now` is the clock, injectable for tests.
 */
export async function markParkedPrompted(
  athleteId: string,
  fileIds: string[],
  now: () => number = Date.now,
): Promise<number> {
  if (fileIds.length === 0) return 0;
  const wanted = new Set(fileIds);
  const shown = (await parkedUploads()).filter((entry) => entry.athleteId === athleteId && wanted.has(entry.fileId));
  const at = now();
  for (const entry of shown) await markPrompted(entry.fileId, at);
  return shown.length;
}

/** Call when the prompt is shown or dismissed with Later: hides it for this athlete until the next app open. */
export function markParkedPromptShown(athleteId: string): void {
  snoozed.add(athleteId);
}

/** Forgets every snooze. What a cold start does; for tests. */
export function resetParkedPromptSnooze(): void {
  snoozed.clear();
}
