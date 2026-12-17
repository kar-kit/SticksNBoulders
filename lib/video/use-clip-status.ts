"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useHealthConsent } from "@/lib/legal/health-gate-client";
import { pendingUploads, subscribePendingUploads } from "./pending-store";
import { liveUploadsSnapshot, serverLiveUploads, subscribeLiveUploads, type LiveUpload } from "./live-uploads";
import { SLOW_AFTER_MS, type ClipStatusInput } from "./clip-status";

/**
 * The browser's side of clip-status: the live inputs the pure function takes.
 */

/** The fields of a pending entry the screens use. The blob stays in the store. */
export interface PendingClip {
  fileId: string;
  setId: string;
  startedAt: number;
  attempts: number;
  /** Set once the app has stopped retrying it by itself (park.ts). */
  parkedAt?: number;
}

/**
 * This athlete's clips in the pending store, live. Null until the first read
 * (and when storage is unreadable). Re-read after every write the store
 * reports, so a count never goes stale while the screen is open.
 */
export function usePendingClips(athleteId: string): PendingClip[] | null {
  const [clips, setClips] = useState<PendingClip[] | null>(null);

  useEffect(() => {
    if (!athleteId) return;
    let cancelled = false;
    // A slow read must not overwrite a newer one.
    let latest = 0;
    const read = () => {
      const mine = ++latest;
      void pendingUploads()
        .then((all) => {
          if (cancelled || mine !== latest) return;
          setClips(
            all
              .filter((entry) => entry.athleteId === athleteId)
              .map(({ fileId, setId, startedAt, attempts, parkedAt }) => ({
                fileId,
                setId,
                startedAt,
                attempts,
                ...(parkedAt !== undefined && { parkedAt }),
              })),
          );
        })
        .catch(() => {});
    };
    read();
    const unsubscribe = subscribePendingUploads(read);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [athleteId]);

  return athleteId ? clips : null;
}

/** Uploads running in this tab, by set id. */
export function useLiveUploads(): ReadonlyMap<string, LiveUpload> {
  return useSyncExternalStore(subscribeLiveUploads, liveUploadsSnapshot, serverLiveUploads);
}

/** The consent, in the words `clipStatus` takes. */
export function useClipConsent(): ClipStatusInput["consent"] {
  const health = useHealthConsent();
  return health.status === "closed" ? health.reason : "open";
}

/**
 * A clock that ticks only when the slow rule could change an answer: at the
 * moment the next live upload turns slow. Returns the time to hand to
 * `clipStatus`. Nothing running means no timer at all.
 */
export function useSlowClock(movedAts: readonly number[]): number {
  const [now, setNow] = useState(() => Date.now());
  const upcoming = movedAts.map((movedAt) => movedAt + SLOW_AFTER_MS).filter((at) => at > now);
  const next = upcoming.length > 0 ? Math.min(...upcoming) : null;

  useEffect(() => {
    if (next === null) return;
    const timer = setTimeout(() => setNow(Math.max(Date.now(), next)), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next]);

  // A percent that moved since the last tick brings `now` forward with it, so
  // an upload that began after the clock last ran is not compared with a stale time.
  const newest = movedAts.length > 0 ? Math.max(...movedAts) : 0;
  return Math.max(now, newest);
}
