"use client";

import { useId } from "react";
import { cn } from "@/lib/cn";
import { formatNumber } from "@/lib/logging/prefill";

/**
 * The load cell. Displays or edits one number that an athlete reads at arm's
 * length, breathing hard, in bad light.
 *
 * Two jobs, hence two modes. In `display` it is a bare tabular figure with no
 * chrome, so a column of logged sets reads as a column of numbers. In `edit` it
 * is a 48px box with its own border, tall enough to hit without looking.
 *
 * It never opens a keyboard. Tapping it raises the number pad, which is why
 * this renders a button rather than an <input>.
 */

export type LoadCellSize = "warmup" | "logged" | "active";
export type LoadCellAlign = "left" | "center";

const SIZES: Record<LoadCellSize, string> = {
  // Warm-ups are quieter: smaller, lighter, muted. They are context, not work.
  warmup: "text-value-sm font-medium text-muted",
  logged: "text-value-lg font-semibold text-foreground",
  active: "text-value-lg font-semibold text-foreground",
};

export interface LoadCellProps {
  value: number | null;
  size?: LoadCellSize;
  align?: LoadCellAlign;
  /** Renders the bordered 48px box and makes the cell tappable. */
  editable?: boolean;
  /** Shown when value is null. "RPE" on the RPE cell, "—" on a warm-up. */
  placeholder?: string;
  /** Accent border, for the cell the number pad is currently editing. */
  focused?: boolean;
  onPress?: () => void;
  label: string;
  /**
   * A word that sits on the cell's top border, for a value the athlete did not
   * type ("Suggested"). Editable cells only. It is the cell's accessible
   * description, so a screen reader hears it without the name changing.
   */
  marker?: string;
  /**
   * What the coach prescribed for this cell, shown while `value` is null: a
   * dashed, accent-tinted number that reads as something to aim at, not as
   * something entered. It is display only. It is never `value`, so nothing
   * downstream can mistake it for what the athlete logged; the moment a value
   * exists it is the cell's own and this is ignored. Editable cells only.
   */
  target?: number | null;
  /**
   * How the value reads, when it is not a plain number: a cardio row's time
   * as "20:30" (F23). Plain `formatNumber` when absent.
   */
  format?: (value: number) => string;
  className?: string;
}

export function LoadCell({
  value,
  size = "logged",
  align = "left",
  editable = false,
  placeholder = "—",
  focused = false,
  onPress,
  label,
  marker,
  target = null,
  format = formatNumber,
  className,
}: LoadCellProps) {
  const markerId = useId();
  const targetId = useId();
  const empty = value === null;
  const aiming = empty && editable && target !== null;
  const text = empty ? (aiming ? format(target) : placeholder) : format(value);

  const content = cn(
    // The target keeps the size of a value but not its colour: the accent
    // fill, the token cleared for text on the tinted surface (see
    // lib/design/logger-target-contrast.test.ts).
    aiming ? SIZES[size].replace("text-foreground", "text-accent-fill") : SIZES[size],
    // An empty cell's placeholder is a label, not a value: drop it to mono and
    // mute it so it never reads as a logged number.
    empty && !aiming && "font-mono text-meta font-medium tracking-[0.06em] text-muted-2",
    align === "center" ? "justify-center" : "justify-start",
  );

  if (!editable) {
    return (
      <span aria-label={label} className={cn("flex items-center", content, className)}>
        {text}
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={onPress}
      aria-label={label}
      // The target is the cell's description, not its name: the name stays
      // "Set 1 RPE" whether or not the coach prescribed one.
      aria-describedby={marker ? markerId : aiming ? targetId : undefined}
      data-target={aiming ? "" : undefined}
      className={cn(
        // `tap`: the cell gives under the thumb (scale 0.97) and the fill
        // steps to surface-2 while held, so a tap that opens the pad is seen.
        "tap relative flex h-12 items-center rounded-chip border active:bg-surface-2",
        // A target is a dashed outline over a faint accent wash: a different
        // thing from the solid box an entered number sits in.
        aiming ? "border-dashed bg-[color-mix(in_srgb,var(--accent-fill)_8%,var(--surface))]" : "bg-surface",
        align === "left" ? "px-2.5" : "px-1",
        focused ? "border-accent-line" : aiming ? "border-muted-2" : "border-border",
        "focus-visible:border-accent-line focus-visible:outline-none",
        content,
        className,
      )}
    >
      {text}
      {aiming ? (
        <span id={targetId} className="sr-only">
          Prescribed {text}, not logged
        </span>
      ) : null}
      {marker ? (
        // A filled chip, not an outline: the fill token is the one cleared for
        // small text (5.68:1 with --on-accent). It straddles the border so the
        // number keeps the cell to itself, and ignores taps so the whole cell
        // still opens the pad.
        <span
          id={markerId}
          className="pointer-events-none absolute -top-[7px] left-2 rounded-hairline bg-accent-fill px-1 py-0.5 font-mono text-label font-semibold uppercase text-on-accent"
        >
          {marker}
        </span>
      ) : null}
    </button>
  );
}
