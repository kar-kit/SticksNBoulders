"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { FieldLabel, TextField } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { PeopleIcon, RulerIcon, UserIcon } from "@/components/ui/settings-icons";
import { ContentRow, Group, IconTile, NavRow } from "./settings-list";
import { cn } from "@/lib/cn";
import {
  checkDisplayName,
  nameRejectionMessage,
  needsSex,
  sexLabel,
  SEX_OPTIONS,
  UNIT_OPTIONS,
  unitLabel,
  type Profile,
  type Sex,
  type Units,
} from "@/lib/profile/profile";
import { ensureMyProfile, saveProfile } from "@/lib/profile/profile-store";
import { useUnits } from "@/lib/profile/units-context";

/**
 * TRAINING, from the Profile & Settings blueprint.
 *
 * Three fields, and only one of them is interesting. The name is what a coach
 * sees in their rail -- until this ticket nothing ever wrote a profile row, so
 * that rail was blank for everyone. Units are a display preference; everything
 * is stored in kilograms regardless. Choosing one here moves every athlete
 * screen to it at once, through `UnitsProvider`.
 *
 * Sex is the one that matters, because DOTS has two coefficient sets and no
 * sensible default between them. The blueprint calls it required; the column is
 * nullable, so that an account created before this ticket can be given a
 * profile at all rather than refused one. The gap between those two is closed
 * here rather than in the schema: unset is shown as a question, not as a blank.
 *
 * Bodyweight is the blueprint's fourth row and belongs to Order 36.
 */

type State =
  | { status: "loading" }
  | { status: "ready"; profile: Profile }
  | { status: "failed" };

export function TrainingSettings({ children }: { children?: ReactNode }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { setUnit } = useUnits();

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setState({ status: "loading" });
      try {
        const profile = await ensureMyProfile();
        if (cancelled) return;
        setState(profile ? { status: "ready", profile } : { status: "failed" });
      } catch {
        if (!cancelled) setState({ status: "failed" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (state.status === "loading") {
    return (
      <div aria-busy="true" aria-label="Loading your profile" className="flex flex-col gap-2">
        <Skeleton className="h-2.5 w-16" />
        <div className="flex flex-col divide-y divide-border overflow-hidden rounded-control border border-border bg-surface">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex min-h-[52px] items-center gap-3 px-3.5 py-2">
              <Skeleton className="size-8 flex-none rounded-row" />
              <Skeleton className="h-4 flex-1" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (state.status === "failed") {
    return (
      <Group label="Training">
        <ContentRow>
          <p className="m-0 text-body text-muted">
            Couldn&rsquo;t load your profile. Your training is unaffected, try again later.
          </p>
        </ContentRow>
        {children}
      </Group>
    );
  }

  const { profile } = state;

  /** Optimistic: the row is small, and a settings screen that lags feels broken. */
  const apply = async (edit: Partial<Profile>) => {
    const next = { ...profile, ...edit };
    setState({ status: "ready", profile: next });
    if (edit.units) setUnit(edit.units);
    setSaving(true);
    try {
      await saveProfile(profile.userId, {
        displayName: edit.displayName,
        sex: edit.sex ?? undefined,
        units: edit.units,
      });
    } catch {
      // Put it back rather than leaving the screen claiming something the
      // server does not hold. A wrong sex here is a wrong DOTS score later.
      setState({ status: "ready", profile });
      if (edit.units) setUnit(profile.units);
    } finally {
      setSaving(false);
    }
  };

  const commitName = async () => {
    const checked = checkDisplayName(draftName);
    if (!checked.ok) {
      setNameError(nameRejectionMessage(checked));
      return;
    }
    setNameError(null);
    setEditingName(false);
    await apply({ displayName: checked.name });
  };

  return (
    <Group
      label="Training"
      note={
        <>
          This is what your coach sees. Units are display only: everything is stored in kilograms, so
          switching never changes a logged number.
          {needsSex(profile) ? (
            // Asked rather than assumed. The blueprint wants this at onboarding;
            // until that screen exists this is where it gets asked, and DOTS
            // renders nothing at all until it is answered.
            <>
              {" "}
              Sex is needed for DOTS: the coefficients differ, and there is no sensible default. Your
              bodyweight score stays hidden until you set it.
            </>
          ) : null}
        </>
      }
    >
      {editingName ? (
        <ContentRow icon={<UserIcon />}>
          <FieldLabel htmlFor="me-name">Name</FieldLabel>
          <TextField
            id="me-name"
            value={draftName}
            autoFocus
            maxLength={80}
            invalid={Boolean(nameError)}
            onChange={(event) => setDraftName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void commitName();
              if (event.key === "Escape") {
                setEditingName(false);
                setNameError(null);
              }
            }}
          />
          {nameError ? <p className="m-0 text-ui text-foreground">{nameError}</p> : null}
          <div className="flex gap-2">
            <Button onClick={() => void commitName()} disabled={saving}>
              Save
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setEditingName(false);
                setNameError(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </ContentRow>
      ) : (
        <NavRow
          icon={<UserIcon />}
          label="Name"
          hint={profile.displayName || "Not set"}
          onClick={() => {
            setDraftName(profile.displayName);
            setEditingName(true);
          }}
        />
      )}

      <ChoiceRow
        icon={<PeopleIcon />}
        label="Sex"
        value={profile.sex}
        options={SEX_OPTIONS}
        render={(option) => sexLabel(option)}
        onChoose={(sex: Sex) => void apply({ sex })}
        disabled={saving}
      />

      <ChoiceRow
        icon={<RulerIcon />}
        label="Units"
        value={profile.units}
        options={UNIT_OPTIONS}
        render={(option) => unitLabel(option)}
        onChoose={(units: Units) => void apply({ units })}
        disabled={saving}
      />
      {children}
    </Group>
  );
}

/** A label with a segmented choice at the right. A pressed button is the chosen one, in words as well as fill. */
function ChoiceRow<T extends string>({
  icon,
  label,
  value,
  options,
  render,
  onChoose,
  disabled,
}: {
  icon: ReactNode;
  label: string;
  value: T | null;
  options: readonly T[];
  render: (option: T) => string;
  onChoose: (option: T) => void;
  disabled: boolean;
}) {
  return (
    <div className="flex min-h-[52px] items-center gap-3 px-3.5 py-2">
      <IconTile>{icon}</IconTile>
      <span className="flex-1 text-body">{label}</span>
      <div className="flex rounded-chip border border-border p-0.5" role="group" aria-label={label}>
        {options.map((option) => (
          <button
            key={option}
            type="button"
            disabled={disabled}
            aria-pressed={value === option}
            onClick={() => onChoose(option)}
            className={cn(
              "athlete:tap h-11 min-w-[60px] rounded-chip px-3 text-ui active:brightness-90",
              "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent-line",
              value === option ? "bg-accent-fill font-semibold text-on-accent" : "text-muted",
            )}
          >
            {render(option)}
          </button>
        ))}
      </div>
    </div>
  );
}
