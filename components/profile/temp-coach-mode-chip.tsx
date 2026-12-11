"use client";

import Link from "next/link";
import { COACH_HOME } from "@/lib/auth/destinations";
import { canCoach } from "@/lib/auth/mode";
import { useSession } from "@/lib/auth/session-context";

/**
 * TEMPORARY. A local stand-in for B1's shared `components/shell/coach-mode-chip.tsx`
 * (UI build brief 2026-12-11). Delete this file and import B1's component
 * in me-panel.tsx once B1 lands; the markup mirrors what the brief asks of it:
 * a 44px chip with the clipboard icon, shown only to someone who coaches.
 */
export function TempCoachModeChip() {
  const { state } = useSession();
  if (state.status !== "signed-in" || !canCoach(state.prefs, state.coach.isCoach)) return null;
  return (
    <Link
      href={COACH_HOME}
      className="athlete:tap flex h-11 flex-none items-center gap-2 rounded-chip border border-border px-3 text-ui text-muted active:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
    >
      <svg
        aria-hidden
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="4" y="3.5" width="12" height="14" rx="1.8" />
        <path d="M7.5 3.5V2.8a.8.8 0 0 1 .8-.8h3.4a.8.8 0 0 1 .8.8v.7M7 8.5h6M7 11.5h6M7 14.5h3.5" />
      </svg>
      Coach mode
    </Link>
  );
}
