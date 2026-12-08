"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { holds, needsRequired } from "@/lib/legal/consent";
import {
  finishHealthSync,
  healthSyncRecentlyClean,
  heldRowsRemain,
  isHealthSyncPending,
  knownConsents,
  readMyConsents,
  subscribeConsents,
} from "@/lib/legal/consent-store";
import { replayParkedHealth } from "@/appwrite/documents/browser-writer";
import { TermsStep } from "./terms-step";

/**
 * The re-consent screen for an existing account (docs/consent.md): shown once
 * when the signed-in user has no current-version terms, privacy and 18+ rows,
 * which after the flag goes on is every account that predates it, and after a
 * version bump is everyone who agreed to the old wording.
 *
 * Mounted by the athlete and coach layouts, beside the page rather than
 * instead of it, through a lazy import guarded by NEXT_PUBLIC_CONSENT_FLOW.
 * That placement is what keeps the rules Joey set:
 *
 * - Never while offline. It shows only when the browser says it is online and
 *   the read of the user's own rows succeeded. Going offline with it showing
 *   takes it away, so a set can still be logged; coming back online asks.
 * - Never breaks a cold start or a push-tap deep link. The page underneath is
 *   the one that was asked for, already mounted, with its state; accepting
 *   closes this and leaves the person exactly there. Nothing navigates.
 * - Never in front of sign-in, /welcome or the legal pages: none of those are
 *   inside either layout.
 *
 * A failed read fails open (no screen) and is tried again on the next
 * `online` event or app open. Blocking an athlete's log because the consent
 * table could not be read is the wrong trade for a screen they will see on
 * the next good connection anyway.
 */

const subscribeOnline = (notify: () => void) => {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
};
const isOnline = () => navigator.onLine !== false;

export default function ConsentGate({ userId }: { userId: string }) {
  const online = useSyncExternalStore(subscribeOnline, isOnline, () => false);
  const state = useSyncExternalStore(
    subscribeConsents,
    () => knownConsents(userId),
    () => null,
  );
  useEffect(() => {
    if (!online || state) return;
    // Fail open: nothing is shown, and the next `online` event (which re-runs
    // this) or the next app open asks again.
    void readMyConsents(userId).catch(() => {});
  }, [online, state, userId]);

  // B1 (docs/health-consent-gate.md), once per page load, silent, and only
  // ever in the direction the consent table says:
  //   - not held: stored bodyweight, notes or video from before the gate (or a
  //     withdrawal that did not finish) are taken out of the coach's view;
  //   - held: a restore that did not finish (a time budget, a timeout) is
  //     finished, then notes parked on this device are written.
  const reconciled = useRef(false);
  const heldNow = state ? holds(state, "health") : null;
  const healthRowId = state?.health?.id ?? "";
  useEffect(() => {
    if (!online || heldNow === null || reconciled.current) return;
    reconciled.current = true;
    void (async () => {
      if (!heldNow) {
        // Not more than once a day per device while nothing has changed: the
        // sync scans every row and every health bucket, which is wasted on an
        // athlete with nothing held (docs/health-consent-gate.md, "Cost").
        const signature = healthRowId || "none";
        if (!healthSyncRecentlyClean(userId, signature)) await finishHealthSync(10, userId, signature);
        return;
      }
      if (isHealthSyncPending(userId) || (await heldRowsRemain(userId))) await finishHealthSync(10, userId);
      await replayParkedHealth(userId);
    })().catch(() => {});
  }, [online, heldNow, healthRowId, userId]);

  const blocking = online && state !== null && needsRequired(state);
  if (!blocking) return null;
  return <GateDialog userId={userId} />;
}

/**
 * A full-screen native dialog, opened modal so the page behind goes inert and
 * focus stays inside -- the same reasoning as components/ui/dialog.tsx. Escape
 * does not close it: the only ways out are accepting, or going offline.
 */
function GateDialog({ userId }: { userId: string }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    // jsdom has no showModal; the attribute is the same dialog, just not modal.
    if (typeof element.showModal === "function") {
      if (!element.open) element.showModal();
    } else {
      element.setAttribute("open", "");
    }
    return () => {
      if (typeof element.close === "function" && element.open) element.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-modal="true"
      onCancel={(event) => event.preventDefault()}
      className="pt-safe-8 fixed inset-0 m-0 hidden h-dvh max-h-none w-screen max-w-none flex-col bg-background px-6 pb-8 text-foreground open:flex backdrop:bg-background"
    >
      {/* Accepting writes the rows and updates the store, which re-renders the
          gate above without this screen. */}
      <TermsStep userId={userId} source="reconsent" onAccepted={() => {}} />
    </dialog>
  );
}
