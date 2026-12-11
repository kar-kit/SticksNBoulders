"use client";

import Link from "next/link";
import { ClipboardIcon } from "@/components/ui/icons";
import { COACH_HOME } from "@/lib/auth/destinations";
import { canCoach } from "@/lib/auth/mode";
import { useSession } from "@/lib/auth/session-context";
import { cn } from "@/lib/cn";

/**
 * The way back to the roster, for anyone who coaches.
 *
 * Rendered by the page, in its own header row (Home's date row, Me's title
 * row), not by the shell: it scrolls away with the content instead of sitting
 * pinned above it. It gates itself, so a page just drops it in: it renders
 * nothing for an athlete who has never coached, and nothing until the session
 * has resolved. A coach with no athletes yet still sees it, because they
 * would otherwise have to type the URL to reach the invite code.
 *
 * Keep it off /log and the other mid-set screens.
 *
 * 44px tall: the athlete's thumb target floor. `athlete:tap` gives the press
 * (docs/athlete-motion.md); the tint is the colour answer under reduced motion.
 */
export function CoachModeChip({ className }: { className?: string }) {
  const { state } = useSession();
  if (state.status !== "signed-in" || !canCoach(state.prefs, state.coach.isCoach)) return null;
  return (
    <Link
      href={COACH_HOME}
      className={cn(
        "athlete:tap flex h-11 flex-none items-center gap-2 rounded-chip border border-border px-3 text-ui text-muted active:bg-surface",
        className,
      )}
    >
      <ClipboardIcon width={16} height={16} />
      Coach mode
    </Link>
  );
}
