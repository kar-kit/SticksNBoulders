"use client";

import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import { cn } from "@/lib/cn";
import { clipFailureView, mediaFailureOf, type MediaFailure } from "@/lib/video/clip-failure";

/**
 * The video, and the controls a form review actually needs.
 *
 * The blueprint is blunt about this: slow motion and loop are not luxuries. A
 * coach watches a squat five times before saying anything, so loop is on by
 * default and the speeds start below real time rather than above it.
 *
 * Everything is reachable from the keyboard because the screen is measured by
 * how fast it clears. A coach working through twenty clips should barely touch
 * the mouse -- space to play, arrows to step a frame, and the clearing key
 * handled by the queue above.
 *
 * Shared since F13: the athlete's own clip (History, Clips) plays in this
 * same player, so the speeds, loop and frame steps are the coach's. Motion is
 * therefore behind each shell's variant (`coach:press`, `athlete:tap`), as on
 * every shared component (components/ui/coach-gate.test.tsx); inside the
 * coach shell the classes resolve exactly as before.
 */

/** No real-time option. A clip playing at 1x is what the athlete already saw. */
export const SPEEDS = [0.25, 0.5, 1] as const;

/**
 * One frame at 30fps. Browsers expose no frame boundary on a `<video>`, so a
 * step is a nudge of `currentTime` -- close enough to land on the next frame
 * of phone footage, which is what this is stepping through.
 */
const FRAME_SECONDS = 1 / 30;

export interface ClipPlayerProps {
  /** Null while the URL is being minted, or when there is nothing to show. */
  src: string | null;
  /** Changes when the clip does, so playback restarts rather than continuing. */
  clipId: string;
  /** Why there is no `src`, when the URL will not arrive. Replaces "Loading the clip…". */
  unavailable?: string;
  /** The keyboard line under the controls. The queue's default names its clearing keys. */
  hint?: string;
  /**
   * Swaps in a freshly minted `src` for this clip. Resolves false when there
   * is none to give.
   *
   * The URL is a five-minute ticket, and the stream route checks it on every
   * request -- each seek, frame step or loop past what is buffered is a new
   * Range request carrying the same URL. A clip left open, or opened from a
   * queue minted a while ago, fails on the first request after expiry.
   */
  refreshSrc?: () => Promise<boolean>;
  /**
   * Gives the failure line a Retry button when `unavailable` is showing, for a
   * parent whose URL could not be minted. It re-runs the mint; this component
   * has no URL to retry. Absent, the line has no button (the athlete's screen,
   * the Review Queue's own banner).
   */
  onRetryUnavailable?: () => void;
  /**
   * What to say when the clip will not play. Left out, the player reads the
   * browser's media error and says what it can know (lib/video/clip-failure.ts)
   * with a Retry where retrying can help. The athlete's own gallery passes its
   * own words, which replace all of that: no classes, no Retry.
   */
  failedMessage?: string;
  /**
   * Space and the arrows on the whole window, the queue's way ("window",
   * the default), or not at all ("none"). The athlete's clip screen has
   * buttons around the player (Delete, Save note, Send) that Space must
   * activate, so it passes "none" and leaves keys to the native controls.
   */
  shortcuts?: "window" | "none";
}

/** Each shell's press, gated so neither leaks into the other. */
const CONTROL = "coach:transition-control coach:press athlete:tap";

const STEP =
  "h-10 rounded-chip border border-border px-3 text-ui font-medium text-muted hover:text-foreground focus-visible:text-foreground md:h-9";

const QUEUE_HINT = "Space plays, arrows step a frame. Enter skips; ⌘/Ctrl + Enter comments and moves on.";

/** 44 px, because a coach on a trackpad still lands on it first time. */
function RetryButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex min-h-11 min-w-11 items-center justify-center rounded-chip border border-border px-4 text-ui font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line",
        CONTROL,
      )}
    >
      Retry
    </button>
  );
}

/**
 * The words for a clip that gave up. A caller's own `message` (the athlete's
 * gallery) is shown as given. Otherwise the class decides, and Retry appears
 * only where trying again can help.
 */
function FailureLine({
  message,
  failure,
  onRetry,
}: {
  message: string | undefined;
  failure: MediaFailure;
  onRetry: () => void;
}) {
  if (message !== undefined) return <>{message}</>;
  const view = clipFailureView(failure);
  return (
    <>
      <p role="alert" className="m-0">
        {view.message}
      </p>
      {view.retry ? <RetryButton onClick={onRetry} /> : null}
    </>
  );
}

