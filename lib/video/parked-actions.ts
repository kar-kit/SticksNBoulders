"use client";

import { removeParkedUpload, retryParkedUpload } from "./upload";
import { resumeSerially } from "./resume-queue";

/**
 * What the card's and the popup's buttons do. The decisions are in upload.ts
 * (`retryParkedUpload`, `removeParkedUpload`); this adds the two things a
 * button needs that a store function has no business knowing.
 */

const isOnline = (): boolean => typeof navigator === "undefined" || navigator.onLine !== false;

/**
 * "Try again" and "Send now". With no signal nothing changes, and the answer
 * is "offline": a clip let go with no signal would be retried at once, fail
 * for lack of network, and restart its age clock for nothing. With signal each
 * clip is let go, then one pass picks them all up. The pass is not awaited: it
 * can take minutes, and progress shows through the pending store.
 */
export async function retryParkedClips(athleteId: string, fileIds: readonly string[]): Promise<"started" | "offline"> {
  if (!isOnline()) return "offline";
  let released = 0;
  for (const fileId of fileIds) if (await retryParkedUpload(athleteId, fileId)) released += 1;
  if (released > 0) void resumeSerially(athleteId).catch(() => {});
  return "started";
}

/** "Remove from phone", after the athlete confirmed. True when a clip was removed. */
export function removeParkedClip(athleteId: string, fileId: string): Promise<boolean> {
  return removeParkedUpload(athleteId, fileId);
}
