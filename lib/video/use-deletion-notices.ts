"use client";

import { useEffect, useState } from "react";
import { pendingDeletionNotices, type DeletionNotice } from "./deletion-notices";
import { subscribePendingUploads } from "./pending-store";

/**
 * This athlete's removal notices they have not acknowledged, oldest first.
 * Null until the first read.
 *
 * The notices database raises no events of its own. A clip is deleted by the
 * cap right after its notice is written, and that delete is a write to the
 * pending store, which does report (`subscribePendingUploads`), so a notice
 * that lands while the app is open is read on that signal. A notice written on
 * a previous app open is read on mount.
 */
export function useDeletionNotices(athleteId: string): { notices: DeletionNotice[] | null; reload: () => void } {
  const [notices, setNotices] = useState<DeletionNotice[] | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!athleteId) return;
    let cancelled = false;
    let latest = 0;
    const read = () => {
      const mine = ++latest;
      void pendingDeletionNotices(athleteId)
        .then((found) => {
          if (!cancelled && mine === latest) setNotices(found);
        })
        .catch(() => {});
    };
    read();
    const stop = subscribePendingUploads(read);
    return () => {
      cancelled = true;
      stop();
    };
  }, [athleteId, tick]);

  return { notices: athleteId ? notices : null, reload: () => setTick((count) => count + 1) };
}
