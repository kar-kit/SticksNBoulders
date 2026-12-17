import type { SetLabel } from "./pending-store";

/**
 * The words the parked-clip card, the waiting popup and the removal notice
 * share (Video Upload UI Mockup 2026-12-15, frames 8, 12 and 14).
 *
 * One caption, said once: the popup and the card carry the same sentence, so
 * what the athlete is told before a removal cannot differ between screens.
 * Wording is Mr. Mackey's. "Removed from this phone" is true and scoped; it
 * does not say the clip is gone from our servers (a partial file can stay), and
 * nothing here may be reworded to say so.
 */

export const PARKED_CAPTION =
  "If a clip still won't send after many more tries, we'll remove it from this phone and tell you. Your coach won't get it.";

/** "12 Dec", in the phone's own time zone, as the Clips tab prints dates. */
export function shortDate(epochMs: number | null | undefined): string {
  if (typeof epochMs !== "number" || !Number.isFinite(epochMs)) return "";
  return new Date(epochMs).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** "This clip didn't send. Waiting since 1 Dec." Without a usable date, the second sentence goes. */
export function parkedClipText(startedAt: number | null | undefined): string {
  const since = shortDate(startedAt);
  return since ? `This clip didn't send. Waiting since ${since}.` : "This clip didn't send.";
}

/** What a row needs to name a clip. Never load, notes or a coach name (Mr. Mackey, finding 7). */
export interface ClipRowFacts extends SetLabel {
  /** Epoch ms: the set's day when known, else when the upload started. */
  at?: number | null;
}

/**
 * "Back squat, set 3, 12 Dec". Each part is left out when it is not known, so a
 * clip whose set cannot be looked up (offline, or the set is gone) still reads
 * as "A clip, 12 Dec" and never as a blank.
 */
export function clipRowText({ exerciseName, setNumber, at }: ClipRowFacts): string {
  const parts = [
    exerciseName?.trim() || "A clip",
    typeof setNumber === "number" && setNumber > 0 ? `set ${setNumber}` : "",
    shortDate(at),
  ].filter(Boolean);
  return parts.join(", ");
}

/** Four rows, then "and 2 more", so the buttons stay on the first screen. */
export const POPUP_ROWS = 4;

export function andMore(extra: number): string {
  return `and ${extra} more`;
}

/** "Back squat, set 3 (12 Dec)": the clip as the one-clip notice names it. */
export function noticeClipName({ exerciseName, setNumber, at }: ClipRowFacts): string {
  const name = exerciseName?.trim() || "a set";
  const number = typeof setNumber === "number" && setNumber > 0 ? `, set ${setNumber}` : "";
  const day = shortDate(at);
  return `${name}${number}${day ? ` (${day})` : ""}`;
}

/** The one-clip notice body. States our action, the reason and the date, then what the coach got. */
export function noticeBody(facts: ClipRowFacts, removedAt: number): string {
  return `We couldn't send your clip for ${noticeClipName(facts)} after many tries, so we removed it from your phone on ${shortDate(removedAt)}. Your coach didn't get it.`;
}
