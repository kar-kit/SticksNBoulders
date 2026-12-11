"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ClipboardIcon } from "./mock-icons";
import { MockTabBar } from "./mock-tab-bar";

/**
 * The mock's athlete shell: the real one's frame (safe area, 16px gutters, a
 * pinned viewport where only <main> scrolls, a bottom tab bar), minus the
 * session, providers and screen transitions. On a wide screen the app sits in
 * a phone-width column so it reads as a phone app, as the real one does.
 */
export function MockShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  // Same rule as the real shell: the chip belongs to the home screen only.
  const showCoachChip = pathname === "/mock/today";

  return (
    <div className="bg-background">
      <div className="athlete-motion mx-auto flex h-dvh w-full max-w-[430px] flex-col overflow-hidden bg-background min-[431px]:border-x min-[431px]:border-border">
        <div className="pt-safe flex-none" />
        {showCoachChip ? (
          <div className="flex flex-none justify-end px-4 pt-2">
            <Link
              href="/mock/coach-mode"
              className="athlete:tap flex h-[44px] items-center gap-2 rounded-chip border border-border px-3 text-ui text-muted"
            >
              <ClipboardIcon width={16} height={16} />
              Coach mode
            </Link>
          </div>
        ) : null}
        <main className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4">{children}</main>
        <MockTabBar />
      </div>
    </div>
  );
}
