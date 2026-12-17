"use client";

import { ID } from "appwrite";
import { enqueue } from "@/lib/offline/client";
import {
  forgetUpload,
  markHeld,
  parkUpload,
  pendingUploads,
  recordPassEnd,
  rememberUpload,
  stampStartedAt,
  unparkUpload,
  type PendingUpload,
  type SetLabel,
} from "./pending-store";
import { ageAnchor, capReached, failureCounts, hasBeenParked, isParked, isPrompted, shouldPark } from "./park";
import { noticeFor, pruneDeletionNotices, writeDeletionNotice } from "./deletion-notices";
import { uploadResumable } from "./resumable-upload";
import { startPoster } from "./poster-upload";
import { checkClip, type ClipRejection } from "./clip";
import { discardClipFile, healthHeldFor, watchHealthClosed } from "@/lib/legal/health-gate-client";

/**
 * Getting a clip off a phone and onto a set.
 *
 * The order matters and it is the Set Row spec's: the set is already logged
 * before any of this runs, and the upload is incidental -- "a thin progress
 * line under the row", never a spinner that blocks the athlete from starting
 * the next set.
 *
 * So this is not an offline-queue operation. The queue is a write-ahead log
 * for row mutations, and replaying a 30MB binary through it would mean holding
 * the video in IndexedDB and re-sending it on every retry. The upload either
 * finishes or it does not; what goes through the queue is the small durable
 * fact that follows -- which set now has which file -- so a clip that landed on
 * gym wifi is never lost to a dropped response on the row write.
 *
 * Resume after a dropped connection is Order 31. The groundwork is real: the
 * upload id IS the file id we choose, so a half-finished upload can be found
 * again from state we already hold. See docs/video.md.
 */

export { VIDEO_BUCKET } from "./bucket";

// A clip is never deleted for being slow. After PARK_AFTER_DAYS it is parked
// (stops retrying by itself, stays on the phone); at MAX_ATTEMPTS counted failed
// passes it is parked too, and deleted WITH a notice only if it was already
// parked once and the athlete has been shown the waiting popup for it. Both
// rules are in ./park.ts.

/** Whether the browser thinks the phone has a network. True where it cannot say. */
const isOnline = (): boolean => typeof navigator === "undefined" || navigator.onLine !== false;

export type UploadResult =
  | { ok: true; fileId: string }
  | ClipRejection
  /**
   * Did not finish, but the clip is kept on the phone and goes by itself --
   * on the next app start or the next sign-in, until it has been waiting for
   * PARK_AFTER_DAYS (./park.ts), when it is parked, and deleted only at the attempt
   * cap, and only once it has been parked, shown to the athlete in the waiting
   * popup and retried, with a notice (./park.ts, MAX_ATTEMPTS). Never deleted
   * silently for this.
   */
  | { ok: false; reason: "pending"; message: string }
  /**
   * B1: the athlete does not hold the health consent, so the clip is not
   * uploaded (or, if it was mid-flight, is stopped and removed from the
   * server). It stays on the phone and goes by itself if consent is given
   * again.
   */
  | { ok: false; reason: "consent"; message: string }
  | { ok: false; reason: "failed"; message: string };

const KEPT_MESSAGE = "That clip didn't finish uploading. Your set is saved — it will carry on by itself.";
export const CONSENT_HELD_MESSAGE =
  "Video is off because health information is off. The clip is kept on this phone. Turn health information back on in Me to upload it.";

/**
 * Whether health consent lets a clip go up. True with the flag off. A consent
 * that cannot be read (offline) does not stop an upload that is about to need
 * the network anyway: the server enforces either way.
 */
async function consentAllows(athleteId: string): Promise<boolean> {
  try {
    return await healthHeldFor(athleteId);
  } catch {
    return true;
  }
}

const SIGNED_OUT_MESSAGE =
  "Your set is saved and the clip is kept on this phone. It will upload once you sign in again.";

export interface UploadOptions {
  /** 0-100, for the progress line under the row. */
  onProgress?: (percent: number) => void;
  /**
   * The set's exercise and number, if the caller has them. Kept with the clip
   * and copied into a deletion notice. Optional: nothing needs it to upload.
   */
  setLabel?: SetLabel;
}

/**
 * Uploads a clip and records it against the set.
 *
 * Rejected before the upload starts wherever possible: an athlete on gym wifi
 * should not wait two minutes to be told the file was the wrong type.
 */