export function ClipPlayer({
  src,
  clipId,
  unavailable,
  hint = QUEUE_HINT,
  refreshSrc,
  onRetryUnavailable,
  failedMessage,
  shortcuts = "window",
}: ClipPlayerProps) {
  const video = useRef<HTMLVideoElement>(null);
  const [speed, setSpeed] = useState<number>(0.5);
  const [loop, setLoop] = useState(true);
  // Which clip failed, and how, rather than whether one did. A boolean would
  // need an effect to clear it when the clip changes, and an effect that resets
  // state on every prop change is a render the screen does not need: the id
  // it failed on answers the question directly.
  const [failedClip, setFailedClip] = useState<{ clipId: string; failure: MediaFailure } | null>(null);
  const failure = failedClip?.clipId === clipId ? failedClip.failure : null;
  const failed = failure !== null;
  // Bumped by Retry so the <video> is a new element, not the one that gave up.
  const [attempt, setAttempt] = useState(0);
  // The clip whose src is a refresh that has not loaded yet. An error then is
  // not expiry -- revoked access, a file still uploading -- so it is final.
  // Cleared once the fresh src loads, so the next expiry gets its own refresh.
  const refreshing = useRef<string | null>(null);
  // Where the coach was, so a refresh lands back on the same frame.
  const resumeAt = useRef<{ time: number; playing: boolean } | null>(null);

  const onError = (event: SyntheticEvent<HTMLVideoElement>) => {
    // The code of this error decides the words, but only if nothing cures the
    // failure first. A first error that a fresh ticket might cure is not shown:
    // an expired ticket is a 404 and a 404 is code 4, the same as a codec this
    // browser lacks. If the re-mint itself fails (offline, say), this first
    // code is the only evidence there is, so it is kept for that case.
    const observed = mediaFailureOf(event.currentTarget.error);
    if (!refreshSrc || refreshing.current === clipId) {
      setFailedClip({ clipId, failure: observed });
      return;
    }
    const element = video.current;
    refreshing.current = clipId;
    resumeAt.current = element ? { time: element.currentTime, playing: !element.paused } : null;
    const forClip = clipId;
    void refreshSrc()
      .catch(() => false)
      // No fresh URL: the media error we have is the first one. Code 2 stays
      // the network line (the coach is offline); code 4 stays neutral.
      .then((ok) => {
        if (!ok) setFailedClip({ clipId: forClip, failure: observed });
      });
  };

  // Retry starts the clip over as a new element. The old ticket may be the
  // thing that died, so the existing expiry path does the rest: the first
  // error on the new element mints a fresh URL once, the second is final.
  const retry = () => {
    refreshing.current = null;
    resumeAt.current = null;
    setFailedClip(null);
    setAttempt((n) => n + 1);
  };

  const onLoadedMetadata = () => {
    refreshing.current = null;
    const element = video.current;
    const resume = resumeAt.current;
    resumeAt.current = null;
    if (!element || !resume) return;
    element.currentTime = resume.time;
    if (resume.playing) void element.play().catch(() => {});
  };

  useEffect(() => {
    if (video.current) video.current.playbackRate = speed;
  }, [speed, src]);

  const step = useCallback((direction: 1 | -1) => {
    const element = video.current;
    if (!element) return;
    element.pause();
    element.currentTime = Math.max(0, element.currentTime + direction * FRAME_SECONDS);
  }, []);

  const toggle = useCallback(() => {
    const element = video.current;
    if (!element) return;
    if (element.paused) void element.play().catch(() => {});
    else element.pause();
  }, []);

  useEffect(() => {
    if (shortcuts === "none") return;
    const onKey = (event: KeyboardEvent) => {
      // Never while the coach is writing. Order 33 puts a comment box on this
      // screen, and a space that pauses the video mid-word would make it
      // unusable.
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;

      if (event.key === " ") {
        event.preventDefault();
        toggle();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        step(1);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        step(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, toggle, shortcuts]);

  return (
    <div className="flex flex-col gap-3">
      {/* Capped on a phone so the set context and comment box are not a full
          screen below the video. */}
      <div className="relative aspect-[3/4] max-h-[50svh] w-full max-w-[420px] overflow-hidden md:max-h-none rounded-control bg-surface-2">
        {src && !failed ? (
          <video
            // Keyed on the clip so switching swaps the element rather than
            // mutating one that is mid-decode, which strands the old frame.
            key={`${clipId}:${attempt}`}
            ref={video}
            src={src}
            // A new clip fades up rather than cutting in, so a switch reads
            // as a switch (docs/coach-motion.md). Opacity only.
            className="size-full object-contain coach:animate-fade-in athlete:animate-fade-in"
            controls
            loop={loop}
            playsInline
            preload="metadata"
            onError={onError}
            onLoadedMetadata={onLoadedMetadata}
          />
        ) : (
          <div className="flex size-full flex-col items-center justify-center gap-3 p-6 text-center text-ui text-muted">
            {failure ? <FailureLine message={failedMessage} failure={failure} onRetry={retry} /> : null}
            {!failed ? (unavailable ?? "Loading the clip…") : null}
            {!failed && unavailable && onRetryUnavailable ? <RetryButton onClick={onRetryUnavailable} /> : null}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1" role="group" aria-label="Playback speed">
          {SPEEDS.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setSpeed(option)}
              aria-pressed={speed === option}
              className={cn(
                "h-10 rounded-chip px-3 text-ui font-medium md:h-9",
                CONTROL,
                speed === option
                  ? "bg-accent-fill text-on-accent"
                  : "border border-border text-muted hover:text-foreground focus-visible:text-foreground",
              )}
            >
              {option}x
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setLoop((on) => !on)}
          aria-pressed={loop}
          className={cn(
            "h-10 rounded-chip px-3 text-ui font-medium md:h-9",
            CONTROL,
            loop
              ? "bg-accent-fill text-on-accent"
              : "border border-border text-muted hover:text-foreground focus-visible:text-foreground",
          )}
        >
          Loop
        </button>

        <div className="flex items-center gap-1" role="group" aria-label="Frame step">
          <button type="button" onClick={() => step(-1)} className={cn(STEP, CONTROL)}>
            ‹ Frame
          </button>
          <button type="button" onClick={() => step(1)} className={cn(STEP, CONTROL)}>
            Frame ›
          </button>
        </div>
      </div>

      {/* Keyboard shortcuts mean nothing to a thumb. */}
      {shortcuts === "window" ? <p className="m-0 hidden text-ui text-muted-2 md:block">{hint}</p> : null}
    </div>
  );
}
