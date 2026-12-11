"use client";

import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldLabel, TextField } from "@/components/ui/input";
import { SelfReportedBadge } from "./self-reported-badge";
import { cn } from "@/lib/cn";
import {
  askableLifts,
  existingLines,
  readStats,
  STATS_COPY,
  type ExistingLine,
  type LiftSlot,
  type StatsDraft,
  type StatsField,
} from "@/lib/onboarding/stats";
import { loadStatsContext, saveStats, type StatsContext } from "@/lib/onboarding/stats-store";
import { sexLabel, SEX_OPTIONS, unitLabel, type Sex } from "@/lib/profile/profile";
import { removeReferenceMax } from "@/lib/strength/reference-max-store";
import { loadLabel, type UnitPreference } from "@/lib/units";

/**
 * The best-lifts, sex and bodyweight step (docs/onboarding.md).
 *
 * One form, two homes: the /welcome step for a new athlete, and /me/stats for
 * anyone who skipped it or predates it. `variant` changes the words on the two
 * buttons and nothing else.
 *
 * Everything is optional. A blank field is skipped, "Skip this step" writes
 * nothing, and a save that partly fails says so calmly and lets the athlete
 * carry on: nothing here may stand between someone and the app.
 *
 * What it asks is decided by what is already stored. A lift that has a max row
 * from anyone is shown read-only, proven figure first and the athlete's own
 * word beneath it with its marker; it is never asked again, so a coach's
 * number cannot be shadowed. Sex is skipped if it is set. Bodyweight is asked
 * only while the health consent is held, and says why when it is not.
 */

export type StatsOutcome = "saved" | "skipped" | "failed";

type State =
  | { status: "loading" }
  | { status: "ready"; context: StatsContext }
  | { status: "failed" };

export interface StatsFormProps {
  userId: string;
  variant: "welcome" | "me";
  /** The athlete leaves the step. "failed" means it could not load, so nothing was asked. */
  onFinish: (outcome: StatsOutcome) => void;
}

const FIELD_NAMES: Record<StatsField, string> = {
  squat: "squat",
  "bench press": "bench press",
  deadlift: "deadlift",
  sex: "sex",
  bodyweight: "bodyweight",
};

