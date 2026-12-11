"use client";

import { useEffect } from "react";

/**
 * Scrolls the element named by the URL fragment into view once the screen is
 * on, for fragments the browser cannot resolve itself: this app renders its
 * screens on the client after the session resolves, so the element is not in
 * the document when the browser looks for it.
 *
 * Used by Notifications for `#email`, the anchor every email footer reaches
 * through /me/email. Sections above the target load in later (the push block
 * appears once the browser has said what it can do) and move it down, so the
 * alignment is repeated a few times unless the person has already scrolled or
 * touched the screen. Instant, never smooth: nothing here needs motion.
 */
const REALIGN_AFTER_MS = [120, 400, 900];

export function useScrollToHash(): void {
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.replace(/^#/, ""));
    if (!id) return;

    let active = true;
    const align = () => {
      if (active) document.getElementById(id)?.scrollIntoView({ block: "start" });
    };
    const stop = () => {
      active = false;
    };

    align();
    const timers = REALIGN_AFTER_MS.map((ms) => window.setTimeout(align, ms));
    const events = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
    for (const name of events) window.addEventListener(name, stop, { once: true, passive: true });

    return () => {
      active = false;
      for (const timer of timers) window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, stop);
    };
  }, []);
}
