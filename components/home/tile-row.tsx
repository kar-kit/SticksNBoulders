import Link from "next/link";
import { cn } from "@/lib/cn";
import { FeedbackIcon, ProgramIcon, ScaleIcon } from "./home-icons";

const TILE =
  "athlete:tap flex h-[111px] flex-col items-center justify-center gap-1 rounded-card border border-border bg-surface p-2 text-center active:bg-surface-2";
const TILE_LABEL = "flex h-9 items-center text-ui font-semibold leading-tight";

/**
 * One row of equal-width shortcuts, one to three of them: My program (only with
 * a coach), Coach feedback (only with a coach, or while there is unread from
 * one), and the Bodyweight quick-log. Absent rather than greyed out, as before.
 */
export function TileRow({
  showProgram,
  showFeedback,
  unread,
  unreadLabel,
  weightLabel,
  onLogWeight,
}: {
  showProgram: boolean;
  showFeedback: boolean;
  unread: number;
  /** "3 new". */
  unreadLabel: string;
  /** The last weigh-in, "82.4 kg", or "Log today" when there is none. */
  weightLabel: string;
  onLogWeight: () => void;
}) {
  const count = (showProgram ? 1 : 0) + (showFeedback ? 1 : 0) + 1;
  return (
    <div className={cn("grid gap-3")} style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}>
      {showProgram ? (
        <Link href="/today/program" className={TILE}>
          <ProgramIcon width={24} height={24} className="text-accent-fill" />
          <span className={TILE_LABEL}>My program</span>
          <span className="text-caption text-muted-2">View</span>
        </Link>
      ) : null}
      {showFeedback ? (
        <Link href="/today/feedback" className={TILE}>
          <FeedbackIcon width={24} height={24} className="text-accent-fill" />
          <span className={TILE_LABEL}>Coach feedback</span>
          {unread > 0 ? (
            <span className="flex items-center gap-1.5 text-caption font-semibold text-accent-fill">
              <span aria-hidden className="size-2 rounded-full bg-accent-fill" />
              {unreadLabel}
            </span>
          ) : (
            <span className="text-caption text-muted-2">Nothing new</span>
          )}
        </Link>
      ) : null}
      <button type="button" onClick={onLogWeight} className={TILE}>
        <ScaleIcon width={24} height={24} className="text-accent-fill" />
        <span className={TILE_LABEL}>Bodyweight</span>
        <span className="text-ui font-semibold tabular-nums">{weightLabel}</span>
      </button>
    </div>
  );
}
