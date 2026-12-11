"use client";

import { useState } from "react";
import { MockAvatar } from "@/components/mock/shell/mock-avatar";
import { Button } from "@/components/ui/button";
import { TextField, FieldLabel } from "@/components/ui/input";
import { ME_COACH, ME_USER } from "@/lib/mock/me-data";
import { CoachChip, Group, MeTitle, NavRow, Segmented } from "./me-ui";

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
          className="athlete:tap flex h-11 items-center rounded-control border border-border px-4 text-ui text-muted"
        >
          Change photo
        </button>
      </section>

      <Group label="Training">
        <div className="flex min-h-[52px] items-center gap-3 px-3.5 py-2">
          <FieldLabel htmlFor="me-name">Name</FieldLabel>
          <TextField
            id="me-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="h-11 flex-1 text-right"
          />
        </div>
        <div className="flex min-h-[52px] items-center justify-between gap-3 px-3.5 py-2">
          <span className="text-body">Sex</span>
          <Segmented label="Sex" value={sex} options={["Male", "Female"] as const} onChange={setSex} />
        </div>
        <div className="flex min-h-[52px] items-center justify-between gap-3 px-3.5 py-2">
          <span className="text-body">Units</span>
          <Segmented label="Units" value={units} options={["kg", "lb"] as const} onChange={setUnits} />
        </div>
        <NavRow href="/mock/me" label="My exercises" hint="Rename & tidy" />
      </Group>

      <Group label="Coach">
        <NavRow href="/mock/me" label="Coach" hint={ME_COACH.name} />
        <NavRow href="/mock/me/coach-settings" label="Invite code" hint={ME_COACH.inviteCode} />
        <NavRow href="/mock/me/coach-settings" label="Coach settings" />
      </Group>

      <Group label="Settings">
        <NavRow href="/mock/me/notifications" label="Notification settings" hint="2 enabled" />
        <NavRow href="/mock/me/privacy" label="Privacy and data" />
        <NavRow href="/mock/me/connections" label="Connections" />
      </Group>

      <section className="flex flex-col gap-2">
        <Group>
          <NavRow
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

      <Button variant="secondary" block className="mt-1">
        Sign out
      </Button>
    </div>
  );
}
