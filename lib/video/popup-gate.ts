/**
 * When the waiting popup must hold back (Video Upload UI Proposal, 3b).
 *
 * The popup is one question asked on app open. It must not cover a set being
 * logged, a modal the athlete has to answer first, or a screen that has not
 * finished loading. Pure, so each rule is a plain test. A held popup is not
 * "Later": it has not been shown, so it stays eligible and is not marked as
 * shown.
 */

/**
 * A live session older than this is treated as forgotten, not in progress.
 * Mirrors active-session-cache.ts ("nobody trains for twelve hours"):
 * `pickActiveSession` has no age limit, so without this a session never
 * finished would hold the popup for good.
 */
export const SESSION_HOLD_MS = 12 * 60 * 60 * 1000;

export interface PopupGateInput {
  /** Video is on for this athlete. Held clips cannot be sent, so there is nothing to offer. */
  consentOpen: boolean;
  /** The removal notice has a turn first: one question at a time on open. */
  noticePending: boolean;
  /** The re-consent screen is up or about to be: it goes before anything else (use-reconsent-up.ts). */
  reconsentUp?: boolean;
  /** The training state. `loading` holds; `failed` goes on what is there. */
  trainingStatus: "loading" | "ready" | "failed";
  /** When the live session started (epoch ms), or null with none running. */
  activeStartedAt: number | null;
  /** The current route, or null where it cannot be read (tests): then only the session holds. */
  pathname: string | null;
  now: number;
}

/** True while the popup must wait. */
export function popupHeld(input: PopupGateInput): boolean {
  if (!input.consentOpen || input.noticePending || input.reconsentUp) return true;
  if (input.trainingStatus === "loading") return true;
  // After Finish the logger stays up on the summary until Done, with the
  // session already finished: the route covers that, so the popup never lands
  // over the PR summary.
  if (input.pathname !== null && (input.pathname === "/log" || input.pathname.startsWith("/log/"))) return true;
  if (input.activeStartedAt !== null && input.now - input.activeStartedAt < SESSION_HOLD_MS) return true;
  return false;
}
