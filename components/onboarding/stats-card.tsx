"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { canCoach } from "@/lib/auth/mode";
import { useSession } from "@/lib/auth/session-context";
import { fetchLatestBodyweight } from "@/lib/bodyweight/store";
import type { Exercise } from "@/lib/exercises/match";
import { liftSlots, showStatsCard, STATS_COPY, statsGaps } from "@/lib/onboarding/stats";
import { healthState } from "@/lib/onboarding/stats-store";
import { fetchProfile } from "@/lib/profile/profile-store";
import { COMPETITION_LIFTS } from "@/lib/strength/dots";
import { fetchReferenceMaxes } from "@/lib/strength/reference-max-store";

/**
 * One calm card on Today for an athlete who predates the onboarding step:
 * "Add your best lifts, sex and bodyweight" (docs/onboarding.md).
 *
 * Not a dialog and never in the way: it sits above the Start button, takes no
 * focus, and navigation never waits on it. "Not now" dismisses it for good, as
 * an account pref (the same mechanism as the landing mode), and it never shows
 * again after that, after the /welcome step was finished or skipped, or once
 * there is nothing left to give it.
 *
 * It never shows to a coach (anyone with athletes linked, or who has ever
 * chosen coach mode), never offline, and renders nothing until its reads have
 * landed, so it cannot flash and go. A failed read renders nothing: the Me
 * screen is still there, and a card that guesses is worse than no card.
 */
export function StatsCard({ userId, exercises }: { userId: string; exercises: readonly Exercise[] }) {
  const { state, recordStatsPromptDone } = useSession();
  const signedIn = state.status === "signed-in" ? state : null;
  const isCoach = signedIn ? canCoach(signedIn.prefs, signedIn.coach.isCoach) : true;
  const promptDone = signedIn?.prefs.statsPromptDone === true;
  const online = signedIn !== null && !signedIn.offline;
  const wanted = online && !isCoach && !promptDone && exercises.length > 0;

  const [show, setShow] = useState(false);

  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    void (async () => {
      try {
        const asOf = new Date();
        const [entries, profile, held] = await Promise.all([
          fetchReferenceMaxes(userId),
          fetchProfile(userId),
          // Unknown reads as "do not ask": better to leave bodyweight out of
          // the card than to offer a field the gate would refuse. With the
          // consent flow off there is no consent step, so nothing is asked.
          healthState(userId).then((state) => state === "open"),
        ]);
        const latest = held ? await fetchLatestBodyweight(userId).catch(() => null) : null;
        if (cancelled) return;

        const slots = liftSlots(entries, exercises, asOf);
        const gaps = statsGaps({
          slots,
          sex: profile?.sex ?? null,
          hasBodyweight: latest !== null,
          bodyweightAsked: held,
        });
        const visible = showStatsCard({ isCoach: false, promptDone: false, gaps });
        setShow(visible);
        // Complete, and the library gave us all three lifts to be sure: record
        // it, so a later change (the health consent being given, say) cannot
        // bring the card back.
        if (!visible && slots.length === COMPETITION_LIFTS.length) void recordStatsPromptDone();
      } catch {
        if (!cancelled) setShow(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [wanted, userId, exercises, recordStatsPromptDone]);

  if (!wanted || !show) return null;

  return (
    <section
      aria-label="Add your numbers"
      className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4"
    >
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-body font-semibold">{STATS_COPY.card.title}</h2>
        <p className="m-0 text-ui text-muted">{STATS_COPY.card.body}</p>
      </div>
      <div className="flex items-center gap-3">
        <Link
          href="/me/stats"
          className="inline-flex h-11 items-center justify-center rounded-control bg-accent-fill px-[18px] text-body font-bold text-on-accent athlete:tap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
        >
          {STATS_COPY.card.add}
        </Link>
        <Button
          variant="ghost"
          onClick={() => {
            setShow(false);
            void recordStatsPromptDone();
          }}
        >
          {STATS_COPY.card.dismiss}
        </Button>
      </div>
    </section>
  );
}
