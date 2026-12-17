import { PendingDot } from "@/components/ui/sync-mark";
import { cn } from "@/lib/cn";
import type { ClipStatus, ClipStatusKind } from "@/lib/video/clip-status";

/**
 * Prints what `clipStatus` says, in the one style (14 px, muted). Every screen
 * that shows a clip's status uses this, so the words and the look cannot drift.
 *
 * `beneathLabel`: the control above already shows `status.label` (the camera:
 * "Sending 37%"), so a line equal to it is not repeated and only what adds
 * something is shown ("Keep SNB open.").
 */

interface Presentation {
  /** The quiet dot: a clip that is on the phone and not obviously moving. */
  dot: boolean;
  /** Read out when it changes. A moving percent is not: the bar says it. */
  live: boolean;
}

/**
 * Exhaustive on purpose. A new kind fails to compile here until someone has
 * decided how it looks and whether a screen reader hears it.
 */
function present(kind: ClipStatusKind): Presentation {
  switch (kind) {
    case "idle":
      return { dot: false, live: false };
    case "sending":
      return { dot: false, live: false };
    case "slow":
      return { dot: true, live: true };
    case "waiting":
      return { dot: true, live: true };
    case "parked":
      return { dot: true, live: true };
    case "held":
      return { dot: true, live: true };
    case "consent-off":
      return { dot: false, live: true };
    default: {
      const unhandled: never = kind;
      throw new Error(`clip status kind has no presentation: ${String(unhandled)}`);
    }
  }
}

export interface ClipStatusLineProps {
  status: ClipStatus;
  /** Put in front of the text, on the same line: "1 clip:". */
  prefix?: string;
  beneathLabel?: boolean;
  /** Leave out the second, quieter line. Default: shown. */
  showHint?: boolean;
  className?: string;
}

export function ClipStatusLine({ status, prefix, beneathLabel = false, showHint = true, className }: ClipStatusLineProps) {
  const { dot, live } = present(status.kind);
  const showText = !(beneathLabel && status.text === status.label);
  const lines = [showText ? status.text : null, showHint ? (status.hint ?? null) : null].filter((line): line is string => line !== null);
  if (lines.length === 0) return null;

  return (
    <p
      role={live ? "status" : undefined}
      data-clip-status={status.kind}
      className={cn("m-0 flex items-center gap-2 text-ui text-muted", className)}
    >
      {dot ? (
        <span aria-hidden="true" className="flex-none">
          <PendingDot label={status.text} />
        </span>
      ) : null}
      <span>
        {prefix ? <>{prefix} </> : null}
        {lines.map((line, index) => (
          <span key={line} className={index === 0 ? undefined : "block"}>
            {line}
          </span>
        ))}
      </span>
    </p>
  );
}
