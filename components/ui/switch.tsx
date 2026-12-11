import type { InputHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

/**
 * The on/off switch.
 *
 * Still a real checkbox with `role="switch"` underneath, laid invisibly over
 * the drawn track, so labels, keyboard, form behaviour and every test that
 * finds a switch by role keep working. What changed is the drawing: a 46x28
 * track, and a knob that moves with `translate` (transform only, 150ms
 * ease-out), inside a 60x44 hit area. The pressed knob stretches a little
 * toward the side it is about to travel to.
 *
 * Shared, so every motion class is behind `athlete:`; outside the athlete shell
 * and under reduced motion the knob simply jumps.
 */
export type SwitchProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "role" | "onChange" | "checked"> & {
  checked: boolean;
  onChange: () => void;
};

export function Switch({ checked, onChange, disabled, className, ...rest }: SwitchProps) {
  return (
    <span className={cn("relative -my-2 -mr-2 flex h-11 w-[60px] flex-none items-center justify-center", className)}>
      <input
        {...rest}
        type="checkbox"
        role="switch"
        aria-checked={checked}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        // Over the whole 60x44 area, invisible, and first in the focus order.
        className="peer absolute inset-0 m-0 size-full cursor-pointer appearance-none rounded-full opacity-0 disabled:cursor-default"
      />
      <span
        aria-hidden
        className={cn(
          "relative block h-[28px] w-[46px] rounded-full border",
          "athlete:transition-[background-color,border-color,filter] athlete:duration-150 athlete:ease-out",
          "peer-active:brightness-90 peer-active:*:scale-x-[1.25] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent-line",
          checked ? "border-accent-fill bg-accent-fill" : "border-border bg-surface-2",
          disabled && "opacity-60",
        )}
      >
        <span
          className={cn(
            "absolute left-[3px] top-[3px] size-5 rounded-full",
            "athlete:transition-[translate,scale,background-color] athlete:duration-150 athlete:ease-out",
            checked ? "origin-right translate-x-[18px] bg-on-accent" : "origin-left translate-x-0 bg-muted",
          )}
        />
      </span>
    </span>
  );
}
