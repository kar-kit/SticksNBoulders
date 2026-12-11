"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ClipboardIcon, FeedbackIcon, ProgramIcon, ScaleIcon } from "@/components/mock/shell/mock-icons";
import { homeFlags, parseHomeState, type HomeState } from "@/components/mock/shell/home-state";
import { PRESS } from "@/components/mock/shell/press";
import { BODYWEIGHT, COACH_NOTE, SESSION_LABEL, TODAY_SESSION, UNREAD_FEEDBACK } from "@/lib/mock/data";
import { cn } from "@/lib/cn";
import { BodyweightSheet } from "./bodyweight-sheet";
import { EmptyStats, SessionSkeleton, StatsSkeleton, TilesSkeleton } from "./home-extras";
import { PreviewStatesSheet } from "./preview-states-sheet";
import { StatsCarousel } from "./stats-carousel";

const TILE = cn(
  PRESS,
  "flex h-[111px] flex-col items-center justify-center gap-1 rounded-card border border-border bg-surface p-2 text-center",
);
const TILE_LABEL = "flex h-9 items-center text-ui font-semibold leading-tight";

/**
 * Home, the old Today. Top to bottom: the date with the Coach mode chip, the
 * stats carousel, a row of shortcuts, today's session. One opaque Start button
 * is stuck above the tab bar. "Mark a day as not training" lives in Me.
 * "Mock-up: preview states" switches Home between the states the real build needs.
 */
export function MockHome() {
  const params = useSearchParams();
  const state = parseHomeState(params.get("state"));
  const flags = homeFlags(state, UNREAD_FEEDBACK);

  const [weight, setWeight] = useState<number | null>(null);
  const [weighSheet, setWeighSheet] = useState(false);
  const [statesSheet, setStatesSheet] = useState(false);

  const lastKg = BODYWEIGHT[0].kg;
  const shownKg = state === "new" ? weight : (weight ?? lastKg);

  const pickState = (next: HomeState) => {
    const url = new URL(window.location.href);
    if (next === "normal") url.searchParams.delete("state");
    else url.searchParams.set("state", next);
    window.history.replaceState(null, "", url);
    setStatesSheet(false);
  };

  const tileCount = (flags.hasCoach ? 2 : 0) + 1;
  const startLabel = flags.prescribed ? "Start today's session" : "Start a session";

  return (
    <div className="flex flex-1 flex-col pt-2">
      <div className="flex flex-col gap-4 pb-5">
        <header className="flex items-center justify-between gap-3">
          <h1 className="m-0 text-display font-semibold">Fri 11 Dec</h1>
          <Link
            href="/mock/coach-mode"
            className={cn(PRESS, "flex h-[44px] flex-none items-center gap-2 rounded-chip border border-border px-3 text-ui text-muted")}
          >
            <ClipboardIcon width={16} height={16} />
            Coach mode
          </Link>
        </header>

        {flags.loading ? <StatsSkeleton /> : flags.newAthlete ? <EmptyStats /> : <StatsCarousel />}

        {flags.loading ? (
          <TilesSkeleton />
        ) : (
          <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${tileCount}, minmax(0, 1fr))` }}>
            {flags.hasCoach ? (
              <>
                <Link href="/mock/today" className={TILE}>
                  <ProgramIcon width={24} height={24} className="text-accent-fill" />
                  <span className={TILE_LABEL}>My program</span>
                  <span className="text-caption text-muted-2">View</span>
                </Link>
                <Link href="/mock/today" className={TILE}>
                  <FeedbackIcon width={24} height={24} className="text-accent-fill" />
                  <span className={TILE_LABEL}>Coach feedback</span>
                  {flags.unread > 0 ? (
                    <span className="flex items-center gap-1.5 text-caption font-semibold text-accent-fill">
                      <span aria-hidden className="size-2 rounded-full bg-accent-fill" />
                      {flags.unread} new
                    </span>
                  ) : (
                    <span className="text-caption text-muted-2">Nothing new</span>
                  )}
                </Link>
              </>
            ) : null}
            <button type="button" onClick={() => setWeighSheet(true)} className={TILE}>
              <ScaleIcon width={24} height={24} className="text-accent-fill" />
              <span className={TILE_LABEL}>Bodyweight</span>
              <span className="text-ui font-semibold tabular-nums">{shownKg === null ? "Log today" : `${shownKg} kg`}</span>
            </button>
          </div>
        )}

        {flags.loading ? (
          <SessionSkeleton />
        ) : flags.prescribed ? (
          <>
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
              {flags.hasCoach ? (
                <p className="m-0 border-t border-border pt-3 text-ui" aria-label="Coach's note">
                  {COACH_NOTE}
                </p>
              ) : null}
            </section>
            <Link
              href="/mock/log"
              className={cn(PRESS, "-mt-2 flex min-h-[44px] items-center justify-center rounded-control text-ui text-muted underline underline-offset-4")}
            >
              Log something else
            </Link>
          </>
        ) : (
          <section aria-label="Today's session" className="flex flex-col gap-1.5 rounded-card border border-border bg-surface p-4">
            <h2 className="m-0 text-body font-semibold">{flags.newAthlete ? "Nothing prescribed today." : "Rest day"}</h2>
            <p className="m-0 text-ui text-muted">
              {flags.newAthlete
                ? "No sessions logged yet. Start one whenever you are ready."
                : "Nothing prescribed today. Last session: Wed 9 Dec."}
            </p>
          </section>
        )}

        <button
          type="button"
          onClick={() => setStatesSheet(true)}
          className={cn(PRESS, "mx-auto flex min-h-[44px] items-center rounded-control px-3 text-caption text-muted-2 underline underline-offset-4")}
        >
          Mock-up: preview states
        </button>
      </div>

      {/* One opaque primary action, stuck above the tab bar. It is the last thing in the flow,
          so the content above is never hidden behind it. */}
      <div className="sticky bottom-0 z-10 -mx-4 mt-auto border-t border-border bg-background px-4 py-2">
        <Button size="lg" block disabled={flags.loading}>
          {startLabel}
        </Button>
      </div>

      {weighSheet ? (
        <BodyweightSheet
          lastKg={shownKg ?? lastKg}
          onClose={() => setWeighSheet(false)}
          onSave={(kg) => {
            setWeight(kg);
            setWeighSheet(false);
          }}
        />
      ) : null}
      {statesSheet ? <PreviewStatesSheet current={state} onPick={pickState} onClose={() => setStatesSheet(false)} /> : null}
    </div>
  );
}
