"use client";

import { useState } from "react";
import { ModalSheet } from "@/components/logging/modal-sheet";
import { Button } from "@/components/ui/button";
import { FieldLabel, TextField } from "@/components/ui/input";
import { PendingDot } from "@/components/ui/sync-mark";
import { SICK_MAX_DAYS, SICK_NOTE_MAX, inclusiveDays, isDayKey } from "@/appwrite/documents/sick";
import { addDays, localDay } from "@/lib/programming/program";
import { openSpells, sickNow } from "@/lib/sick/sick";
import { sickRangeLabel } from "@/lib/sick/labels";
import { useMySick } from "@/lib/sick/use-my-sick";
import { isClosed, useHealthConsent } from "@/lib/legal/health-gate-client";
import { CalendarOffIcon, ChevronIcon } from "@/components/ui/settings-icons";
import { IconTile } from "@/components/profile/settings-list";
import { HEALTH_GATE_COPY } from "@/lib/legal/health-gate-copy";

/** The consent flow's flag, written out so the bundler folds it (docs/consent.md). */
const GATE_ON = process.env.NEXT_PUBLIC_CONSENT_FLOW === "on";

/**
 * Call in sick, on Today (F31, docs/call-in-sick.md).
 *
 * Three states of one small thing. Not sick: a 44px row, the same as My
 * program and Coach feedback beside it, that opens a bottom sheet -- a day or a
 * run of days, an optional line for the coach, and one big button in the
 * thumb's reach. Sick today: a card that says so, with "I'm better" under it.
 * A call-in still to come: the same card with "Cancel".
 *
 * Absent, not greyed out, for an athlete with no coach (the blueprint's rule
 * for every coach-only entry): a call-in is for somebody to read. One already
 * made still shows, so it can be ended after a coach has gone.
 *
 * It tells the athlete the two things they will wonder: the coach knows, and
 * nothing in the program has moved. Offline-first like every athlete write:
 * the card appears the moment it is tapped, with the quiet pending dot if it
 * has not reached Appwrite yet (docs/offline.md).
 */

export function CallInSick({
  athleteId,
  hasCoach,
  variant = "card",
}: {
  athleteId: string | null;
  hasCoach: boolean | null;
  /** "row" is Me's: an icon-led settings row. "card" is the original bordered 44px row. */
  variant?: "card" | "row";
}) {
  const sick = useMySick(athleteId);
  const [open, setOpen] = useState(false);
  const today = localDay();

  const now = sickNow(sick.spells, today);
  const ahead = openSpells(sick.spells, today).filter((s) => s.startsOn > today);
  const next = now ? null : (ahead[0] ?? null);

  // Nothing to ask and nothing to show: no coach, and nothing already made.
  if (hasCoach !== true && !now && !next) return null;

  // "Add days" starts the day after the run ends, so a second call-in joins it.
  const startsOn = now ? addDays(now.endsOn, 1) : today;

  return (
    <>
      {now ? (
        <section aria-label="Not training" className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
          <div className="flex items-center justify-between gap-3">
            <p className="m-0 text-body font-semibold">
              {now.endsOn === today ? "Not training today" : `Not training until ${sickRangeLabel(now.endsOn, now.endsOn)}`}
            </p>
            {sick.pending ? <PendingDot /> : null}
          </div>
          {now.note ? <p className="m-0 text-ui text-muted">{now.note}</p> : null}
          <p className="m-0 text-ui text-muted">Your coach knows. Nothing in your program has moved.</p>
          <Button variant="secondary" block onClick={() => void sick.end(today)}>
            Back to training
          </Button>
        </section>
      ) : next ? (
        <section aria-label="Not training, coming up" className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
          <div className="flex items-center justify-between gap-3">
            <p className="m-0 text-body font-semibold">Not training {sickRangeLabel(next.startsOn, next.endsOn)}</p>
            {sick.pending ? <PendingDot /> : null}
          </div>
          {next.note ? <p className="m-0 text-ui text-muted">{next.note}</p> : null}
          <Button variant="secondary" block onClick={() => void sick.end(today)}>
            Cancel
          </Button>
        </section>
      ) : null}

      {variant === "row" ? (
        <div className="overflow-hidden rounded-control border border-border bg-surface">
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="transition-control press-wide flex min-h-[52px] w-full items-center gap-3 px-3.5 py-2 text-left active:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line [-webkit-tap-highlight-color:transparent]"
          >
            <IconTile>
              <CalendarOffIcon />
            </IconTile>
            <span className="min-w-0 flex-1 text-body">{now || next ? "Add days" : "Mark days as not training"}</span>
            <span className="text-ui text-muted">{now || next ? "Not training again" : "Tell your coach"}</span>
            <ChevronIcon className="flex-none text-muted-2" />
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex min-h-[44px] items-center justify-between rounded-control border border-border bg-surface px-[14px] text-left text-body active:bg-surface-2"
        >
          <span className="font-semibold">{now || next ? "Add days" : "Mark days as not training"}</span>
          <span className="text-ui text-muted-2">{now || next ? "Not training again" : "Tell your coach"}</span>
        </button>
      )}

      <ModalSheet label="Mark days as not training" onDismiss={() => setOpen(false)}>
        {open ? (
          <CallInForm
            defaultStart={startsOn}
            onCancel={() => setOpen(false)}
            onSubmit={async (draft) => {
              setOpen(false);
              await sick.callIn(draft);
            }}
          />
        ) : null}
      </ModalSheet>
    </>
  );
}