export async function attachClipToSet(
  setId: string,
  athleteId: string,
  file: File,
  { onProgress, setLabel }: UploadOptions = {},
): Promise<UploadResult> {
  const check = checkClip(file);
  if (!check.ok) return check;
  // B1: nothing is remembered or sent while the consent is not held.
  if (!(await consentAllows(athleteId))) return { ok: false, reason: "consent", message: CONSENT_HELD_MESSAGE };

  // We choose the id rather than letting Appwrite mint one. It is what makes
  // an interrupted upload findable later, because Appwrite uses the file id as
  // the upload id -- verified against the live instance, see docs/video.md.
  const fileId = ID.unique();

  // Remembered BEFORE the first byte moves. An upload the app does not know
  // about cannot be resumed, and the window where it is in flight but
  // unrecorded is exactly the window a phone gets locked or a tab is killed.
  await rememberUpload({
    fileId,
    setId,
    athleteId,
    name: file.name,
    type: file.type,
    size: file.size,
    blob: file,
    startedAt: Date.now(),
    // Counted when the pass ends, if at all (park.ts, MAX_ATTEMPTS).
    attempts: 0,
    ...(setLabel && { setLabel }),
  });

  // The poster (F12) is grabbed and uploaded while the clip uploads, never
  // before it: the clip is what matters, and a decoder that hangs must not
  // hold it up. Started now so the athlete claims the poster id early. Never
  // throws; null when there is no poster (lib/video/poster-upload.ts).
  const poster = startPoster(file, fileId, athleteId);

  // B1: turning health information off on Me stops a clip mid-flight.
  // Only with the flag on, so with it off the call is the one it always was.
  const stopper = process.env.NEXT_PUBLIC_CONSENT_FLOW === "on" ? new AbortController() : null;
  const unwatch = stopper ? watchHealthClosed(athleteId, () => stopper.abort()) : () => {};
  const result = await uploadResumable(
    file,
    { fileId, athleteId, name: file.name },
    { onProgress, ...(stopper && { signal: stopper.signal }) },
  ).finally(unwatch);

  if (stopper?.signal.aborted) {
    // The blob stays in the pending store; nothing of it stays on the server,
    // the poster included. The poster is uploading beside the clip, so it is
    // let settle first, or it would land after the delete. Re-granting resumes
    // from the start.
    await poster.catch(() => null);
    await discardClipFile(fileId);
    return { ok: false, reason: "consent", message: CONSENT_HELD_MESSAGE };
  }

  if (!result.ok) {
    // Kept on a retryable failure so the next app start picks it up; dropped
    // only on a permanent one, because a file the server will never accept
    // should not be retried until the quota fills. An expired session is
    // retryable: the transport already tried one fresh JWT, and what is left
    // is waiting for the athlete to sign in -- which also re-runs the resume.
    if (result.retryable) {
      await recordPassEnd(fileId, {
        counted: failureCounts(result, { confirmedBefore: 0, online: isOnline() }),
        uploadedCount: result.uploadedCount,
      });
      return {
        ok: false,
        reason: "pending",
        message: result.authExpired ? SIGNED_OUT_MESSAGE : KEPT_MESSAGE,
      };
    }
    await forgetUpload(fileId);
    return { ok: false, reason: "failed", message: result.message };
  }

  // Null when the frame grab or its upload failed; the clip attaches either
  // way, and the set row shows the placeholder.
  const videoPosterId = await poster;
  // B1: consent withdrawn while the last chunks landed. Not attached, and not
  // left on the server; the blob is still in the pending store.
  if (!(await consentAllows(athleteId))) {
    await discardClipFile(fileId);
    return { ok: false, reason: "consent", message: CONSENT_HELD_MESSAGE };
  }
  // Through the queue, like every other row write: the upload is done and must
  // not be repeated just because this one small write did not land. Forgotten
  // only once the attach is queued, so a phone locked while the poster
  // settles still has the clip to resume (and finds it already complete).
  await enqueue("set.attachVideo", { setId, videoFileId: fileId, videoPosterId });
  await forgetUpload(fileId);
  return { ok: true, fileId };
}

