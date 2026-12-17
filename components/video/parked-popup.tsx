"use client";

import { usePathname } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { usePresence } from "@/components/ui/motion";
import { fetchMyCoach } from "@/lib/coach/link-store";
import { isClosed, useHealthConsent } from "@/lib/legal/health-gate-client";
import { useTrainingSessions } from "@/lib/logging/session-context";
import { retryParkedClips } from "@/lib/video/parked-actions";
import { PARKED_CAPTION, POPUP_ROWS, andMore, clipRowText } from "@/lib/video/parked-copy";
import {
  markParkedPromptShown,
  markParkedPrompted,
  parkedUploadsForPrompt,
  type ParkedClip,
} from "@/lib/video/parked-prompt";
import { subscribePendingUploads } from "@/lib/video/pending-store";
import { popupHeld } from "@/lib/video/popup-gate";
import { useClipLabels } from "@/lib/video/use-clip-labels";

/**
 * The waiting popup (U6b): the first and every later app open on which a clip
 * has been parked, until the clip is sent or removed.
 *
 * It is the "told before" half of Mr. Mackey's rule. The attempt cap may delete
 * a clip only once this has been on screen for it, so the mark
 * (`markParkedPrompted`) is written when the dialog is actually visible, for the
 * clips it lists, and never while the popup is held back (popup-gate.ts). The
 * rows past the fourth ("and 2 more") are not named on screen, so they are not
 * marked: a clip the athlete was not shown by name stays out of the cap's reach.
 * A failed write must not stop the popup, so it is caught and the clip stays
 * kept.
 *
 * Mounted once, in the athlete shell (clip-prompts.tsx). Athlete shell only, so
 * a coach never sees it, and filtered by athlete id by `parkedUploadsForPrompt`.
 * "Later" (or Escape, or a tap outside) hides it until the next app open.
 */

export function ParkedPopup({
  athleteId,
  noticePending,
  reconsentUp = false,
}: {
  athleteId: string;
  noticePending: boolean;
  /** The re-consent screen is up or about to be. It goes first. */
  reconsentUp?: boolean;
}) {
  const heading = useId();
  const training = useTrainingSessions();
  const pathname = usePathname() as string | null;
  const health = useHealthConsent();
  const consentOpen = !isClosed(health);
  const activeStartedAt = training.active ? training.active.startedAt.getTime() : null;
  const trainingStatus = training.state.status;

  /** The clips on offer, fixed while the popup is up so a store write cannot reshuffle it. */
  const [list, setList] = useState<ParkedClip[] | null>(null);
  const [view, setView] = useState<"list" | "no-signal">("list");
  const [answered, setAnswered] = useState(false);
  const [noCoach, setNoCoach] = useState(false);

  useEffect(() => {
    if (!athleteId || answered || list !== null) return;
    let cancelled = false;
    const attempt = async () => {
      if (popupHeld({ consentOpen, noticePending, reconsentUp, trainingStatus, activeStartedAt, pathname, now: Date.now() })) return;
      // Read after the app-start pass has parked what it is going to park: the
      // store reports that write, which re-runs this.
      const found = await parkedUploadsForPrompt(athleteId);
      if (!cancelled && found.length > 0) setList((current) => current ?? found);
    };
    void attempt();
    const stop = subscribePendingUploads(() => void attempt());
    return () => {
      cancelled = true;
      stop();
    };
  }, [athleteId, answered, list, consentOpen, noticePending, reconsentUp, trainingStatus, activeStartedAt, pathname]);

  // A notice that arrives while the popup is up takes the slot: the popup steps
  // aside (it is not answered, so it comes back once the notice is).
  const popup = usePresence(noticePending || reconsentUp ? null : list);
  const clips = useMemo(() => popup.shown ?? [], [popup.shown]);
  const showing = popup.shown !== null && !popup.leaving;
  const listed = useMemo(() => clips.slice(0, POPUP_ROWS), [clips]);
  const { labelFor } = useClipLabels(
    athleteId,
    clips.map((clip) => clip.setId),
  );

  // On screen now: record it, for the clips it names. Not on Later, not while held.
  const listedIds = useRef<string[]>([]);
  useEffect(() => {
    listedIds.current = listed.map((clip) => clip.fileId);
  });
  useEffect(() => {
    if (!showing) return;
    void markParkedPrompted(athleteId, listedIds.current).catch(() => {});
  }, [showing, athleteId]);

  // "so your coach can't see them yet" only when a coach is linked. Unknown
  // (offline, a failed lookup) keeps the fuller sentence.
  useEffect(() => {
    if (!showing) return;
    let cancelled = false;
    fetchMyCoach().then(
      (coach) => !cancelled && setNoCoach(coach === null),
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [showing]);

  const close = () => {
    markParkedPromptShown(athleteId);
    setAnswered(true);
    setList(null);
  };

  const sendNow = async () => {
    const outcome = await retryParkedClips(
      athleteId,
      clips.map((clip) => clip.fileId),
    );
    if (outcome === "offline") setView("no-signal");
    else close();
  };

  const exited = () => {
    popup.exited();
    setView("list");
  };

  if (!popup.shown) return null;
  const extra = clips.length - listed.length;

  return (
    <Dialog labelledBy={heading} onClose={close} size="sm" feel="athlete" leaving={popup.leaving} onExited={exited}>
      <h2 id={heading} className="m-0 text-title font-semibold">
        Clips waiting to send
      </h2>
      {view === "no-signal" ? (
        <>
          {/* The app has no listener for coming back online yet, so this does not promise one. */}
          <p className="mt-2 mb-0 text-body text-muted">No signal. Try again when you&apos;re back online.</p>
          <div className="mt-6 flex flex-col gap-2">
            <Button variant="primary" size="lg" block onClick={close} data-popup="ok">
              OK
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="mt-2 mb-0 text-body text-muted">
            {noCoach ? "These clips haven't sent:" : "These clips haven't sent, so your coach can't see them yet:"}
          </p>
          <ul className="mt-3 mb-0 flex list-none flex-col gap-1 p-0 text-body text-foreground">
            {listed.map((clip) => (
              <li key={clip.fileId}>{clipRowText(labelFor(clip.setId, clip.startedAt))}</li>
            ))}
            {extra > 0 ? <li className="text-muted">{andMore(extra)}</li> : null}
          </ul>
          <p className="mt-3 mb-0 text-caption text-muted">{PARKED_CAPTION}</p>
          <div className="mt-6 flex flex-col gap-2">
            {/* First, so the dialog's own focus lands on it. */}
            <Button variant="primary" size="lg" block onClick={() => void sendNow()} data-popup="send">
              Send now
            </Button>
            <Button variant="ghost" size="lg" block onClick={close} data-popup="later">
              Later
            </Button>
          </div>
        </>
      )}
    </Dialog>
  );
}
