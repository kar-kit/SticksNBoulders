"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { BodyweightSheet } from "@/components/home/bodyweight-sheet";
import { HomeStats } from "@/components/home/home-stats";
import { SessionSkeleton, TilesSkeleton } from "@/components/home/states";
import { TileRow } from "@/components/home/tile-row";
import { useHomeStats } from "@/components/home/use-home-stats";
import { CoachModeChip } from "@/components/shell/coach-mode-chip";
import { Button } from "@/components/ui/button";
import { StatsCard } from "@/components/onboarding/stats-card";
import { InstallHint } from "@/components/pwa/install-hint";
import { latestEntry } from "@/lib/bodyweight/bodyweight";
import { useSession } from "@/lib/auth/session-context";
import { useExerciseLibrary } from "@/lib/exercises/library-context";
import { useTrainingSessions } from "@/lib/logging/session-context";
import { useFeedbackBadge } from "@/lib/review/feedback-context";
import { unreadLabel } from "@/lib/review/feedback";
import { elapsedMs, formatElapsed, lastSessionLabel, sessionDateLabel } from "@/lib/logging/session";
import { usePrescribedToday, type PrescribedState } from "@/lib/programming/use-prescribed";
import { basisMaxesFor, lineSummaries, planDay, referenceLookup, targetsFor } from "@/lib/programming/session-plan";
import { useUnits } from "@/lib/profile/units-context";
import { loadNumber } from "@/lib/units";

/**
 * Home (the old Today; the route is still /today). Top to bottom: the date with
 * the Coach mode chip, the stats carousel (best lifts, bodyweight), a row of up
 * to three shortcuts, and today's session. One opaque Start button is stuck
 * above the tab bar, so what to do and how to start it are both in view.
 *
 * With a prescribed day (Order 22): a preview of it, the coach's note for the
 * day inside it, and "Log something else" as a quiet link under the card.
 * Without one, free logging -- which is first-class, not a fallback for
 * athletes without a coach.
 *
 * "Mark a day as not training" (F31) lives on Me now.
 */
export function TodayScreen() {
  const router = useRouter();
  const { state: auth } = useSession();
  const athleteId = auth.status === "signed-in" ? auth.user.id : null;
  const { state: library } = useExerciseLibrary();
  const { state, active, lastFinished, start } = useTrainingSessions();
  const prescribed = usePrescribedToday(athleteId);
  const stats = useHomeStats(athleteId);
  const { unit } = useUnits();
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [weighing, setWeighing] = useState(false);
  const feedback = useFeedbackBadge();
  // Absent, not greyed out, for an athlete training solo -- the blueprint's
  // rule for every coach-only screen. Unread feedback from a coach who has
  // since been unlinked still earns the entry: those words were said to them.
  const showFeedback = feedback.hasCoach === true || feedback.unread > 0;

  const day = prescribed.status === "ready" ? prescribed.day.day : null;
  // Skeletons, not a spinner, while the reads land. An idle read with a known
  // athlete is about to start loading, so it counts: no flash of "nothing prescribed".
  const sessionLoading =
    state.status === "loading" || prescribed.status === "loading" || (prescribed.status === "idle" && athleteId !== null);
  const newest = stats.bodyweight.status === "ready" ? latestEntry(stats.bodyweight.rows) : null;

  const go = async (programDayId: string | null) => {
    setStarting(true);
    setFailed(false);
    try {
      await start(programDayId ? { programDayId } : undefined);
      router.push("/log");
    } catch {
      // Nothing is lost -- no session was created -- so this states the fact
      // and leaves the button ready. No toast, no error screen.
      setFailed(true);
      setStarting(false);
    }
  };

  const statusLine = active
    ? `Session running · ${formatElapsed(elapsedMs(active.startedAt))}`
    : lastFinished
      ? `Last session: ${lastSessionLabel(lastFinished, null)}`
      : state.status === "ready"
        ? // Ruairi's first morning is an entirely empty account, and this is the
          // line he reads. It states the fact and offers the one action.
          "No sessions logged yet."
        : null;

  return (
    <div className="flex flex-1 flex-col pt-3">
      <div className="flex flex-col gap-4 pb-5">
        <header className="flex min-h-11 items-center justify-between gap-3">
          <h1 className="m-0 text-display font-semibold">{sessionDateLabel(new Date())}</h1>
          <CoachModeChip />
        </header>

        <HomeStats stats={stats} exercises={library.exercises} libraryLoading={library.status === "loading"} unit={unit} />

        {/* One dismissible card for an athlete who predates the best-lifts step;
            renders nothing for a coach, after "Not now", or once complete. */}
        {athleteId ? <StatsCard userId={athleteId} exercises={library.exercises} /> : null}

        {stats.bodyweight.status === "loading" ? (
          <TilesSkeleton />
        ) : (
          <TileRow
            showProgram={feedback.hasCoach === true}
            showFeedback={showFeedback}
            unread={feedback.unread}
            unreadLabel={unreadLabel(feedback.unread)}
            weightLabel={newest ? `${loadNumber(newest.weightKg, unit)} ${unit}` : "Log today"}
            onLogWeight={() => setWeighing(true)}
          />
        )}

        {sessionLoading ? (
          <SessionSkeleton />
        ) : prescribed.status === "ready" ? (
          <>
            <PrescribedPreview state={prescribed} statusLine={statusLine} />
            {active ? null : (
              <button
                type="button"
                onClick={() => go(null)}
                disabled={starting}
                className="athlete:tap -mt-2 flex min-h-[44px] items-center justify-center rounded-control text-ui text-muted underline underline-offset-4 active:bg-surface-2"
              >
                Log something else
              </button>
            )}
          </>
        ) : (
          <section aria-label="Today's session" className="flex flex-col gap-1.5 rounded-card border border-border bg-surface p-4">
            <h2 className="m-0 text-body font-semibold">Nothing prescribed today.</h2>
            {statusLine ? <p className="m-0 text-ui text-muted">{statusLine}</p> : null}
          </section>
        )}

        {/* Renders nothing on most visits. See lib/pwa/install.ts for when it does. */}
        <InstallHint />
      </div>

      {/* One opaque primary action, stuck above the tab bar. It is the last thing in the
          flow, so the content above is never hidden behind it. */}
      <div className="sticky bottom-0 z-10 -mx-4 mt-auto flex flex-col gap-2 border-t border-border bg-background px-4 py-2">
        {failed ? (
          <p className="m-0 text-ui text-muted" role="status">
            Could not start that session. Nothing was lost — try again.
          </p>
        ) : null}
        {active ? (
          <Button size="lg" block onClick={() => go(null)} disabled={starting}>
            Resume session
          </Button>
        ) : (
          <Button size="lg" block onClick={() => go(day ? day.id : null)} disabled={starting || sessionLoading}>
            {starting ? "Starting…" : day ? "Start today's session" : "Start a session"}
          </Button>
        )}
      </div>

      {athleteId ? (
        <BodyweightSheet
          open={weighing}
          athleteId={athleteId}
          unit={unit}
          lastKg={newest?.weightKg ?? null}
          onClose={() => setWeighing(false)}
          onSaved={stats.addWeighIn}
        />
      ) : null}
    </div>
  );
}

