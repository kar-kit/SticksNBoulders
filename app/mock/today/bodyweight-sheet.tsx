"use client";

import { useEffect, useRef, useState } from "react";
import { BottomSheet } from "@/components/mock/shell/bottom-sheet";
import { PRESS } from "@/components/mock/shell/press";
import { Button } from "@/components/ui/button";

/**
 * Bodyweight quick-log. Opens with an empty, focused numeric field (the last
 * weigh-in is the placeholder, never a prefilled value, so yesterday's number
 * is not logged on autopilot). Save is the last thing in the sheet, so it sits
 * directly above the keyboard; Cancel is in the header; a tap on the scrim closes.
 */
export function BodyweightSheet({
  lastKg,
  onSave,
  onClose,
}: {
  lastKg: number;
  onSave: (kg: number) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const kg = Number.parseFloat(value.replace(",", "."));
  const valid = Number.isFinite(kg) && kg >= 30 && kg <= 300;
  const rounded = Math.round(kg * 10) / 10;

  useEffect(() => {
    input.current?.focus();
  }, []);

  return (
    <BottomSheet label="Log bodyweight" onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) onSave(rounded);
        }}
      >
        <div className="flex items-center justify-between">
          <h2 className="m-0 text-heading font-semibold">Bodyweight</h2>
          <button
            type="button"
            onClick={onClose}
            className={`${PRESS} -mr-3 flex h-11 items-center rounded-control px-3 text-body font-medium text-muted`}
          >
            Cancel
          </button>
        </div>

        <label className="flex flex-col gap-2">
          <span className="sr-only">Today&apos;s bodyweight in kilograms</span>
          <div className="flex h-14 items-center rounded-control border border-border bg-background px-4 focus-within:border-accent-line">
            <input
              ref={input}
              autoFocus
              inputMode="decimal"
              enterKeyHint="done"
              type="text"
              autoComplete="off"
              placeholder={`${lastKg} last time`}
              value={value}
              onChange={(e) => setValue(e.target.value.replace(/[^0-9.,]/g, ""))}
              className="h-full min-w-0 flex-1 bg-transparent text-value font-semibold tabular-nums text-foreground outline-none placeholder:text-base placeholder:font-normal placeholder:text-muted-2"
            />
            <span className="text-body text-muted">kg</span>
          </div>
          <span className="min-h-[18px] text-caption text-muted-2" role="status">
            {value && !valid ? "Enter a weight between 30 and 300 kg." : "Weighed in this morning? Type it and save."}
          </span>
        </label>

        <Button type="submit" size="xl" block disabled={!valid}>
          Save
        </Button>
      </form>
    </BottomSheet>
  );
}
