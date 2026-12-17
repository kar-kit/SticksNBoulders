"use client";

import { lazy, Suspense } from "react";
import { useRecordMode, useSession } from "@/lib/auth/session-context";
import { ClipPrompts } from "@/components/video/clip-prompts";
import { ExerciseLibraryProvider } from "@/lib/exercises/library-context";
import { TrainingSessionProvider } from "@/lib/logging/session-context";
import { UnitsProvider } from "@/lib/profile/units-context";

/**
 * The things every athlete screen needs loaded once, not per screen: the
 * exercise library, whether a session is running, and the weight unit every
 * load is typed and read in.
 *
 * Mounted inside the shell rather than in it, so the shell stays a layout
 * component with nothing to fetch -- and so its tests keep rendering without a
 * network. The shell only renders children when somebody is signed in, so
 * these never fetch for a signed-out visitor.
 *
 * Also where the athlete side records itself as the side in use, so the next
 * sign-in opens here (last-used wins; lib/auth/mode.ts).
 */
/**
 * The re-consent screen (docs/consent.md), only when NEXT_PUBLIC_CONSENT_FLOW
 * is "on". The condition is written out here, not behind a helper, so the
 * bundler folds it at build time and, with the flag unset, the import below
 * is never followed: no chunk, nothing new in /today's precache.
 */
const ConsentGate =
  process.env.NEXT_PUBLIC_CONSENT_FLOW === "on" ? lazy(() => import("@/components/consent/consent-gate")) : null;

export function AthleteProviders({ children }: { children: React.ReactNode }) {
  const { state } = useSession();
  useRecordMode("athlete");
  const athleteId = state.status === "signed-in" ? state.user.id : null;

  return (
    <UnitsProvider userId={athleteId}>
      <ExerciseLibraryProvider userId={athleteId}>
        <TrainingSessionProvider athleteId={athleteId}>
          {children}
          {ConsentGate && athleteId ? (
            <Suspense fallback={null}>
              <ConsentGate userId={athleteId} />
            </Suspense>
          ) : null}
          {/* The waiting popup (and, with it, the removal notice): inside the training
              provider, which tells it whether a session is in progress. */}
          {athleteId ? <ClipPrompts athleteId={athleteId} /> : null}
        </TrainingSessionProvider>
      </ExerciseLibraryProvider>
    </UnitsProvider>
  );
}
