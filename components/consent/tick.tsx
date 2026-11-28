"use client";

import { useId, type ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * One consent tick: a real checkbox inside its label, so the whole row is the
 * tap target (well over 44pt tall, like the welcome screen's choices) and the
 * label is the checkbox's accessible name. Never pre-ticked by a caller:
 * UK GDPR consent has to be an action, and a box that starts ticked is not one.
 *
 * Links inside the label open on their own; tapping one does not tick the box
 * (an interactive descendant takes the activation, per the HTML spec).
 */
export function Tick({
  checked,
  onChange,
  hint,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  hint?: string;
  children: ReactNode;
}) {
  // Named by the sentence and described by the hint, so a screen reader reads
  // "I am 18 or over, checkbox" and then the reason, not one long run-on name.
  const labelId = useId();
  const hintId = useId();
  return (
    <label
      className={cn(
        "flex min-h-14 items-start gap-3 rounded-control border bg-surface px-4 py-3.5",
        "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-line",
        checked ? "border-accent-line" : "border-border",
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        aria-labelledby={labelId}
        aria-describedby={hint ? hintId : undefined}
        className="mt-0.5 h-6 w-6 shrink-0 accent-accent-fill"
      />
      <span className="flex flex-col gap-1">
        <span id={labelId} className="text-body">
          {children}
        </span>
        {hint ? (
          <span id={hintId} className="text-ui text-muted">
            {hint}
          </span>
        ) : null}
      </span>
    </label>
  );
}
