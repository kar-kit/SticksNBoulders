"use client";

import { useMemo } from "react";
import { liftSlots } from "@/lib/onboarding/stats";
import type { Exercise } from "@/lib/exercises/match";
import type { UnitPreference } from "@/lib/units";
import { BestLiftsSlide } from "./best-lifts-slide";
import { BodyweightSlide } from "./bodyweight-slide";
import { bestLiftLines, bestLiftsFrame, bodyweightFrame } from "./chart-math";
import { ChartStyles } from "./chart-parts";
import { EmptySlide, EmptyStats, FailedSlide, StatsSkeleton } from "./states";
import { StatsCarousel, type CarouselSlide } from "./stats-carousel";
import type { HomeStats as HomeStatsData } from "./use-home-stats";

/**
 * The Home stats section: a skeleton while the reads land, one friendly card
 * for an athlete with no numbers at all, otherwise the two-slide carousel. A
 * slide with no data of its own keeps its place and says how to start it.
 */
export function HomeStats({
  stats,
  exercises,
  libraryLoading,
  unit,
}: {
  stats: HomeStatsData;
  exercises: readonly Exercise[];
  libraryLoading: boolean;
  unit: UnitPreference;
}) {
  const { maxes, bodyweight } = stats;
  const loading = maxes.status === "loading" || bodyweight.status === "loading" || libraryLoading;

  const lifts = useMemo(() => {
    if (maxes.status !== "ready") return null;
    const now = new Date();
    return bestLiftsFrame(bestLiftLines(maxes.rows, liftSlots(maxes.rows, exercises, now), unit, now), unit);
  }, [maxes, exercises, unit]);

  const weight = useMemo(
    () => (bodyweight.status === "ready" ? bodyweightFrame(bodyweight.rows, unit) : null),
    [bodyweight, unit],
  );

  if (loading) return <StatsSkeleton />;

  const failed = maxes.status === "failed" || bodyweight.status === "failed";
  if (!lifts && !weight && !failed) return <EmptyStats />;

  const slides: CarouselSlide[] = [
    {
      key: "best-lifts",
      label: "best lifts",
      render: (animate) =>
        lifts ? (
          <BestLiftsSlide frame={lifts} unit={unit} animate={animate} />
        ) : maxes.status === "failed" ? (
          <FailedSlide title="Best lifts" href="/me/stats" />
        ) : (
          <EmptySlide
            title="Best lifts"
            href="/me/stats"
            body="No best lifts yet. Add your current squat, bench and deadlift and your progress will show up here."
            action="Add your best lifts"
            actionHref="/me/stats"
          />
        ),
    },
    {
      key: "bodyweight",
      label: "bodyweight",
      render: (animate) =>
        weight ? (
          <BodyweightSlide frame={weight} unit={unit} animate={animate} />
        ) : bodyweight.status === "failed" ? (
          <FailedSlide title="Bodyweight" href="/bodyweight" />
        ) : (
          <EmptySlide
            title="Bodyweight"
            href="/bodyweight"
            body="No weigh-ins yet. Log one and your 7-day average will show up here."
            action="Log a first weigh-in"
            actionHref="/bodyweight"
          />
        ),
    },
  ];

  return (
    <>
      <ChartStyles />
      <StatsCarousel slides={slides} />
    </>
  );
}
