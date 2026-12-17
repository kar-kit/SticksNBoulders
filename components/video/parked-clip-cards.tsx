"use client";

import { useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { usePresence } from "@/components/ui/motion";
import { ClipStatusLine } from "@/components/video/clip-status-line";
import { clipStatus } from "@/lib/video/clip-status";
import { PARKED_CAPTION, clipRowText } from "@/lib/video/parked-copy";
import { removeParkedClip, retryParkedClips } from "@/lib/video/parked-actions";
import { useClipLabels } from "@/lib/video/use-clip-labels";
import type { PendingClip } from "@/lib/video/use-clip-status";

/**
 * The Clips tab's card for a clip the app has stopped retrying (U6a).
 *
 * A parked clip stays on the phone until the athlete acts, and this is where
 * they do: Try again lets it go for another run, Remove from phone deletes the
 * phone copy after a confirm. Removing by choice writes no notice (the athlete
 * did it). The caption under the buttons is the same sentence the waiting
 * popup carries (parked-copy.ts), so what they are told about a removal is the
 * same wherever they read it.
 *
 * Driven by the live pending store, not by the popup's list: the popup's
 * "Later" hides its list for the rest of the app session, and a card that went
 * with it would leave a parked clip with no screen at all.
 */

/** Parked clips, oldest parked first. Empty while the store has not been read. */
export function parkedOf(clips: readonly PendingClip[] | null): PendingClip[] {
  return [...(clips ?? [])]
    .filter((clip) => typeof clip.parkedAt === "number")
    .sort((a, b) => (a.parkedAt ?? 0) - (b.parkedAt ?? 0));
}

/**
 * `clips` is the screen's own read of the pending store (`usePendingClips`),
 * passed in so the Clips tab subscribes to the store once, not twice.
 */
export function ParkedClipCards({ athleteId, clips }: { athleteId: string; clips: readonly PendingClip[] | null }) {
  const parked = useMemo(() => parkedOf(clips), [clips]);
  return parked.length === 0 ? null : <Cards athleteId={athleteId} parked={parked} />;
}

function Cards({ athleteId, parked }: { athleteId: string; parked: PendingClip[] }) {
  const heading = useId();
  const { labelFor } = useClipLabels(
    athleteId,
    parked.map((clip) => clip.setId),
  );
  const [confirming, setConfirming] = useState<string | null>(null);
  /** Per clip, what the last Try again said when it could not start. */
  const [offline, setOffline] = useState<ReadonlySet<string>>(new Set());
  const confirm = usePresence(confirming);

  const tryAgain = async (fileId: string) => {
    const outcome = await retryParkedClips(athleteId, [fileId]);
    setOffline((current) => {
      const next = new Set(current);
      if (outcome === "offline") next.add(fileId);
      else next.delete(fileId);
      return next;
    });
  };

  const remove = async () => {
    const fileId = confirming;
    setConfirming(null);
    if (fileId) await removeParkedClip(athleteId, fileId);
  };

  return (
    <>
      <ul data-parked-clips="" className="m-0 flex list-none flex-col gap-3 p-0">
        {parked.map((clip) => {
          const facts = labelFor(clip.setId, clip.startedAt);
          const status = clipStatus({ entry: clip, consent: "open", now: 0 });
          return (
            <li
              key={clip.fileId}
              data-parked-clip={clip.fileId}
              className="flex flex-col gap-2 rounded-card border border-border bg-surface p-3"
            >
              <span className="min-w-0 truncate text-ui font-semibold text-foreground">{clipRowText(facts)}</span>
              <ClipStatusLine status={status} showHint={false} />
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" className="min-h-11" onClick={() => void tryAgain(clip.fileId)}>
                  Try again
                </Button>
                <Button variant="danger" size="sm" className="min-h-11" onClick={() => setConfirming(clip.fileId)}>
                  Remove from phone
                </Button>
              </div>
              {offline.has(clip.fileId) ? (
                <p role="status" className="m-0 text-ui text-muted">
                  No signal. Try again when you&apos;re back online.
                </p>
              ) : null}
              <p className="m-0 text-caption text-muted">{PARKED_CAPTION}</p>
            </li>
          );
        })}
      </ul>

      {confirm.shown ? (
        <Dialog
          labelledBy={heading}
          onClose={() => setConfirming(null)}
          size="sm"
          feel="athlete"
          leaving={confirm.leaving}
          onExited={confirm.exited}
        >
          <h2 id={heading} className="m-0 text-title font-semibold">
            Remove from your phone?
          </h2>
          <p className="mt-2 mb-0 text-body text-muted">Your coach never got it. This can&apos;t be undone.</p>
          <div className="mt-6 flex flex-col gap-2">
            <Button variant="danger" size="lg" block onClick={() => void remove()} data-confirm="remove">
              Remove
            </Button>
            <Button variant="ghost" size="lg" block onClick={() => setConfirming(null)} data-confirm="keep">
              Keep it
            </Button>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
