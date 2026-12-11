"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { MockAvatar } from "@/components/mock/shell/mock-avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { TextField, FieldLabel } from "@/components/ui/input";
import { ME_COACH, ME_USER } from "@/lib/mock/me-data";
import { cn } from "@/lib/cn";
import {
  BellIcon,
  CalendarOffIcon,
  CameraIcon,
  DumbbellIcon,
  ExitIcon,
  ImageIcon,
  LinkIcon,
  PeopleIcon,
  RulerIcon,
  ShieldIcon,
  TrashIcon,
  UserIcon,
  WhistleIcon,
} from "./me-icons";
import { ME_STATES, useMeState } from "./me-state";
import { BottomSheet, CoachChip, Group, IconRow, MeTitle, NavRow, Segmented, SheetAction } from "./me-ui";

/** /mock/me: the restructured Me tab. Fake data, local state only. */
export function MeScreen() {
  const { state } = useMeState();
  if (state === "loading") return <MeSkeleton />;
  return <MeLoaded />;
}

function MeLoaded() {
  const { state } = useMeState();
  const router = useRouter();
  const isCoach = state === "coach";
  const hasCoach = state !== "no-coach";

  const [name, setName] = useState(ME_USER.name);
  const [sex, setSex] = useState<"Male" | "Female">(ME_USER.sex);
  const [units, setUnits] = useState<"kg" | "lb">(ME_USER.units);
  const [sickOpen, setSickOpen] = useState(false);
  const [sickDate, setSickDate] = useState("2026-12-11");
  const [sickNote, setSickNote] = useState("");
  const [sickSaved, setSickSaved] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  return (
    <div className="pt-8 flex flex-1 flex-col gap-5 pb-6">
      <MeTitle title="Me" right={isCoach ? <CoachChip /> : undefined} />

      <section className="flex flex-col items-center gap-3 pt-1 text-center">
        <button
          type="button"
          aria-label="Change profile photo"
          onClick={() => setPhotoOpen(true)}
          className="athlete:tap relative rounded-full [-webkit-tap-highlight-color:transparent]"
        >
          <MockAvatar initials={ME_USER.initials} size={96} />
          <span
            aria-hidden
            className="absolute bottom-0 right-0 flex size-8 items-center justify-center rounded-full border-2 border-background bg-surface-2 text-foreground"
          >
            <CameraIcon width={16} height={16} />
          </span>
        </button>
        <div className="flex flex-col gap-0.5">
          <span className="text-heading font-semibold">{ME_USER.name}</span>
          <span className="text-body text-muted">{ME_USER.email}</span>
        </div>
      </section>

      <Group label="Training">
        <IconRow icon={<UserIcon />} label="Name" htmlFor="me-name">
          <TextField
            id="me-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="h-11 text-right"
          />
        </IconRow>
        <IconRow icon={<PeopleIcon />} label="Sex">
          <Segmented label="Sex" value={sex} options={["Male", "Female"] as const} onChange={setSex} />
        </IconRow>
        <IconRow icon={<RulerIcon />} label="Units">
          <Segmented label="Units" value={units} options={["kg", "lb"] as const} onChange={setUnits} />
        </IconRow>
        <NavRow icon={<DumbbellIcon />} href="/mock/me" label="My exercises" hint="Rename & tidy" />
      </Group>

      <Group label="Coach">
        <NavRow
          icon={<WhistleIcon />}
          href="/mock/me/coach-settings"
          label={hasCoach ? "Coach" : "Link a coach"}
          hint={hasCoach ? ME_COACH.name : undefined}
        />
      </Group>

      <Group label="Settings">
        <NavRow icon={<BellIcon />} href="/mock/me/notifications" label="Notification settings" hint="2 enabled" />
        <NavRow icon={<ShieldIcon />} href="/mock/me/privacy" label="Privacy and data" />
        <NavRow icon={<LinkIcon />} href="/mock/me/connections" label="Connections" />
      </Group>

      <Group>
        <NavRow
          icon={<CalendarOffIcon />}
          label="Mark a day as not training"
          hint={sickSaved ? "Saved" : undefined}
          expanded={sickOpen}
          onClick={() => {
            setSickOpen((open) => !open);
            setSickSaved(false);
          }}
        />
        {sickOpen ? (
          <div className="flex flex-col gap-3 bg-surface-2 p-3.5">
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="sick-date">Date</FieldLabel>
              <TextField
                id="sick-date"
                type="date"
                value={sickDate}
                onChange={(event) => setSickDate(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="sick-note">Note (optional)</FieldLabel>
              <TextField
                id="sick-note"
                value={sickNote}
                placeholder="Poorly, travelling, rest day"
                onChange={(event) => setSickNote(event.target.value)}
              />
            </div>
            <Button
              block
              onClick={() => {
                setSickSaved(true);
                setSickOpen(false);
                setSickNote("");
              }}
            >
              Save
            </Button>
          </div>
        ) : null}
      </Group>

      <Button variant="secondary" block className="mt-1 gap-2">
        <ExitIcon width={18} height={18} />
        Sign out
      </Button>

      <button
        type="button"
        onClick={() => setPreviewOpen(true)}
        className="athlete:tap mx-auto flex min-h-11 items-center px-3 font-mono text-label uppercase text-muted-2 underline underline-offset-4 [-webkit-tap-highlight-color:transparent]"
      >
        Mock-up: preview states
      </button>

      <BottomSheet open={photoOpen} onClose={() => setPhotoOpen(false)} title="Profile photo">
        <SheetAction icon={<CameraIcon />} label="Take photo" onClick={() => setPhotoOpen(false)} />
        <SheetAction icon={<ImageIcon />} label="Choose photo" onClick={() => setPhotoOpen(false)} />
        <SheetAction icon={<TrashIcon />} danger label="Remove photo" onClick={() => setPhotoOpen(false)} />
        <Button variant="secondary" block size="lg" onClick={() => setPhotoOpen(false)}>
          Cancel
        </Button>
      </BottomSheet>

      <BottomSheet open={previewOpen} onClose={() => setPreviewOpen(false)} title="Mock-up: preview states">
        <p className="m-0 pb-1 text-caption text-muted">
          Switches this Me tab, and its sub-pages, between the states a real account can be in. The choice is
          kept in the address (?state=).
        </p>
        {ME_STATES.map((option) => (
          <SheetAction
            key={option.key}
            label={option.label}
            note={option.note}
            selected={option.key === state}
            onClick={() => {
              setPreviewOpen(false);
              router.replace(`/mock/me?state=${option.key}`);
            }}
          />
        ))}
        <Button variant="secondary" block size="lg" onClick={() => setPreviewOpen(false)}>
          Done
        </Button>
      </BottomSheet>
    </div>
  );
}

/** Skeleton rows that mirror the loaded layout, so nothing jumps when it lands. */
function MeSkeleton() {
  const row = (key: number, className?: string) => (
    <div key={key} className={cn("flex min-h-[52px] items-center gap-3 px-3.5 py-2", className)}>
      <Skeleton className="size-8 flex-none rounded-row" />
      <Skeleton className="h-4 flex-1" />
    </div>
  );
  const group = (rows: number, label = true) => (
    <div className="flex flex-col gap-2">
      {label ? <Skeleton className="h-2.5 w-16" /> : null}
      <div className="flex flex-col divide-y divide-border overflow-hidden rounded-control border border-border bg-surface">
        {Array.from({ length: rows }, (_, i) => row(i))}
      </div>
    </div>
  );
  return (
    <div aria-busy="true" aria-label="Loading" className="pt-8 flex flex-1 flex-col gap-5 pb-6">
      <MeTitle title="Me" />
      <section className="flex flex-col items-center gap-3 pt-1">
        <span className="block size-24 overflow-hidden rounded-full">
          <Skeleton className="h-full w-full" />
        </span>
        <Skeleton className="h-5 w-36" />
        <Skeleton className="h-4 w-48" />
      </section>
      {group(4)}
      {group(1)}
      {group(3)}
      {group(1, false)}
      <Skeleton className="h-11 w-full rounded-control" />
    </div>
  );
}