/** Why a draft cannot be sent, in words an athlete would use, or null. */
function draftProblem(startsOn: string, endsOn: string): string | null {
  if (!isDayKey(startsOn) || !isDayKey(endsOn)) return "Pick both days.";
  if (endsOn < startsOn) return "The last day cannot be before the first.";
  if (inclusiveDays(startsOn, endsOn) > SICK_MAX_DAYS) {
    return `Up to ${SICK_MAX_DAYS} days at a time. For longer, talk to your coach.`;
  }
  return null;
}

function CallInForm({
  defaultStart,
  onCancel,
  onSubmit,
}: {
  defaultStart: string;
  onCancel: () => void;
  onSubmit: (draft: { startsOn: string; endsOn: string; note: string }) => Promise<void>;
}) {
  const [startsOn, setStartsOn] = useState(defaultStart);
  const [endsOn, setEndsOn] = useState(defaultStart);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const problem = draftProblem(startsOn, endsOn);
  // B1: with health information off the note cannot be saved, so there is no
  // field; the call-in itself still goes through. Constantly open while the
  // consent flow is off.
  const health = useHealthConsent();
  const noteOff = GATE_ON && isClosed(health) ? health.reason : null;

  return (
    <section aria-label="Mark days as not training" className="flex flex-none flex-col gap-4 p-4">
      <header className="flex flex-col gap-1">
        <h2 className="m-0 text-title font-semibold">Mark days as not training</h2>
        <p className="m-0 text-ui text-muted">
          Your coach is told straight away. Nothing in your program moves, and you can end it whenever you are ready.
        </p>
      </header>

      <div className="grid grid-cols-2 gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <FieldLabel htmlFor="sick-from">From</FieldLabel>
          <TextField
            id="sick-from"
            type="date"
            value={startsOn}
            onChange={(event) => {
              const next = event.target.value;
              setStartsOn(next);
              // The last day follows the first when it would end up before it.
              if (isDayKey(next) && (!isDayKey(endsOn) || endsOn < next)) setEndsOn(next);
            }}
            invalid={problem !== null && !isDayKey(startsOn)}
            className="min-w-0"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <FieldLabel htmlFor="sick-through">Through</FieldLabel>
          <TextField
            id="sick-through"
            type="date"
            value={endsOn}
            min={isDayKey(startsOn) ? startsOn : undefined}
            onChange={(event) => setEndsOn(event.target.value)}
            invalid={problem !== null && !isDayKey(endsOn)}
            className="min-w-0"
          />
        </div>
      </div>

      {noteOff ? (
        <div className="flex flex-col gap-1" data-health-gate="sick-note">
          <span className="font-mono text-label uppercase text-muted-2">Note for your coach</span>
          <p role="status" className="m-0 text-ui text-muted">
            {HEALTH_GATE_COPY.sickNote[noteOff]}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          <FieldLabel htmlFor="sick-note">Note for your coach (optional)</FieldLabel>
          {GATE_ON ? (
            <p className="m-0 text-ui text-muted">
              Your coach sees this note only while you share health information with them (Me, under Privacy).
            </p>
          ) : null}
          <TextField
            id="sick-note"
            value={note}
            maxLength={SICK_NOTE_MAX}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Back Thursday"
            autoComplete="off"
          />
        </div>
      )}

      {problem ? (
        <p role="alert" className="m-0 text-ui text-muted">
          {problem}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <Button
          size="xl"
          block
          disabled={problem !== null || sending}
          onClick={() => {
            setSending(true);
            void onSubmit({ startsOn, endsOn, note: noteOff ? "" : note });
          }}
        >
          Mark as not training
        </Button>
        <Button variant="ghost" block onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </section>
  );
}
