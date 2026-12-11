"use client";

import { useState } from "react";
import { MockAvatar } from "@/components/mock/shell/mock-avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { TextField } from "@/components/ui/input";
import { ME_ATHLETES, ME_CODE_HINT, ME_COACH } from "@/lib/mock/me-data";
import { BoltIcon, CopyIcon, IconTile, KeyIcon, UsersIcon, WhistleIcon } from "./me-icons";
import { useMeState } from "./me-state";
import { Group, SubHeader, SwitchRow, ValueRow } from "./me-ui";

/**
 * /mock/me/coach-settings: the one Coach destination. What it shows depends on
 * the preview state: a coach sees all four sections, an athlete with a coach
 * sees their coach and the read-only suggestions note, and an athlete with no
 * coach gets a field for an invite code.
 */
export function CoachSettingsScreen() {
  const { state } = useMeState();
  const [suggestions, setSuggestions] = useState(true);
  const [linked, setLinked] = useState(true);
  const [copied, setCopied] = useState(false);
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);

  if (state === "loading") {
    return (
      <div aria-busy="true" aria-label="Loading" className="pt-8 flex flex-1 flex-col gap-5 pb-6">
        <SubHeader title="Coach" />
        {[1, 2, 3].map((group) => (
          <div key={group} className="flex flex-col gap-2">
            <Skeleton className="h-2.5 w-24" />
            <div className="flex flex-col divide-y divide-border overflow-hidden rounded-control border border-border bg-surface">
              {Array.from({ length: group === 3 ? 3 : 1 }, (_, i) => (
                <div key={i} className="flex min-h-[60px] items-center gap-3 px-3.5 py-2.5">
                  <Skeleton className="size-9 flex-none" />
                  <span className="flex flex-1 flex-col gap-1.5">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-3 w-1/2" />
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }

  const isCoach = state === "coach";

  if (state === "no-coach") {
    return (
      <div className="pt-8 flex flex-1 flex-col gap-5 pb-6">
        <SubHeader title="Link a coach" />
        <Group
          label="Invite code"
          note="Your coach gives you a code. Enter it here and they can see your training, send you sessions and comment on your sets."
        >
          <div className="flex flex-col gap-3 px-3.5 py-3">
            <div className="flex items-center gap-3">
              <IconTile>
                <KeyIcon />
              </IconTile>
              <TextField
                aria-label="Invite code"
                value={code}
                placeholder={ME_CODE_HINT}
                autoCapitalize="characters"
                onChange={(event) => {
                  setSent(false);
                  setCode(event.target.value.toUpperCase());
                }}
                className="font-mono tracking-wide"
              />
            </div>
            <Button block disabled={code.trim().length < 4} onClick={() => setSent(true)}>
              Link coach
            </Button>
            {sent ? (
              <p role="status" className="m-0 text-caption text-muted">
                Sample only: nothing was sent. A real code links you to that coach.
              </p>
            ) : null}
          </div>
        </Group>
      </div>
    );
  }

  return (
    <div className="pt-8 flex flex-1 flex-col gap-5 pb-6">
      <SubHeader title="Coach" />

      <Group label="Your coach">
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
            <span className="flex items-center gap-3 text-body text-muted">
              <IconTile>
                <WhistleIcon />
              </IconTile>
              No coach linked
            </span>
            <Button onClick={() => setLinked(true)}>Link coach</Button>
          </div>
        )}
      </Group>

      {isCoach ? (
        <Group label="Invite code" note="Athletes enter this to link to you.">
          <div className="flex items-center gap-3 px-3.5 py-3">
            <IconTile>
              <KeyIcon />
            </IconTile>
            <span className="min-w-0 flex-1 font-mono text-value-sm tracking-wide">{ME_COACH.inviteCode}</span>
            <Button variant="secondary" className="gap-1.5" onClick={() => setCopied((c) => !c)}>
              <CopyIcon width={16} height={16} />
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </Group>
      ) : null}

      {isCoach ? (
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
      ) : (
        <Group label="Load suggestions">
          <div className="flex items-start gap-3 px-3.5 py-3">
            <IconTile>
              <BoltIcon />
            </IconTile>
            <p className="m-0 text-ui text-muted">
              Your coach has load suggestions held, so the logger won’t suggest your next weight.
            </p>
          </div>
        </Group>
      )}

      {isCoach ? (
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
      ) : null}
    </div>
  );
}
