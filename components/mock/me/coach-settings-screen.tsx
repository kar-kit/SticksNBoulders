"use client";

import { useState } from "react";
import { MockAvatar } from "@/components/mock/shell/mock-avatar";
import { Button } from "@/components/ui/button";
import { ME_ATHLETES, ME_COACH } from "@/lib/mock/me-data";
import { BoltIcon, CopyIcon, IconTile, KeyIcon, UsersIcon } from "./me-icons";
import { Group, SubHeader, SwitchRow, ValueRow } from "./me-ui";

/** /mock/me/coach-settings: shown as a coach would see it. */
export function CoachSettingsScreen() {
  const [suggestions, setSuggestions] = useState(true);
  const [linked, setLinked] = useState(true);
  const [copied, setCopied] = useState(false);

  return (
    <div className="pt-8 flex flex-1 flex-col gap-5 pb-6">
      <SubHeader title="Coach settings" />

      <Group
        label="Load suggestions"
        note="When on, the logger suggests an athlete’s next weight from their own RPE. Turn it off to hold suggestions back, and each athlete’s logger repeats the last set instead. You can also set this per athlete on their page in coach mode."
      >
        <SwitchRow
          icon={<BoltIcon />}
          label="Suggest loads"
          hint={suggestions ? "Suggestions on" : "Suggestions held"}
          checked={suggestions}
          onChange={setSuggestions}
        />
      </Group>

      <Group label="Coaching">
        {linked ? (
          <div className="flex min-h-[60px] items-center gap-3 px-3.5 py-2.5">
            <MockAvatar initials={ME_COACH.initials} size={36} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-body font-semibold">{ME_COACH.name}</span>
              <span className="text-caption text-muted">Linked since {ME_COACH.linkedSince}</span>
            </span>
            <Button variant="danger" onClick={() => setLinked(false)}>
              Unlink
            </Button>
          </div>
        ) : (
          <div className="flex min-h-[60px] items-center justify-between gap-3 px-3.5 py-2.5">
            <span className="text-body text-muted">No coach linked</span>
            <Button onClick={() => setLinked(true)}>
              Link coach
            </Button>
          </div>
        )}
        <div className="flex flex-col gap-2 px-3.5 py-3">
          <div className="flex items-center gap-3">
            <IconTile>
              <KeyIcon />
            </IconTile>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="font-mono text-label uppercase text-muted-2">Your invite code</span>
              <span className="font-mono text-value-sm tracking-wide">{ME_COACH.inviteCode}</span>
            </span>
            <Button variant="secondary" className="gap-1.5" onClick={() => setCopied((c) => !c)}>
              <CopyIcon width={16} height={16} />
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <span className="text-caption text-muted">Athletes enter this to link to you.</span>
        </div>
      </Group>

      <Group label="Athletes">
        {ME_ATHLETES.map((athlete) => (
          <div key={athlete.id} className="flex min-h-[60px] items-center gap-3 px-3.5 py-2.5">
            <MockAvatar initials={athlete.initials} size={36} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-body">{athlete.name}</span>
              <span className="text-caption text-muted">{athlete.meta}</span>
            </span>
            {athlete.held ? (
              <span className="flex h-6 flex-none items-center rounded-chip border border-accent-line px-2 font-mono text-label-xs uppercase text-foreground">
                Coach hold
              </span>
            ) : null}
          </div>
        ))}
        <ValueRow icon={<UsersIcon />} label="Linked athletes" value={ME_ATHLETES.length} />
      </Group>
    </div>
  );
}