/**
 * Picks up clips that were mid-flight when the app last stopped.
 *
 * Called on app start. Each one asks the server how far it got and sends only
 * what is missing, so a session interrupted by a locked phone or a dead tab
 * costs seconds rather than the whole file.
 *
 * Deliberately quiet: the athlete already saw the set logged, and a clip
 * finishing in the background is not news. Failures stay in the store for the
 * next attempt rather than interrupting whatever they are doing now.
 *
 * A clip that has been waiting longer than PARK_AFTER_DAYS is parked instead of
 * retried (./park.ts): marked, left on the phone, skipped from then on until
 * `retryParkedUpload`. Nothing is deleted for age.
 *
 * A clip with MAX_ATTEMPTS counted failed passes is PARKED, unless it was already
 * parked once and the athlete has been shown the waiting popup for it
 * (`promptedAt`), in which case it is deleted, and only after a deletion notice
 * has been stored (deletion-notices.ts). The check runs before a pass and again
 * right after a counted failure, and a clip whose notice could not be stored is
 * kept. The order per clip: parked clips are skipped, a missing start time is
 * stamped, an old clip is parked (before the cap, because keeping
 * is the gentler outcome), the cap is checked, the pass runs, and its failure is
 * counted or not (park.ts says which). A clip held for consent never gets this
 * far, so the cap can never delete it. `now` is the clock, injectable for tests.
 */
export async function resumeInterruptedUploads(
  athleteId: string,
  now: () => number = Date.now,
  /**
   * Set ids with an upload running in this tab right now (the camera's own).
   * Their clip is in the pending store too, and a second uploader on one file
   * id is the hazard single-flight exists to close, so a pass leaves them be.
   */
  running: ReadonlySet<string> = new Set(),
): Promise<{ resumed: number; failed: number }> {
  // Only this athlete's. On a shared phone the last athlete's clip would
  // otherwise upload under the next one's session; it waits for its owner.
  // B1: held clips wait on the phone, untouched and not counted as attempts.
  const mine = (await pendingUploads()).filter((entry) => entry.athleteId === athleteId);
  if (!(await consentAllows(athleteId))) {
    // Held clips are not aged while they cannot go up: the clock is moved to
    // now, so one held for a month is retried, not parked, when consent returns.
    // That is the only write: no attempt counted, nothing parked or deleted.
    const clock = now();
    for (const entry of mine) if (!isParked(entry)) await markHeld(entry.fileId, clock);
    return { resumed: 0, failed: 0 };
  }
  const pending = mine;
  let resumed = 0;
  let failed = 0;
  await pruneDeletionNotices(now());

  for (const entry of pending) {
    // Parked by an earlier pass: left exactly as it is until the athlete acts.
    if (isParked(entry)) continue;
    // Being uploaded by the camera in this tab: not ours to touch.
    if (running.has(entry.setId)) continue;

    const clock = now();
    if (ageAnchor(entry) === null) {
      // No usable start time (an entry from an older build, or a damaged one).
      // Never parked on missing data: the clock starts now, and the clip is
      // retried as normal.
      await stampStartedAt(entry.fileId, clock);
    } else if (shouldPark(entry, clock)) {
      // Kept, not deleted, and not counted as an attempt. Not retried either:
      // it has had its time.
      await parkUpload(entry.fileId, clock);
      continue;
    }

    if (capReached(entry.attempts)) {
      const outcome = await applyCap(entry, clock);
      if (outcome === "parked") continue;
      if (outcome === "deleted") {
        failed += 1;
        continue;
      }
      // The notice could not be stored, so the clip stays and is tried as usual.
    }

    const result = await uploadResumable(entry.blob, {
      fileId: entry.fileId,
      athleteId: entry.athleteId,
      name: entry.name,
    });

    if (result.ok && !(await consentAllows(athleteId))) {
      // B1: consent withdrawn while it uploaded. Not attached and not left on
      // the server, poster included; the blob stays for when it returns.
      await discardClipFile(entry.fileId);
      failed += 1;
      continue;
    }
    if (result.ok) {
      // The blob is still in hand, so a resumed clip gets its poster too.
      // Forgotten after the attach is queued, as for a fresh clip.
      const videoPosterId = await startPoster(entry.blob, entry.fileId, entry.athleteId);
      await enqueue("set.attachVideo", { setId: entry.setId, videoFileId: entry.fileId, videoPosterId });
      await forgetUpload(entry.fileId);
      resumed += 1;
    } else {
      // A permanent rejection is dropped at once, as before: retrying a refusal
      // is a loop. (Still a silent delete; it is the transport's business.)
      if (!result.retryable) {
        await forgetUpload(entry.fileId);
      } else {
        // Counted when the pass ENDS, and only if the file or server is the
        // likely cause (park.ts, MAX_ATTEMPTS): not offline, not signed out,
        // and no new chunks confirmed.
        const counted = failureCounts(result, { confirmedBefore: entry.chunksConfirmed, online: isOnline() });
        await recordPassEnd(entry.fileId, { counted, uploadedCount: result.uploadedCount });
        const attempts = Number.isFinite(entry.attempts) ? entry.attempts : 0;
        if (counted && capReached(attempts + 1)) await applyCap({ ...entry, attempts: attempts + 1 }, clock);
      }
      failed += 1;
    }
  }

  return { resumed, failed };
}

