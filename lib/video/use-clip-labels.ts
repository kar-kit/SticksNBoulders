"use client";

import { useEffect, useMemo, useState } from "react";
import { useExerciseLibrary } from "@/lib/exercises/library-context";
import type { ClipRowFacts } from "./parked-copy";
import { fetchSetFacts, type SetFacts } from "./set-facts";

/**
 * Names waiting clips: `labelFor(setId, startedAt)` gives the exercise, set
 * number and day a row prints. The set is read from the server once per set
 * (set-facts.ts); until that answers, offline, or if the set is gone, the row
 * falls back to the day the upload started and a plain "A clip".
 */
export function useClipLabels(
  athleteId: string,
  setIds: readonly string[],
): {
  labelFor: (setId: string, startedAt: number | null | undefined) => ClipRowFacts;
  /** The set was found on the server. False while unread, offline, or when the set is gone. */
  hasSet: (setId: string) => boolean;
} {
  const { state: library } = useExerciseLibrary();
  const [facts, setFacts] = useState<ReadonlyMap<string, SetFacts>>(new Map());
  // A stable key, so a new array with the same ids does not read the server again.
  const key = [...new Set(setIds)].sort().join("|");

  useEffect(() => {
    if (!athleteId || key === "") return;
    let cancelled = false;
    void fetchSetFacts(athleteId, key.split("|")).then((found) => {
      if (!cancelled) setFacts(found);
    });
    return () => {
      cancelled = true;
    };
  }, [athleteId, key]);

  const names = useMemo(() => new Map(library.exercises.map((exercise) => [exercise.id, exercise.name])), [library.exercises]);

  return {
    labelFor: (setId, startedAt) => {
      const known = facts.get(setId);
      return {
        exerciseName: known ? names.get(known.exerciseId) : undefined,
        setNumber: known?.setNumber ?? undefined,
        at: known?.loggedAt ?? startedAt ?? null,
      };
    },
    hasSet: (setId) => facts.has(setId),
  };
}
