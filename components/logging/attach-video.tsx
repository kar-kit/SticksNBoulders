"use client";

import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { usePresence } from "@/components/ui/motion";
import { UploadBar } from "@/components/ui/sync-mark";
import { attachClipToSet, type UploadResult } from "@/lib/video/upload";
import type { VideoAsk } from "@/lib/logging/video-prompt";
import { isClosed, useHealthConsent } from "@/lib/legal/health-gate-client";
import { HEALTH_GATE_COPY, HEALTH_VIDEO_OFF_MORE } from "@/lib/legal/health-gate-copy";
import { clipStatus } from "@/lib/video/clip-status";
import { clearLiveUpload, reportLiveUpload } from "@/lib/video/live-uploads";
import { useLiveUploads, useSlowClock } from "@/lib/video/use-clip-status";
import { ClipStatusLine } from "@/components/video/clip-status-line";

/**
 * The camera, one per exercise.
 *
 * The Set Row spec is explicit that no row carries a camera: it sits beside
 * the exercise's other actions and attaches to the most recently logged set of
 * that exercise. A per-row camera bought nothing and cost the confirm target
 * its column, and confirm is what an athlete hits 20 to 40 times a session.
 *
 * The set is already logged before this can be pressed, so nothing here blocks
 * logging. Upload progress is a thin line, never a spinner -- "the set is
 * already logged; the upload is incidental".
 *
 * The coach's ask (Order 30) is said once, as a small popup right after the
 * athlete logs a set the coach wanted filmed (F18, `nudge`). The screen decides
 * when; this owns the popup because it owns the file input and the upload, so
 * "Attach now" is the same pick, the same upload and the same poster grab as
 * the button.
 */

/**
 * The consent flow's flag, written out so the bundler folds it at build time
 * (docs/consent.md): with it unset, every branch below that needs it is gone
 * from the build, and the copy it would show goes with it.
 */
const GATE_ON = process.env.NEXT_PUBLIC_CONSENT_FLOW === "on";

type State =
  | { status: "idle" }
  /** `movedAt`: epoch ms the percent last changed, for the slow-signal line. */
  | { status: "uploading"; percent: number; movedAt: number }
  | { status: "done" }
  /** Did not finish, but kept on the phone and still on its way. */
  | { status: "pending"; message: string }
  | { status: "failed"; message: string };

export interface AttachVideoProps {
  /** The set the clip lands on -- the most recent of this exercise. */
  setId: string;
  athleteId: string;
  /** Attaching again replaces what is there. */
  hasVideo?: boolean;
  /**
   * The coach asked for a clip of this exercise (Order 30). Either asking
   * value makes the button stand out ("prompt", every flagged set logged, a
   * little more). Neither blocks anything; the words are the popup's, below.
   */
  ask?: VideoAsk;
  /**
   * Show the coach's ask as a popup now (F18): the set this camera points at
   * was just logged, the coach wanted it filmed and it has no clip. Ignored
   * while an upload runs. The caller makes sure it is once per exercise.
   */
  nudge?: boolean;
  /** The popup is up. The caller records it, so it is never shown again. */
  onNudgeShown?: () => void;
  /** The popup was answered, either way: Attach now, Later, Escape, the backdrop. */
  onNudgeClose?: () => void;
  /**
   * A clip is on its way (queued counts, as it does everywhere else). Given
   * the result, so a caller replacing a clip knows whether the new one's
   * attach is already queued (`ok`) or still waiting on the upload.
   */
  onAttached?: (result: UploadResult) => void;
  /** True while this button's upload runs, so a caller can hold back actions it would race. */
  onUploadingChange?: (uploading: boolean) => void;
}

