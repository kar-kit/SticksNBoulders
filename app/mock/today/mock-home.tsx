"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ClipboardIcon, FeedbackIcon, ProgramIcon, ScaleIcon } from "@/components/mock/shell/mock-icons";
import { BODYWEIGHT, COACH_NOTE, SESSION_LABEL, TODAY_SESSION, UNREAD_FEEDBACK } from "@/lib/mock/data";
import { StatsCarousel } from "./stats-carousel";
import { BodyweightSheet } from "./bodyweight-sheet";

const TILE =
  "athlete:tap flex aspect-square min-h-[44px] flex-col items-center justify-center gap-1.5 rounded-card border border-border bg-surface p-2 text-center";

/**
 * Home, the old Today. Top to bottom: the date with the Coach mode chip, the
 * best-lifts graph, a row of three shortcuts, then today's session. Start and
 * "Log something else" sit in a bar stuck above the tab bar. "Mark a day as not
 * training" lives in Me now.
 */
export function MockHome() {
  const [weight, setWeight] = useState<{ kg: number; when: string }>({
    kg: BODYWEIGHT[0].kg,
    when: "yesterday",
  });
  const [sheet, setSheet] = useState(false);

  return (
    <div className="flex flex-1 flex-col pt-2">
      <div className="flex flex-col gap-4 pb-5">
        <header className="flex items-center justify-between gap-3">
          <h1 className="m-0 text-display font-semibold">Fri 11 Dec</h1>
          <Link
            href="/mock/coach-mode"
            className="athlete:tap flex h-[44px] flex-none items-center gap-2 rounded-chip border border-border px-3 text-ui text-muted"
          >
            <ClipboardIcon width={16} height={16} />
            Coach mode
          </Link>
        </header>

        <StatsCarousel />

        <div className="grid grid-cols-3 gap-3">
          <Link href="/mock/today" className={TILE}>
            <ProgramIcon width={24} height={24} className="text-accent-fill" />
            <span className="text-ui font-semibold leading-tight">My program</span>
            <span className="text-caption text-muted-2">View</span>
          </Link>
          <Link href="/mock/today" className={TILE}>
            <FeedbackIcon width={24} height={24} className="text-accent-fill" />
            <span className="text-ui font-semibold leading-tight">Coach feedback</span>
            <span className="flex items-center gap-1.5 text-caption font-semibold text-accent-fill">
              <span aria-hidden className="size-2 rounded-full bg-accent-fill" />
              {UNREAD_FEEDBACK} new
            </span>
          </Link>
          <button type="button" onClick={() => setSheet(true)} className={TILE}>
            <ScaleIcon width={24} height={24} className="text-accent-fill" />
            <span className="text-ui font-semibold leading-tight">Bodyweight</span>
            <span className="text-caption text-muted-2 tabular-nums">{weight.kg} kg</span>
          </button>
        </div>

        <section aria-label="Today's session" className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
          <h2 className="m-0 text-body text-muted">{SESSION_LABEL}</h2>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {TODAY_SESSION.map((lift) => (
              <li key={lift.name} className="flex flex-col gap-0.5">
                <span className="text-body font-semibold">{lift.name}</span>
                {lift.lines.map((line) => (
                  <span key={line} className="text-ui text-muted">
                    {line}
                  </span>
                ))}
              </li>
            ))}
          </ul>
          <p className="m-0 border-t border-border pt-3 text-ui" aria-label="Coach's note">
            {COACH_NOTE}
          </p>
        </section>
      </div>

      {/* Stuck to the bottom of the scroll area, directly above the tab bar. It is the last
          thing in the flow, so the content above is never hidden behind it. */}
      <div className="sticky bottom-0 z-10 -mx-4 mt-auto flex flex-col gap-2 border-t border-border bg-background/90 px-4 pt-3 pb-3 backdrop-blur">
        <Button size="xl" block>
          Start today&apos;s session
        </Button>
        <Button variant="secondary" block>
          Log something else
        </Button>
      </div>

      {sheet ? (
        <BodyweightSheet
          lastKg={weight.kg}
          lastWhen={weight.when}
          onClose={() => setSheet(false)}
          onSave={(kg) => {
            setWeight({ kg, when: "just now" });
            setSheet(false);
          }}
        />
      ) : null}
    </div>
  );
}
