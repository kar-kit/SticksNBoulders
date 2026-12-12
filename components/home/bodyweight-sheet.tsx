"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ModalSheet } from "@/components/logging/modal-sheet";
import { Button } from "@/components/ui/button";
import {
  dayKey,
  weightRejectionMessage,
  type BodyweightEntry,
} from "@/lib/bodyweight/bodyweight";
import { logBodyweight } from "@/lib/bodyweight/store";
import { isClosed, useHealthConsent } from "@/lib/legal/health-gate-client";
import { HEALTH_GATE_COPY } from "@/lib/legal/health-gate-copy";
import { loadNumber, unitName, type UnitPreference } from "@/lib/units";
import { useKeyboardInset } from "./use-keyboard-inset";

/**
 * The consent flow's flag, written out so the bundler folds it at build time
 * (docs/consent.md), exactly as the Bodyweight screen does.
 */
const GATE_ON = process.env.NEXT_PUBLIC_CONSENT_FLOW === "on";

/**
 * Bodyweight quick-log, from the Home tile. Opens with an empty, focused numeric
 * field (the last weigh-in is the placeholder, never a prefilled value, so
 * yesterday's number is not logged on autopilot). Save is the last thing in the
 * sheet, so it sits directly above the keyboard (the foot pads by the keyboard's
 * height, see useKeyboardInset); Cancel is in the header; a tap on the scrim closes.
 *
 * It saves through `logBodyweight`, the Bodyweight screen's own write, and
 * respects the health consent gate the same way: with health information off
 * there is no field, only the explanation the Bodyweight screen gives.
 */
export function BodyweightSheet({
  open,
  athleteId,
  unit,
  lastKg,
  onClose,
  onSaved,
}: {
  open: boolean;
  athleteId: string;
  unit: UnitPreference;
  /** The newest weigh-in, in kilos, for the placeholder. */
  lastKg: number | null;
  onClose: () => void;
  onSaved: (entry: BodyweightEntry) => void;
}) {
  return (
    <ModalSheet label="Log bodyweight" onDismiss={onClose}>
      {open ? <SheetBody athleteId={athleteId} unit={unit} lastKg={lastKg} onClose={onClose} onSaved={onSaved} /> : null}
    </ModalSheet>
  );
}

function SheetBody({
  athleteId,
  unit,
  lastKg,
  onClose,
  onSaved,
}: {
  athleteId: string;
  unit: UnitPreference;
  lastKg: number | null;
  onClose: () => void;
  onSaved: (entry: BodyweightEntry) => void;
}) {
  const health = useHealthConsent();
  const keyboard = useKeyboardInset();
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const closed = GATE_ON && isClosed(health);

  useEffect(() => {
    input.current?.focus();
  }, [closed]);

  const submit = async () => {
    const typed = Number(value.trim().replace(",", "."));
    if (value.trim() === "" || saving) return;
    setSaving(true);
    try {
      const outcome = await logBodyweight(athleteId, typed, dayKey(), unit);
      if (!outcome.ok) {
        setError(
          outcome.reason === "failed" || (outcome.reason === "consent" && !GATE_ON)
            ? "That didn't save. Your number is still here, try again."
            : outcome.reason === "consent"
              ? HEALTH_GATE_COPY.bodyweight.withdrawn
              : weightRejectionMessage(outcome, unit),
        );
        return;
      }
      onSaved(outcome.entry);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-3 px-4 pt-3 pb-4"
      style={keyboard > 0 ? { paddingBottom: keyboard + 16 } : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="mx-auto h-1 w-10 flex-none rounded-full bg-border" aria-hidden />
      <div className="flex items-center justify-between">
        <h2 className="m-0 text-heading font-semibold">Bodyweight</h2>
        <button
          type="button"
          onClick={onClose}
          className="athlete:tap -mr-3 flex h-11 items-center rounded-control px-3 text-body font-medium text-muted active:bg-surface-2"
        >
          Cancel
        </button>
      </div>

      {closed ? (
        <div role="status" data-health-gate="bodyweight" className="flex flex-col gap-2 rounded-control border border-border px-3 py-2.5">
          <p className="m-0 text-body">Bodyweight is off</p>
          <p className="m-0 text-ui text-muted">{HEALTH_GATE_COPY.bodyweight[health.reason]}</p>
          <Link href="/me" className="inline-flex min-h-[44px] items-center text-ui underline underline-offset-2">
            Open Me
          </Link>
        </div>
      ) : (
        <>
          <label className="flex flex-col gap-2">
            <span className="sr-only">Today&apos;s bodyweight in {unitName(unit)}</span>
            <div className="flex h-14 items-center rounded-control border border-border bg-background px-4 focus-within:border-accent-line">
              <input
                ref={(el) => {
                  input.current = el;
                  // The attribute, not React's autoFocus (which calls focus() on mount): showModal
                  // runs after this and moves focus to the first focusable unless it finds this.
                  el?.setAttribute("autofocus", "");
                }}
                inputMode="decimal"
                enterKeyHint="done"
                type="text"
                autoComplete="off"
                placeholder={lastKg === null ? "" : `${loadNumber(lastKg, unit)} last time`}
                value={value}
                aria-invalid={error ? true : undefined}
                onChange={(e) => {
                  setValue(e.target.value.replace(/[^0-9.,]/g, ""));
                  setError(null);
                }}
                className="h-full min-w-0 flex-1 bg-transparent text-value font-semibold tabular-nums text-foreground outline-none placeholder:text-base placeholder:font-normal placeholder:text-muted-2"
              />
              <span className="text-body text-muted">{unit}</span>
            </div>
            <span className="min-h-[18px] text-caption text-muted-2" role="status">
              {error ?? "Weighed in this morning? Type it and save."}
            </span>
          </label>

          <Button type="submit" size="xl" block disabled={saving || value.trim() === ""}>
            Save
          </Button>
        </>
      )}
    </form>
  );
}
