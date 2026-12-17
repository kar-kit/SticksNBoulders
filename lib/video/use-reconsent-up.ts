"use client";

import { useEffect, useState } from "react";

/**
 * Whether the re-consent screen (components/consent/consent-gate.tsx) is, or is
 * about to be, in front of the athlete. The waiting popup and the removal
 * notice hold back while it is: one question at a time on app open, and the
 * consent screen goes first (Video Upload UI Proposal, principle 8).
 *
 * The gate shows when the browser is online and the athlete's own consent rows
 * have been read and the required ones (Terms, Privacy, 18+) are missing or
 * out of date. Until that read has answered it is unknown, and unknown holds,
 * so a prompt cannot open under a screen that is about to appear. A read that
 * fails fails open, as the gate does. Offline the gate shows nothing, so
 * nothing holds.
 *
 * Known gap: after the Terms are accepted, the gate may stay up on its optional
 * health step; that step is the gate's own state and is not visible from here,
 * so a prompt can open over it. It needs an account with out-of-date Terms, a
 * health question never answered, and a parked clip, all at once.
 *
 * Behind the consent flag, written inline as docs/consent.md requires, so a
 * flag-off build folds this to `false` and never follows the imports: no
 * consent chunk, and not one read of the consents table.
 *
 * `enabled` is false when there is nothing to show, so an athlete with no
 * parked or removed clip causes no consent read from here.
 */
export const useReconsentUp: (userId: string, enabled: boolean) => boolean =
  process.env.NEXT_PUBLIC_CONSENT_FLOW === "on"
    ? function useGatedReconsentUp(userId: string, enabled: boolean): boolean {
        const [up, setUp] = useState(true);

        useEffect(() => {
          if (!enabled || !userId) return;
          let cancelled = false;
          let unsubscribe = () => {};
          let evaluate = () => {};
          const online = () => navigator.onLine !== false;
          void Promise.all([import("@/lib/legal/consent-store"), import("@/lib/legal/consent")]).then(
            ([store, { needsRequired }]) => {
              if (cancelled) return;
              evaluate = () => {
                if (cancelled) return;
                const state = store.knownConsents(userId);
                if (!online()) setUp(false);
                else if (state) setUp(needsRequired(state));
                else {
                  setUp(true);
                  void store.readMyConsents(userId).then(
                    () => evaluate(),
                    () => !cancelled && setUp(false),
                  );
                }
              };
              unsubscribe = store.subscribeConsents(evaluate);
              window.addEventListener("online", evaluate);
              window.addEventListener("offline", evaluate);
              evaluate();
            },
          );
          return () => {
            cancelled = true;
            unsubscribe();
            window.removeEventListener("online", evaluate);
            window.removeEventListener("offline", evaluate);
          };
        }, [userId, enabled]);

        return enabled && up;
      }
    : function useNoReconsent(): boolean {
        return false;
      };