export function StatsForm({ userId, variant, onFinish }: StatsFormProps) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void loadStatsContext(userId).then(
      (context) => {
        if (!cancelled) setState({ status: "ready", context });
      },
      () => {
        if (!cancelled) setState({ status: "failed" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [userId, version]);

  if (state.status === "loading") {
    return <div className="min-h-40" aria-busy="true" />;
  }

  if (state.status === "failed") {
    return (
      <div className="flex flex-1 flex-col gap-6">
        <h1 className="m-0 text-display font-semibold">{STATS_COPY.title}</h1>
        <p role="status" className="m-0 text-body text-muted">
          {STATS_COPY.loadFailed}
        </p>
        <Button size="xl" block variant="secondary" className="mt-auto" onClick={() => onFinish("failed")}>
          Continue
        </Button>
      </div>
    );
  }

  return (
    <Ready
      key={version}
      userId={userId}
      variant={variant}
      context={state.context}
      onFinish={onFinish}
      onChanged={() => setVersion((v) => v + 1)}
    />
  );
}

function Ready({
  userId,
  variant,
  context,
  onFinish,
  onChanged,
}: StatsFormProps & { context: StatsContext; onChanged: () => void }) {
  const { profile, slots, health, latestWeightKg } = context;
  const [unit, setUnit] = useState<UnitPreference>(profile.units);
  const [lifts, setLifts] = useState<Partial<Record<LiftSlot["lift"], string>>>({});
  const [sex, setSex] = useState<Sex | null>(null);
  const [bodyweight, setBodyweight] = useState("");
  const [errors, setErrors] = useState<Partial<Record<StatsField, string>>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // After a save that partly failed the primary button becomes Continue.
  const [settled, setSettled] = useState(false);

  const asked = askableLifts(slots);
  const askSex = profile.sex === null;
  const askBodyweight = health === "open" && latestWeightKg === null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (settled) {
      // Some of it saved and some did not, and the notice has been read. "Saved"
      // would say more than is true, so this leaves the step as a skip does.
      onFinish("skipped");
      return;
    }
    const draft: StatsDraft = { unit, lifts, sex, bodyweight };
    const read = readStats(draft, {
      lifts: asked.map((slot) => slot.lift),
      sex: askSex,
      bodyweight: askBodyweight,
    });
    if (!read.ok) {
      setErrors(read.errors);
      return;
    }
    setErrors({});

    const { plan } = read;
    if (plan.maxes.length === 0 && plan.sex === null && plan.bodyweight === null) {
      // Nothing typed or chosen is the same as skipping.
      onFinish("skipped");
      return;
    }

    setBusy(true);
    const outcome = await saveStats(userId, plan, slots);
    setBusy(false);
    if (outcome.failed.length === 0) {
      onFinish("saved");
      return;
    }
    setNotice(`Couldn’t save your ${list(outcome.failed.map((f) => FIELD_NAMES[f]))}. You can add ${
      outcome.failed.length === 1 ? "it" : "them"
    } later on Me.`);
    setSettled(true);
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-1 flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="m-0 text-display font-semibold">{STATS_COPY.title}</h1>
        <p className="m-0 text-body text-muted">{STATS_COPY.intro}</p>
      </div>

      <UnitToggle unit={unit} onChange={setUnit} />

      {slots.length > 0 ? (
        <section aria-labelledby="stats-lifts" className="flex flex-col gap-3">
          <h2 id="stats-lifts" className="m-0 text-ui font-semibold text-muted">
            {STATS_COPY.liftsHeading}
          </h2>
          {slots.map((slot) =>
            slot.hasRow ? (
              <ExistingLift
                key={slot.lift}
                slot={slot}
                unit={unit}
                onRemoved={variant === "me" ? onChanged : undefined}
              />
            ) : (
              <LiftField
                key={slot.lift}
                slot={slot}
                unit={unit}
                value={lifts[slot.lift] ?? ""}
                error={errors[slot.lift]}
                onChange={(value) => setLifts((current) => ({ ...current, [slot.lift]: value }))}
              />
            ),
          )}
          {asked.length > 0 ? (
            <p className="m-0 text-ui text-muted-2">
              {STATS_COPY.reportedNote}. {STATS_COPY.reportedHelp}
            </p>
          ) : null}
        </section>
      ) : null}

      <section aria-labelledby="stats-sex" className="flex flex-col gap-2">
        <h2 id="stats-sex" className="m-0 text-ui font-semibold text-muted">
          {STATS_COPY.sexHeading}
        </h2>
        {askSex ? (
          <>
            <div className="flex gap-2" role="group" aria-label={STATS_COPY.sexHeading}>
              {SEX_OPTIONS.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={sex === option}
                  onClick={() => setSex(sex === option ? null : option)}
                  className={cn(
                    "h-12 flex-1 rounded-control border px-3 text-body",
                    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line",
                    sex === option
                      ? "border-accent-line bg-accent-fill font-semibold text-on-accent"
                      : "border-border text-muted",
                  )}
                >
                  {sexLabel(option)}
                </button>
              ))}
            </div>
            <p className="m-0 text-ui text-muted-2">{STATS_COPY.sexReason}</p>
          </>
        ) : (
          <p className="m-0 text-body">{sexLabel(profile.sex)}</p>
        )}
      </section>

      <section aria-labelledby="stats-bodyweight" className="flex flex-col gap-2">
        <h2 id="stats-bodyweight" className="m-0 text-ui font-semibold text-muted">
          {STATS_COPY.bodyweightHeading}
        </h2>
        {health === "open" ? (
          latestWeightKg !== null ? (
            <p className="m-0 text-body tabular-nums">{loadLabel(latestWeightKg, unit)}</p>
          ) : (
            <BodyweightField
              unit={unit}
              value={bodyweight}
              error={errors.bodyweight}
              onChange={setBodyweight}
            />
          )
        ) : (
          <p className="m-0 text-ui text-muted">
            {health === "closed" ? STATS_COPY.bodyweightOff : STATS_COPY.bodyweightUnknown}
          </p>
        )}
      </section>

      {notice ? (
        <p role="alert" className="m-0 text-ui text-foreground">
          {notice}
        </p>
      ) : null}

      <div className="mt-auto flex flex-col gap-3">
        <Button type="submit" size="xl" block disabled={busy}>
          {busy ? "Saving…" : settled ? "Continue" : variant === "welcome" ? STATS_COPY.save : "Save"}
        </Button>
        {settled ? null : (
          <Button size="xl" block variant="secondary" disabled={busy} onClick={() => onFinish("skipped")}>
            {variant === "welcome" ? STATS_COPY.skip : STATS_COPY.card.dismiss}
          </Button>
        )}
      </div>
    </form>
  );
}

