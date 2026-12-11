"use client";

import { BottomSheet } from "@/components/mock/shell/bottom-sheet";
import { HOME_STATES, HOME_STATE_INFO, type HomeState } from "@/components/mock/shell/home-state";
import { PRESS } from "@/components/mock/shell/press";
import { cn } from "@/lib/cn";

/** Mock-only: switch Home between the states the real build has to handle. */
export function PreviewStatesSheet({
  current,
  onPick,
  onClose,
}: {
  current: HomeState;
  onPick: (state: HomeState) => void;
  onClose: () => void;
}) {
  return (
    <BottomSheet label="Mock-up: preview states" onClose={onClose}>
      <div className="flex items-center justify-between">
        <h2 className="m-0 text-heading font-semibold">Preview states</h2>
        <button
          type="button"
          onClick={onClose}
          className={`${PRESS} -mr-3 flex h-11 items-center rounded-control px-3 text-body font-medium text-muted`}
        >
          Done
        </button>
      </div>
      <p className="m-0 pb-2 text-ui text-muted">Mock-up only. Pick how Home looks; the link keeps ?state= so you can share it.</p>
      <ul role="radiogroup" aria-label="Home state" className="m-0 flex list-none flex-col gap-1 p-0">
        {HOME_STATES.map((s) => {
          const on = s === current;
          return (
            <li key={s}>
              <button
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => onPick(s)}
                className={cn(
                  PRESS,
                  "flex min-h-[52px] w-full items-center gap-3 rounded-control border px-3 py-2 text-left",
                  on ? "border-accent-line bg-surface-2" : "border-transparent",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "flex size-5 flex-none items-center justify-center rounded-full border",
                    on ? "border-accent-fill" : "border-muted-2",
                  )}
                >
                  {on ? <span className="size-2.5 rounded-full bg-accent-fill" /> : null}
                </span>
                <span className="flex flex-col">
                  <span className="text-body font-semibold">{HOME_STATE_INFO[s].label}</span>
                  <span className="text-caption text-muted-2">{HOME_STATE_INFO[s].note}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </BottomSheet>
  );
}
