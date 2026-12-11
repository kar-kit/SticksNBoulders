"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

/**
 * Bodyweight quick-log: a bottom sheet with a numeric field pre-filled with the
 * last weigh-in, so the first thing in the morning is open, type, Save.
 */
export function BodyweightSheet({
  lastKg,
  lastWhen,
  onSave,
  onClose,
}: {
  lastKg: number;
  lastWhen: string;
  onSave: (kg: number) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const kg = Number.parseFloat(value.replace(",", "."));
  const valid = Number.isFinite(kg) && kg >= 30 && kg <= 300;

  useEffect(() => {
    input.current?.focus();
  }, []);

  return (
    <div className="fixed inset-0 z-50">
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-black/60" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Log bodyweight"
        className="pb-safe absolute inset-x-0 bottom-0 mx-auto flex w-full max-w-[430px] flex-col gap-4 rounded-t-card border border-b-0 border-border bg-surface px-4 pt-4 pb-4"
      >
        <div className="mx-auto h-1 w-10 rounded-full bg-border" aria-hidden />
        <div className="flex flex-col gap-1">
          <h2 className="m-0 text-heading font-semibold">Bodyweight</h2>
          <p className="m-0 text-ui text-muted">
            Last weigh-in: {lastKg} kg, {lastWhen}
          </p>
        </div>
        <label className="flex flex-col gap-2">
          <span className="text-label uppercase text-muted-2 font-mono">Today, in kg</span>
          <div className="flex h-14 items-center rounded-control border border-border bg-background px-4 focus-within:border-accent-line">
            <input
              ref={input}
              inputMode="decimal"
              type="text"
              autoComplete="off"
              placeholder={String(lastKg)}
              value={value}
              onChange={(e) => setValue(e.target.value.replace(/[^0-9.,]/g, ""))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && valid) onSave(Math.round(kg * 10) / 10);
              }}
              className="h-full min-w-0 flex-1 bg-transparent text-value font-semibold tabular-nums text-foreground outline-none placeholder:text-muted-2"
            />
            <span className="text-body text-muted">kg</span>
          </div>
        </label>
        <div className="flex flex-col gap-2">
          <Button size="xl" block disabled={!valid} onClick={() => onSave(Math.round(kg * 10) / 10)}>
            Save
          </Button>
          <Button variant="ghost" block onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </div>
  );
}
