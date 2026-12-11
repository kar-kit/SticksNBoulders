"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { UserAvatar } from "@/components/profile/user-avatar";
import { useSession } from "@/lib/auth/session-context";
import { cn } from "@/lib/cn";
import { useFeedbackBadge } from "@/lib/review/feedback-context";
import { HistoryIcon, HomeIcon, LogIcon } from "./icons";

/**
 * Four tabs, no more. Bodyweight, Lift Detail, My Program and Coach Feedback
 * are reached from inside these four. A fifth tab means something else is wrong.
 *
 * Coach Feedback lives under Home, so Home carries its unread dot -- the one
 * badge in the athlete app, because a coach's comment is the one thing here
 * that goes stale if it waits. Home is still the route `/today`.
 *
 * Every tab has the same 28px icon slot and a 6px gap to its 11px label. The
 * Me tab fills the slot with the account's own picture (initials until it
 * loads) instead of a glyph.
 */
const TABS = [
  { href: "/today", label: "Home", Icon: HomeIcon },
  { href: "/log", label: "Log", Icon: LogIcon },
  { href: "/history", label: "History", Icon: HistoryIcon },
  { href: "/me", label: "Me", Icon: null },
] as const;

export function TabBar() {
  const pathname = usePathname();
  const { unread } = useFeedbackBadge();
  const { state } = useSession();
  const user = state.status === "signed-in" ? state.user : null;

  return (
    <nav
      aria-label="Main"
      // Its own view-transition group, so a screen transition never slides or
      // fades the tab bar with the page (docs/athlete-motion.md).
      className="pb-safe-nav grid flex-none grid-cols-4 border-t border-border bg-surface [view-transition-name:athlete-tabbar]"
    >
      {TABS.map(({ href, label, Icon }) => {
        // Sub-routes keep their parent tab lit: /log/squat is still Log.
        const active = pathname === href || pathname.startsWith(`${href}/`);
        const badged = href === "/today" && unread > 0;
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              // 62px tall, not content-height. This is the athlete's thumb nav:
              // a 35px target that happens to contain a 20px icon is a miss
              // waiting to happen. 62 + 14 bottom padding matches the canvas's
              // 76px nav, plus whatever the home indicator needs.
              "athlete:tap-tint flex h-[62px] flex-col items-center justify-center gap-1.5",
              active ? "text-accent-fill" : "text-muted-2",
            )}
          >
            <span className="relative flex size-7 flex-none items-center justify-center">
              {Icon ? (
                <Icon />
              ) : (
                // A circle, not the Avatar's chip square. The ring is a
                // box-shadow, so it takes no room: 2px of it sits well inside
                // the 6px gap above the label.
                // aria-hidden: the picture's alt is the person's name, and the
                // tab's own name is "Me".
                <span aria-hidden className="flex">
                  <UserAvatar
                    userId={user?.id ?? null}
                    name={user?.name ?? "Me"}
                    size={28}
                    className={cn("rounded-full", active && "ring-2 ring-accent-fill")}
                  />
                </span>
              )}
              {badged ? (
                <span
                  data-testid="feedback-dot"
                  aria-hidden
                  className="absolute -right-1 -top-0.5 size-2 rounded-full bg-accent-fill"
                />
              ) : null}
            </span>
            <span className={cn("text-meta leading-none tracking-normal", active ? "font-semibold" : "font-medium")}>
              {label}
            </span>
            {badged ? <span className="sr-only">, new coach feedback</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}
