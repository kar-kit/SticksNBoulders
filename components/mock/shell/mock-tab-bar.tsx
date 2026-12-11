"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { cn } from "@/lib/cn";
import { LogIcon, HistoryIcon } from "@/components/ui/icons";
import { MOCK_USER, UNREAD_FEEDBACK } from "@/lib/mock/data";
import { HomeIcon } from "./mock-icons";
import { homeFlags, parseHomeState } from "./home-state";
import { PRESS } from "./press";
import { MockAvatar } from "./mock-avatar";

/**
 * The mock's tab bar: the real one's markup and sizes, four tabs. Home replaces
 * Today, and Me shows the athlete's profile picture instead of a glyph.
 */
const TABS = [
  { href: "/mock/today", label: "Home" },
  { href: "/mock/log", label: "Log" },
  { href: "/mock/history", label: "History" },
  { href: "/mock/me", label: "Me" },
] as const;

export function MockTabBar() {
  const pathname = usePathname();
  const unread = homeFlags(parseHomeState(useSearchParams().get("state")), UNREAD_FEEDBACK).unread;

  return (
    <nav aria-label="Main" className="pb-safe-nav grid flex-none grid-cols-4 border-t border-border bg-surface">
      {TABS.map(({ href, label }) => {
        const active = pathname === href || pathname.startsWith(`${href}/`);
        const badged = href === "/mock/today" && unread > 0;
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              PRESS,
              "flex h-[62px] flex-col items-center justify-center gap-[6px]",
              active ? "text-accent-fill" : "text-muted-2",
            )}
          >
            {/* 28px slot on every tab: the Me avatar plus its ring (3px out) clears the label, and the labels line up. */}
            <span className="relative flex h-7 items-center justify-center">
              {label === "Home" ? <HomeIcon /> : null}
              {label === "Log" ? <LogIcon /> : null}
              {label === "History" ? <HistoryIcon /> : null}
              {label === "Me" ? <MockAvatar initials={MOCK_USER.initials} size={28} ring={active} /> : null}
              {badged ? (
                <span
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
