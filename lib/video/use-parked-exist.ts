"use client";

import { useEffect, useState } from "react";
import { parkedUploads, subscribePendingUploads } from "./pending-store";

/**
 * Whether this athlete has any clip the app has stopped retrying. Reads the
 * pending store only: no context, no network. It lets the athlete shell mount
 * the waiting popup (which reads the exercise library and the training state)
 * only when there is something to say, so an athlete with nothing parked pays
 * for one small read, not a popup's worth of hooks.
 */
export function useParkedExist(athleteId: string): boolean {
  const [exist, setExist] = useState(false);

  useEffect(() => {
    if (!athleteId) return;
    let cancelled = false;
    let latest = 0;
    const read = () => {
      const mine = ++latest;
      void parkedUploads()
        .then((all) => {
          if (!cancelled && mine === latest) setExist(all.some((entry) => entry.athleteId === athleteId));
        })
        .catch(() => {});
    };
    read();
    const stop = subscribePendingUploads(read);
    return () => {
      cancelled = true;
      stop();
    };
  }, [athleteId]);

  return athleteId ? exist : false;
}
