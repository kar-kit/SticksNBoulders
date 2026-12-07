"use client";

import { useEffect, useState } from "react";
import { useSession } from "@/lib/auth/session-context";
import { browserAppwrite } from "@/appwrite/browser-client";
import { posterIdFor } from "@/appwrite/documents/poster";
import { proxyIdFor } from "@/appwrite/documents/proxy";
import type { ConsentState } from "./consent";
import type { HealthGateStatus } from "./health-gate";

/**
 * The browser's side of the health-consent gate (docs/health-consent-gate.md).
 *
 * Everything here is a convenience over the server's enforcement: it keeps an
 * athlete from typing a note that will not be kept, and says why. A client
 * that skips it is caught by the validate-row Function and, for what is
 * already stored, by the withdrawal sync.
 *
 * Inert while NEXT_PUBLIC_CONSENT_FLOW is off. The condition is written out
 * inline in every function, not behind a helper, so the bundler folds it at
 * build time and, with the flag unset, the dynamic imports below are never
 * followed: no new chunk, and each function is the constant it returns.
 */

/** How long a read of the consent rows is trusted before a write asks again. */
const FRESH_MS = 60_000;
const lastRead = new Map<string, number>();

/**
 * Whether health data may be written now. True with the flag off. Reads the
 * athlete's own consent rows (at most once a minute), so a withdrawal made on
 * another device takes effect on this one within the minute. Throws when the
 * rows cannot be read, which the offline queue treats as "try again later".
 */
export async function healthHeldFor(userId: string): Promise<boolean> {
  // The import sits inside the branch, not after an early return, so that
  // with the flag unset the bundler removes it and builds no chunk for it.
  if (process.env.NEXT_PUBLIC_CONSENT_FLOW === "on") {
    const [{ readMyConsents }, { healthAllowed }] = await Promise.all([import("./consent-store"), import("./health-gate")]);
    const stale = Date.now() - (lastRead.get(userId) ?? 0) > FRESH_MS;
    const state = await readMyConsents(userId, { fresh: stale });
    if (stale) lastRead.set(userId, Date.now());
    return healthAllowed(state);
  }
  return true;
}

/** For tests. */
export function resetHealthGateClient(): void {
  lastRead.clear();
}

/**
 * Calls `onClosed` the moment the consent stops being held on this device
 * (the athlete turned it off on Me while an upload ran). Returns the stop
 * function. A no-op with the flag off.
 */
export function watchHealthClosed(userId: string, onClosed: () => void): () => void {
  let stop = () => {};
  let stopped = false;
  if (process.env.NEXT_PUBLIC_CONSENT_FLOW === "on") {
    void Promise.all([import("./consent-store"), import("./health-gate")]).then(([{ knownConsents, subscribeConsents }, { healthAllowed }]) => {
      if (stopped) return;
      stop = subscribeConsents(() => {
        const state = knownConsents(userId);
        if (state && !healthAllowed(state)) onClosed();
      });
    });
  }
  return () => {
    stopped = true;
    stop();
  };
}

/**
 * Deletes a partly or fully uploaded clip that must not stay on the server,
 * with its poster and its proxy (their ids are derived from the clip's), using
 * the athlete's own session: all three are stamped so the athlete may delete
 * them. Best effort per file: a file that is not there is fine, and the
 * validate-row Function, the withdrawal sync's unattached-files pass and the
 * orphan sweep are behind it.
 */
export async function discardClipFile(fileId: string): Promise<void> {
  const { storage } = browserAppwrite();
  const posterId = posterIdFor(fileId);
  const proxyId = proxyIdFor(fileId);
  const ids: Array<[string, string]> = [
    ["set_videos", fileId],
    ...(posterId ? ([["set_video_posters", posterId]] as Array<[string, string]>) : []),
    ...(proxyId ? ([["set_video_proxies", proxyId]] as Array<[string, string]>) : []),
  ];
  for (const [bucketId, id] of ids) {
    try {
      await storage.deleteFile({ bucketId, fileId: id });
    } catch {
      // Not there, or offline: nothing more to do from here.
    }
  }
}

export type HealthUi = { status: "open" | "unknown" } | { status: "closed"; reason: Exclude<HealthGateStatus, "open"> };

const OPEN: HealthUi = { status: "open" };

/** The flag-off hook: always open, no state, no effects. */
function useOpenHealthConsent(): HealthUi {
  return OPEN;
}

/**
 * Whether the three health features are open for the signed-in athlete.
 * "unknown" (not read yet, or offline) behaves as open. With the flag off it
 * is the constant `open`.
 */
export const useHealthConsent: () => HealthUi =
  process.env.NEXT_PUBLIC_CONSENT_FLOW === "on"
    ? // Written inline in the live branch, not as a function declared above, so
      // that with the flag unset the bundler never analyses the dynamic imports
      // in it and builds no chunk for them.
      function useGatedHealthConsent(): HealthUi {
  const { state: session } = useSession();
  const userId = session.status === "signed-in" ? session.user.id : null;
  const [ui, setUi] = useState<HealthUi>({ status: "unknown" });

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    let unsubscribe = () => {};
    let healthGateStatus: (state: ConsentState) => HealthGateStatus = () => "open";
    const apply = (state: ConsentState) => {
      if (cancelled) return;
      const status = healthGateStatus(state);
      setUi(status === "open" ? OPEN : { status: "closed", reason: status });
    };
    void Promise.all([import("./consent-store"), import("./health-gate")]).then(([{ knownConsents, readMyConsents, subscribeConsents }, gate]) => {
      if (cancelled) return;
      healthGateStatus = gate.healthGateStatus;
      unsubscribe = subscribeConsents(() => {
        const known = knownConsents(userId);
        if (known) apply(known);
      });
      // A read that fails (offline) leaves the state unknown, which is open:
      // the server enforces, and the next good read corrects the screen.
      void readMyConsents(userId).then(apply, () => {});
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [userId]);

  return ui;
      }
    : useOpenHealthConsent;

export const isClosed = (ui: HealthUi): ui is Extract<HealthUi, { status: "closed" }> => ui.status === "closed";
