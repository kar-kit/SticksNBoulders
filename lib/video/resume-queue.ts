"use client";

import { liveUploadsSnapshot } from "./live-uploads";
import { resumeInterruptedUploads } from "./upload";

/**
 * One resume pass at a time.
 *
 * The app-start pass, the card's "Try again" and the popup's "Send now" all
 * end in `resumeInterruptedUploads`. Two of them at once would put two
 * uploaders on one file id (F8). A pass asked for while another runs waits for
 * it, then runs, so a clip the athlete has just let go is seen by a pass that
 * started after it was let go, not by one that already skipped it as parked.
 *
 * Idle, the pass starts at once, in the same tick, so callers behave as if they
 * had called `resumeInterruptedUploads` themselves.
 */

let running: Promise<void> | null = null;

/**
 * What the pass leaves alone: a clip the camera in this tab is uploading at
 * this moment (live-uploads.ts), read when the pass starts, not when it is asked
 * for. The athlete can leave the Log screen mid-upload and press Try again on
 * Clips; that pass must not start a second uploader on the same file id.
 */
const start = (athleteId: string) =>
  resumeInterruptedUploads(athleteId, Date.now, new Set(liveUploadsSnapshot().keys()));

export function resumeSerially(athleteId: string): ReturnType<typeof resumeInterruptedUploads> {
  const run = running ? running.then(() => start(athleteId)) : start(athleteId);
  // Never rejects, so a failed pass cannot stop the next one from starting.
  const settled: Promise<void> = run
    .then(
      () => undefined,
      () => undefined,
    )
    .then(() => {
      if (running === settled) running = null;
    });
  running = settled;
  return run;
}

/** Resolves once the pass running now, if any, has ended. For tests and for reading what a pass wrote. */
export function whenResumeIdle(): Promise<void> {
  return running ?? Promise.resolve();
}
