"use client";

import { useCallback, useEffect, useState } from "react";
import type { BodyweightEntry } from "@/lib/bodyweight/bodyweight";
import { fetchBodyweight } from "@/lib/bodyweight/store";
import type { EstimatedWeek, ReferenceMaxEntry } from "@/lib/strength/reference-max";
import { fetchEstimatedWeeks, fetchReferenceMaxes } from "@/lib/strength/reference-max-store";

/**
 * What the Home stats carousel and the Bodyweight tile read: the athlete's
 * reference maxes (the source behind Me, Best lifts), their weekly e1RM off the
 * rollups (the line on Best lifts, and the number percentages are priced from)
 * and their weigh-ins (the source behind /bodyweight). Three reads,
 * independent: one failing leaves the others showing, and a failed read says
 * so in its slide instead of pretending there is no data.
 */
export type Source<T> = { status: "loading" } | { status: "ready"; rows: T[] } | { status: "failed" };

export interface HomeStats {
  maxes: Source<ReferenceMaxEntry>;
  /** One row per lift per week: the best e1RM that week. */
  estimates: Source<EstimatedWeek>;
  bodyweight: Source<BodyweightEntry>;
  /** Folds a weigh-in just saved from the sheet into what is on screen. */
  addWeighIn: (entry: BodyweightEntry) => void;
}

export function useHomeStats(athleteId: string | null): HomeStats {
  const [maxes, setMaxes] = useState<Source<ReferenceMaxEntry>>({ status: "loading" });
  const [estimates, setEstimates] = useState<Source<EstimatedWeek>>({ status: "loading" });
  const [bodyweight, setBodyweight] = useState<Source<BodyweightEntry>>({ status: "loading" });

  useEffect(() => {
    if (!athleteId) return;
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setMaxes({ status: "loading" });
      setEstimates({ status: "loading" });
      setBodyweight({ status: "loading" });
      fetchReferenceMaxes(athleteId).then(
        (rows) => !cancelled && setMaxes({ status: "ready", rows }),
        () => !cancelled && setMaxes({ status: "failed" }),
      );
      fetchEstimatedWeeks(athleteId).then(
        (rows) => !cancelled && setEstimates({ status: "ready", rows }),
        () => !cancelled && setEstimates({ status: "failed" }),
      );
      fetchBodyweight(athleteId).then(
        (rows) => !cancelled && setBodyweight({ status: "ready", rows }),
        () => !cancelled && setBodyweight({ status: "failed" }),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [athleteId]);

  const addWeighIn = useCallback((entry: BodyweightEntry) => {
    setBodyweight((prev) => {
      const rows = prev.status === "ready" ? prev.rows : [];
      // A second weigh-in on the same morning corrects the first (logBodyweight).
      return { status: "ready", rows: [entry, ...rows.filter((r) => r.measuredOn !== entry.measuredOn)] };
    });
  }, []);

  return { maxes, estimates, bodyweight, addWeighIn };
}
