"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { landingFor } from "@/lib/auth/mode";
import { recallUser } from "@/lib/auth/remembered-user";
import { useSession } from "@/lib/auth/session-context";

/**
 * The root has two audiences. A stranger on the web gets the public page and
 * is left alone. Everyone who has an account, or who opened the installed app,
 * gets sent where they belong and never sees the page.
 *
 * The routing rules, including the migration for accounts that predate the
 * first-run question, are `landingFor` in lib/auth/mode.ts. This component only
 * decides whether to apply them and how to hide the page meanwhile.
 */

const STANDALONE = 1;
const REMEMBERED = 2;

const noSubscription = () => () => {};

/**
 * What this device says about itself, as a bit set so the snapshot is a stable
 * primitive. The server snapshot is 0, so the public page is what gets served
 * and what hydrates; the real value is read straight after.
 */
function deviceHints(): number {
  const nav = navigator as Navigator & { standalone?: boolean };
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches === true || nav.standalone === true;
  return (standalone ? STANDALONE : 0) | (recallUser() ? REMEMBERED : 0);
}

export function RootGate() {
  const router = useRouter();
  const { state, recordMode } = useSession();
  // Adopting a mode changes the session, which re-runs this effect. One
  // decision per visit to the root is the decision.
  const decided = useRef(false);
  const hints = useSyncExternalStore(noSubscription, deviceHints, () => 0);
  const installed = (hints & STANDALONE) !== 0;

  useEffect(() => {
    if (state.status === "loading" || decided.current) return;
    // Signed out in a browser tab: that is a visitor, and the page is for them.
    // Signed out in the installed app: that is an athlete, and they need the form.
    if (state.status === "signed-out" && !installed) return;
    decided.current = true;
    const signedIn = state.status === "signed-in";
    const landing = landingFor({
      signedIn,
      mode: signedIn ? state.prefs.mode : null,
      hasLinks: signedIn && state.coach.isCoach,
      offline: signedIn && state.offline,
    });
    // Saved on the way past, never awaited: a coach from before the question
    // existed should reach their roster at the same speed as before.
    if (landing.adopt) void recordMode(landing.adopt);
    router.replace(landing.to);
  }, [state, installed, router, recordMode]);

  // Cover the page for anyone who is about to be redirected, so a returning
  // coach does not watch a sales page flash by on the way to their roster.
  // A stale remembered session that turns out signed out in a tab uncovers it.
  const covering = hints !== 0 && (state.status !== "signed-out" || installed);
  if (!covering) return null;
  return <div className="fixed inset-0 z-50 bg-background" aria-busy="true" />;
}