export function AttachVideo({
  setId,
  athleteId,
  hasVideo = false,
  ask = "none",
  nudge = false,
  onNudgeShown,
  onNudgeClose,
  onAttached,
  onUploadingChange,
}: AttachVideoProps) {
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<State>({ status: "idle" });
  /**
   * This set's upload as the global store knows it. The camera's own state is
   * gone when the screen unmounts and the upload is not, so a camera mounted
   * after the upload began (leave History, come back) reads it from here: it
   * must not offer a second pick, and it shows the bar again.
   */
  const live = useLiveUploads().get(setId) ?? null;
  const uploadProgress =
    state.status === "uploading"
      ? { percent: state.percent, movedAt: state.movedAt }
      : live
        ? { percent: live.percent, movedAt: live.movedAt }
        : null;
  const uploading = uploadProgress !== null;
  const heading = useId();
  // B1: with health information off there is no video to add, and the coach's
  // ask cannot be answered. Constantly open while the consent flow is off.
  const health = useHealthConsent();
  const closed = GATE_ON && isClosed(health);
  const popup = usePresence(nudge && !uploading && !closed);
  /** How the last popup was answered: Later hands the focus to the camera. */
  const answered = useRef<"attach" | "later">("later");

  const showing = popup.shown && !popup.leaving;
  const onShownRef = useRef(onNudgeShown);
  useEffect(() => {
    onShownRef.current = onNudgeShown;
  });
  useEffect(() => {
    if (showing) onShownRef.current?.();
  }, [showing]);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setState({ status: "uploading", percent: 0, movedAt: Date.now() });
    reportLiveUpload(setId, 0, Date.now());
    onUploadingChange?.(true);

    const result = await attachClipToSet(setId, athleteId, file, {
      onProgress: (percent) => {
        const now = Date.now();
        // A repeat of the same number is not movement.
        setState((current) =>
          current.status === "uploading" && current.percent === percent
            ? current
            : { status: "uploading", percent, movedAt: now },
        );
        reportLiveUpload(setId, percent, now);
      },
    }).finally(() => {
      clearLiveUpload(setId);
      onUploadingChange?.(false);
    });

    // The message comes from the check that refused it -- "that clip is 48MB,
    // film a shorter one" is actionable on a gym floor; "upload failed" is not.
    // A pending clip is kept on the phone and goes by itself, so it is on its
    // way like a finished one and not a failure to act on.
    const pending = !result.ok && result.reason === "pending";
    setState(
      result.ok
        ? { status: "done" }
        : { status: pending ? "pending" : "failed", message: result.message },
    );
    if (result.ok || pending) onAttached?.(result);
    if (input.current) input.current.value = "";
  };

  // The words for every state come from clipStatus, the same function the
  // Clips tab and the Feedback row ask. While video is off nothing else is
  // said: the clip, if any, is held, and the line is about turning it on.
  const slowNow = useSlowClock(uploadProgress ? [uploadProgress.movedAt] : []);
  const status = clipStatus({
    consent: closed ? health.reason : "open",
    now: slowNow,
    hasVideo: state.status === "done" || hasVideo,
    entry: !closed && state.status === "pending" ? {} : null,
    progress: !closed ? uploadProgress : null,
  });
  // A clip this camera started that the switch is now holding. The camera
  // only knows of one it just picked; the Clips tab counts the rest.
  const held =
    closed && (uploading || state.status === "pending")
      ? clipStatus({ consent: health.reason, now: slowNow, entry: {} })
      : null;
  const label = status.label;

  const asking = ask !== "none";

  const later = () => {
    answered.current = "later";
    onNudgeClose?.();
  };

  /**
   * Straight from the tap, nothing awaited first: iOS Safari only opens the
   * file picker from inside a user gesture. The native dialog is closed
   * before the click, because a modal makes the rest of the page inert and
   * the input lives outside it -- the picker must not depend on whether a
   * browser lets an inert input open one.
   */
  const attachNow = (event: MouseEvent<HTMLButtonElement>) => {
    answered.current = "attach";
    const dialog = event.currentTarget.closest("dialog");
    if (typeof dialog?.close === "function") {
      if (dialog.open) dialog.close();
    } else {
      dialog?.removeAttribute("open");
    }
    input.current?.click();
    onNudgeClose?.();
  };

  const exited = () => {
    popup.exited();
    // The set's Log button, which had the focus when the popup opened, is
    // gone by now -- the row is logged. After Later the focus lands on the
    // camera, the thing the popup was about, rather than on nothing. Not
    // after Attach now: the picker has it.
    if (answered.current !== "later") return;
    // Still on the leaving dialog counts as nowhere: it is about to go.
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected && !active.closest("dialog")) return;
    root.current?.querySelector<HTMLButtonElement>("button[data-camera]")?.focus({ preventScroll: true });
  };

  return (
    <div ref={root} className="flex flex-col items-end gap-1">
      <input
        ref={input}
        type="file"
        // No capture attribute: it forces the camera. Without it the phone
        // offers both, so a set filmed on the camera app can be picked from
        // the library afterwards.
        accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm"
        className="hidden"
        onChange={(event) => void pick(event.target.files?.[0])}
      />
      <Button
        variant={asking ? "secondary" : "ghost"}
        size="sm"
        // min-h-11 lifts the sm button's 36px to the 44px thumb floor; its look is unchanged.
        className={asking ? "min-h-11 border-accent-line text-foreground" : "min-h-11"}
        data-camera=""
        data-video-ask={asking ? ask : undefined}
        disabled={uploading || closed}
        onClick={() => input.current?.click()}
      >
        {label}
      </Button>

      {uploadProgress ? <UploadBar percent={uploadProgress.percent} className="w-24" /> : null}

      {GATE_ON && isClosed(health) ? (
        <div data-health-gate="video" className="flex max-w-[220px] flex-col items-end gap-1 text-right">
          <ClipStatusLine status={status} />
          {held ? <ClipStatusLine status={held} /> : null}
          {/* The full wording, one tap away: the line above is the short form. */}
          <details className="text-ui text-muted">
            <summary className="tap flex min-h-11 cursor-pointer items-center justify-end">{HEALTH_VIDEO_OFF_MORE}</summary>
            <p className="m-0 text-left">{HEALTH_GATE_COPY.video[health.reason]}</p>
          </details>
        </div>
      ) : null}

      {status.kind === "sending" || status.kind === "slow" ? (
        <ClipStatusLine status={status} beneathLabel className="max-w-[220px] justify-end text-right" />
      ) : null}

      {state.status === "failed" || state.status === "pending" ? (
        <p
          role="status"
          data-upload={state.status}
          className="m-0 max-w-[220px] text-right text-ui text-muted"
        >
          {state.message}
        </p>
      ) : null}

      {popup.shown ? (
        <Dialog
          labelledBy={heading}
          onClose={later}
          size="sm"
          feel="athlete"
          leaving={popup.leaving}
          onExited={exited}
        >
          <h2 id={heading} className="m-0 text-title font-semibold">
            Your coach asked for a clip of this set
          </h2>
          <p className="mt-2 mb-0 text-body text-muted">
            Your set is logged either way. You can add the clip later from the exercise.
          </p>
          <div className="mt-6 flex flex-col gap-2">
            {/* First, so the dialog's own focus lands on it. */}
            <Button variant="primary" size="lg" block onClick={attachNow} data-nudge="attach">
              Attach now
            </Button>
            <Button variant="ghost" size="lg" block onClick={later} data-nudge="later">
              Later
            </Button>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
