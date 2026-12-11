"use client";

import { Suspense } from "react";
import { MockTabBar } from "./mock-tab-bar";

/**
 * The mock's athlete shell: the real one's frame (safe area, 16px gutters, a
 * pinned viewport where only <main> scrolls, a bottom tab bar), minus the
 * session, providers and screen transitions. On a wide screen the app sits in
 * a phone-width column so it reads as a phone app, as the real one does.
 */
export function MockShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-background">
      <div className="athlete-motion mx-auto flex h-dvh w-full max-w-[430px] flex-col overflow-hidden bg-background min-[431px]:border-x min-[431px]:border-border">
        <div className="pt-safe flex-none" />
        <main className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4">{children}</main>
        <Suspense fallback={<div className="pb-safe-nav h-[62px] flex-none border-t border-border bg-surface" />}>
          <MockTabBar />
        </Suspense>
      </div>
    </div>
  );
}