/**
 * The day at a glance: each exercise with its lines, percentages already
 * turned into weights (in the athlete's unit) against their current maxes. Nobody should do
 * arithmetic between sets, or before them.
 */
function PrescribedPreview({
  state,
  statusLine,
}: {
  state: Extract<PrescribedState, { status: "ready" }>;
  statusLine: string | null;
}) {
  const { state: library } = useExerciseLibrary();
  const names = useMemo(() => new Map(library.exercises.map((e) => [e.id, e.name])), [library.exercises]);
  const { day, prescriptions } = state.day;
  const { unit } = useUnits();

  const exercises = useMemo(() => {
    const now = new Date();
    // A line priced off another lift ("70% of Bench Press") reads that lift's maxes and name.
    const references = referenceLookup(state.maxes.entries, state.maxes.estimated, now, (id) => names.get(id));
    return planDay(prescriptions).map((planned) => {
      const maxes = basisMaxesFor(planned.exerciseId, state.maxes.entries, state.maxes.estimated, now);
      return {
        id: planned.exerciseId,
        lines: lineSummaries(planned, targetsFor(planned, maxes, [], references, unit)),
      };
    });
  }, [prescriptions, state.maxes, names, unit]);

  return (
    <section aria-label="Today's session" className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
      <h2 className="m-0 text-body text-muted">{day.label ?? "Today's session"}</h2>
      {exercises.length === 0 ? (
        <p className="m-0 text-body text-muted">Your coach has not added exercises to today yet.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {exercises.map((exercise) => (
            <li key={exercise.id} className="flex flex-col gap-0.5">
              <span className="text-body font-semibold">{names.get(exercise.id) ?? "Exercise"}</span>
              {exercise.lines.map((line, at) => (
                <span key={at} className="text-ui text-muted">
                  {line}
                </span>
              ))}
            </li>
          ))}
        </ul>
      )}
      {day.notes ? (
        // The closest the app gets to the coach being in the room.
        <p className="m-0 border-t border-border pt-3 text-ui whitespace-pre-line" aria-label="Coach's note">
          {day.notes}
        </p>
      ) : null}
      {statusLine ? <p className="m-0 text-ui text-muted">{statusLine}</p> : null}
    </section>
  );
}
