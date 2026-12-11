"use client";

import { TabBar } from "@/components/ui/tab-bar";
import { useRequireSession } from "@/lib/auth/session-context";
import { useKeyboardGapGuard } from "@/lib/ui/keyboard-gap";
import { ScreenTransition } from "./screen-transition";

/**
 * The athlete shell. A phone app that happens to open on a laptop.
 *
 * Content scrolls between a fixed safe area and the tab bar; the tab bar itself
 * never scrolls away, because a thumb reaching for it mid-set should not have
 * to find it first.
 *
 * The chrome renders immediately, before the session resolves. Resolving it
 * costs an Appwrite round trip -- 300ms on a slow connection -- and gating the
 * whole shell on that meant the app painted nothing at all in the meantime: no
 * first contentful paint, just a dark rectangle. Since almost every load of a
 * training logger is a signed-in one, showing the shell first and filling it in
 * is the honest trade. A signed-out visitor sees the chrome for one frame
 * before being redirected.
 */
export function AthleteShell({ children }: { children: React.ReactNode }) {
  const state = useRequireSession();
  // The pinned shell below gives the document nowhere to scroll, but iOS
  // scrolls it anyway to clear the keyboard and can leave it there, a blank
  // keyboard-sized band under the tab bar (F24, lib/ui/keyboard-gap.ts).
  useKeyboardGapGuard();

  return (
    // h-dvh, not min-h-dvh: a min-height lets a long screen grow the document,
    // and then the body scrolls instead of <main>. On an iPhone that pushed
    // the tab bar below the fold and slid the header up under the translucent
    // status bar. Pinned to the viewport, only <main> scrolls.
    // `athlete-motion` turns on the `athlete:` variant and the reduced-motion
    // floor for everything inside (globals.css, docs/athlete-motion.md).
    <div className="athlete-motion flex h-dvh flex-col overflow-hidden bg-background">
      {/* The one safe-area inset for every athlete screen. Screens pad with
          pt-8, not pt-safe-8, or the notch is counted twice. */}
      <div className="pt-safe flex-none" />
      {/* The Coach mode chip is not here any more: Home and Me render
          components/shell/coach-mode-chip.tsx in their own header rows, so it
          scrolls with the content instead of sitting pinned above it. */}
      {/* 16px side gutters, per 00 Conventions. min-h-0 lets the scroll
          container actually scroll instead of growing the page. */}
      {/*
        A flex column, so a screen can put its primary action in the thumb zone
        with mt-auto. min-h-full on the child does not work here: main's height
        comes from flex rather than being a definite value, so a percentage
        min-height resolves to nothing and the button rides up under the text.
      */}
      {/* Slides or crossfades <main> on a route change (docs/athlete-motion.md). */}
      <ScreenTransition>
        <main
          className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4"
          aria-busy={state.status === "loading"}
        >
          {state.status === "signed-in" ? children : null}
        </main>
      </ScreenTransition>
      <TabBar />
    </div>
  );
}
