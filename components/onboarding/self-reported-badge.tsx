import { cn } from "@/lib/cn";
import { STATS_COPY } from "@/lib/onboarding/stats";

/**
 * The marker on a max nobody has proven in the app: the athlete's own word
 * from onboarding. Shown wherever such a number appears, to the athlete and to
 * a coach alike, so it can never read as a tested one (docs/reference-maxes.md).
 */
export function SelfReportedBadge({ className }: { className?: string }) {
  return (
    <span
      title={STATS_COPY.badgeTitle}
      className={cn(
        "inline-flex items-center rounded-chip border border-border px-1.5 text-caption text-muted",
        className,
      )}
    >
      {STATS_COPY.badge}
    </span>
  );
}