const list = (items: string[]): string =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

function UnitToggle({ unit, onChange }: { unit: UnitPreference; onChange: (unit: UnitPreference) => void }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-ui text-muted">Type your weights in</span>
      <div className="flex gap-1.5" role="group" aria-label="Unit">
        {(["kg", "lb"] as const).map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={unit === option}
            aria-label={unitLabel(option)}
            onClick={() => onChange(option)}
            className={cn(
              "h-9 min-w-14 rounded-chip border px-3 text-ui",
              "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line",
              unit === option
                ? "border-accent-line bg-accent-fill font-semibold text-on-accent"
                : "border-border text-muted",
            )}
          >
            {option}
          </button>
        ))}
      </div>
    </div>
  );
}

function LiftField({
  slot,
  unit,
  value,
  error,
  onChange,
}: {
  slot: LiftSlot;
  unit: UnitPreference;
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid grid-cols-[1fr_8.5rem] items-center gap-3">
        <FieldLabel htmlFor={id}>{slot.label}</FieldLabel>
        <TextField
          id={id}
          inputMode="decimal"
          autoComplete="off"
          placeholder={unit}
          value={value}
          invalid={Boolean(error)}
          aria-label={`${slot.label}, ${unit}`}
          onChange={(event) => onChange(event.target.value)}
          className="text-right tabular-nums"
        />
      </div>
      {error ? (
        <p role="alert" className="m-0 text-ui text-foreground">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function BodyweightField({
  unit,
  value,
  error,
  onChange,
}: {
  unit: UnitPreference;
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid grid-cols-[1fr_8.5rem] items-center gap-3">
        <FieldLabel htmlFor={id}>Today</FieldLabel>
        <TextField
          id={id}
          inputMode="decimal"
          autoComplete="off"
          placeholder={unit}
          value={value}
          invalid={Boolean(error)}
          aria-label={`Bodyweight, ${unit}`}
          onChange={(event) => onChange(event.target.value)}
          className="text-right tabular-nums"
        />
      </div>
      {error ? (
        <p role="alert" className="m-0 text-ui text-foreground">
          {error}
        </p>
      ) : null}
    </div>
  );
}

const LINE_LABEL: Record<Exclude<ExistingLine["kind"], "set" | "reported">, string> = {
  tested: "tested",
  training: "training max",
};

/**
 * A lift that already has a max row, read-only: the proven figure first, then
 * the coach's training max, then the athlete's own word with its marker. The
 * marker is the point: a number nobody has proven must never read as one.
 */
function ExistingLift({
  slot,
  unit,
  onRemoved,
}: {
  slot: LiftSlot;
  unit: UnitPreference;
  /** Offered only on a number the athlete reported themselves, to fix a typo. */
  onRemoved?: () => void;
}) {
  const lines = existingLines(slot);
  const [removing, setRemoving] = useState(false);

  const remove = async () => {
    if (!slot.reported?.entryId) return;
    setRemoving(true);
    try {
      await removeReferenceMax(slot.reported.entryId);
    } catch {
      // Nothing changed; the number is still shown and the button is back.
    }
    setRemoving(false);
    onRemoved?.();
  };

  return (
    <div className="flex flex-col gap-1" aria-label={`${slot.label}, already set`}>
      <span className="font-mono text-label text-muted-2 uppercase">{slot.label}</span>
      {lines.map((line) =>
        line.kind === "set" ? (
          <span key="set" className="text-body text-muted">
            Already set
          </span>
        ) : line.kind === "reported" ? (
          <span key="reported" className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="text-body tabular-nums">{loadLabel(line.valueKg, unit)}</span>
            <SelfReportedBadge />
            <span className="text-ui text-muted">{STATS_COPY.reportedNote}</span>
            {onRemoved && slot.reported?.entryId ? (
              <button
                type="button"
                disabled={removing}
                onClick={() => void remove()}
                aria-label={`Remove my reported ${slot.label}`}
                className="text-ui text-muted underline disabled:text-muted-2"
              >
                {removing ? "Removing…" : "Remove"}
              </button>
            ) : null}
          </span>
        ) : (
          <span key={line.kind} className="flex items-baseline gap-2">
            <span className="text-body tabular-nums">{loadLabel(line.valueKg, unit)}</span>
            <span className="text-ui text-muted">{LINE_LABEL[line.kind]}</span>
          </span>
        ),
      )}
    </div>
  );
}
