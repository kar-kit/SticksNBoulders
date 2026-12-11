import Link from "next/link";
import { cn } from "@/lib/cn";

/**
 * The one back button for athlete sub-screens: a 44x44 target with an arrow,
 * a label for assistive tech, and the athlete's press state.
 *
 * A link, not a router.push button, so it works without script, can be
 * long-pressed, and the screen transition sees an ordinary navigation. It sits
 * in a header row beside the title; the negative margin pulls the arrow's
 * optical edge back to the page gutter while the hit area stays 44px.
 *
 * Shared, so its motion is behind `athlete:` (components/ui/coach-gate.test.tsx).
 */
export function BackButton({
  href = "/me",
  label = "Back to Me",
  className,
}: {
  href?: string;
  label?: string;
  className?: string;
}) {
  return (
    <Link
      href={href}
      aria-label={label}
      className={cn(
        "athlete:tap -ml-3 flex size-11 flex-none items-center justify-center rounded-full text-muted",
        "active:bg-surface-2 active:text-foreground",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line",
        className,
      )}
    >
      <svg
        aria-hidden
        width="20"
        height="20"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M16 10H4M9 4.5 3.5 10 9 15.5" />
      </svg>
    </Link>
  );
}