/**
 * What reaching MAX_ATTEMPTS does (park.ts). A clip is deleted only if it has
 * been parked at least once AND the athlete has been shown the waiting popup for
 * it (`promptedAt`); otherwise it is kept parked, file and all, so the athlete
 * sees it in the prompt first. "kept" means the notice could not be stored.
 */
async function applyCap(entry: PendingUpload, now: number): Promise<"parked" | "deleted" | "kept"> {
  if (!(hasBeenParked(entry) && isPrompted(entry))) {
    await parkUpload(entry.fileId, now);
    return "parked";
  }
  return (await deleteAtCap(entry, now)) ? "deleted" : "kept";
}

/**
 * Deletes a clip that hit MAX_ATTEMPTS, but only once its notice is stored. If
 * the notice cannot be stored the clip is kept: a delete the athlete cannot be
 * told about is the silent delete this exists to end.
 */
async function deleteAtCap(entry: PendingUpload, now: number): Promise<boolean> {
  if (!(await writeDeletionNotice(noticeFor(entry, now, "max-attempts")))) return false;
  await forgetUpload(entry.fileId);
  return true;
}

/**
 * Retry-now for a parked clip: takes it out of the parked state so the next
 * `resumeInterruptedUploads` pass picks it up. The Clips-tab card and the waiting
 * popup call it through `retryParkedClips` (parked-actions.ts), which also asks
 * for one pass at a time (resume-queue.ts).
 *
 * It does not start an upload itself. Two uploaders for one file id is the
 * risk single-flight (PR D) exists to close, so a card calls this and then
 * `resumeInterruptedUploads(athleteId)`. The age clock restarts from now, so
 * the clip gets a full PARK_AFTER_DAYS again; its recording time is kept.
 *
 * It restarts the attempt count at 0 (in `unparkUpload`), so the cap bites again
 * after the next MAX_ATTEMPTS counted failures: a retried clip gets a fair run,
 * and retry-now always has a visible end. A clip that reaches the cap after a
 * retry is deleted, with a notice, because the athlete has already been shown it
 * (`promptedAt` survives the retry).
 *
 * Returns false, changing nothing, when the clip is not parked, belongs to
 * another athlete, or is gone.
 */
export async function retryParkedUpload(
  athleteId: string,
  fileId: string,
  now: () => number = Date.now,
): Promise<boolean> {
  const entry = (await pendingUploads()).find((upload) => upload.fileId === fileId);
  if (!entry || entry.athleteId !== athleteId || !isParked(entry)) return false;
  await unparkUpload(fileId, now());
  return true;
}

/**
 * Remove, for a parked clip the athlete chose to let go. The only place a
 * parked clip is deleted, and only when this is called. The card's Remove button
 * (after its confirm) calls it through `removeParkedClip`.
 *
 * Deletes the copy on the phone only. A partly uploaded file on the server is
 * not touched here, and the orphan sweep (`npm run clips:sweep`) keeps in-flight
 * uploads on purpose (appwrite/backup/orphans.ts, rule 2), so it stays there
 * until something else removes it. Whether and how to clean that up is open.
 *
 * Returns false, deleting nothing, when the clip is not parked, belongs to
 * another athlete, or is gone.
 */
export async function removeParkedUpload(athleteId: string, fileId: string): Promise<boolean> {
  const entry = (await pendingUploads()).find((upload) => upload.fileId === fileId);
  if (!entry || entry.athleteId !== athleteId || !isParked(entry)) return false;
  await forgetUpload(fileId);
  return true;
}

/**
 * Removes a clip from a set.
 *
 * The row is cleared through the queue. The file is deliberately NOT deleted
 * here, and the ordering is the reason: the clear is queued, so on a bad
 * connection it may not land for minutes. Deleting the file immediately would
 * leave the row pointing at a file that is gone -- a broken player in the
 * coach's review queue -- which is exactly the state this is meant to avoid.
 * Doing it the other way round is impossible without the queue telling us when
 * the write landed, which it does not.
 *
 * So the file is left behind, and reclaiming it is a sweep over files no set
 * references. An orphan is a storage bill; a broken player is a coach losing
 * trust in the review queue, and between the two this picks the bill.
 */
export async function detachClipFromSet(setId: string): Promise<void> {
  await enqueue("set.attachVideo", { setId, videoFileId: null, videoPosterId: null });
}
