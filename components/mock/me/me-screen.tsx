"use client";

import { useState } from "react";
import { MockAvatar } from "@/components/mock/shell/mock-avatar";
import { Button } from "@/components/ui/button";
import { TextField, FieldLabel } from "@/components/ui/input";
import { ME_COACH, ME_USER } from "@/lib/mock/me-data";
import {
  BellIcon,
  CalendarOffIcon,
  CameraIcon,
  DumbbellIcon,
  ExitIcon,
  KeyIcon,
  LinkIcon,
  PeopleIcon,
  RulerIcon,
  ShieldIcon,
  SlidersIcon,
  UserIcon,
  WhistleIcon,
} from "./me-icons";
import { CoachChip, Group, IconRow, MeTitle, NavRow, Segmented } from "./me-ui";

/** /mock/me: the restructured Me tab. Fake data, local state only. */
export function MeScreen() {
  const [name, setName] = useState(ME_USER.name);
  const [sex, setSex] = useState<"Male" | "Female">(ME_USER.sex);
  const [units, setUnits] = useState<"kg" | "lb">(ME_USER.units);
  const [sickOpen, setSickOpen] = useState(false);
  const [sickDate, setSickDate] = useState("2026-12-11");
  const [sickNote, setSickNote] = useState("");
  const [sickSaved, setSickSaved] = useState(false);

  return (
    <div className="pt-8 flex flex-1 flex-col gap-5 pb-6">
      <MeTitle title="Me" right={<CoachChip />} />

      <section className="flex flex-col items-center gap-3 pt-1 text-center">
        <MockAvatar initials={ME_USER.initials} size={96} />
        <div className="flex flex-col gap-0.5">
          <span className="text-heading font-semibold">{ME_USER.name}</span>
          <span className="text-body text-muted">{ME_USER.email}</span>
        </div>
        <button
          type="button"
          className="athlete:tap flex h-11 items-center gap-2 rounded-control border border-border px-4 text-ui text-muted"
        >
          <CameraIcon width={16} height={16} />
          Change photo
        </button>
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
        <NavRow icon={<WhistleIcon />} href="/mock/me" label="Coach" hint={ME_COACH.name} />
        <NavRow icon={<KeyIcon />} href="/mock/me/coach-settings" label="Invite code" hint={ME_COACH.inviteCode} />
        <NavRow icon={<SlidersIcon />} href="/mock/me/coach-settings" label="Coach settings" />
      </Group>

      <Group label="Settings">
        <NavRow icon={<BellIcon />} href="/mock/me/notifications" label="Notification settings" hint="2 enabled" />
        <NavRow icon={<ShieldIcon />} href="/mock/me/privacy" label="Privacy and data" />
        <NavRow icon={<LinkIcon />} href="/mock/me/connections" label="Connections" />
      </Group>

      <section className="flex flex-col gap-2">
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
      </section>

      <Button variant="secondary" block className="mt-1 gap-2">
        <ExitIcon width={18} height={18} />
        Sign out
      </Button>
    </div>
  );
}
