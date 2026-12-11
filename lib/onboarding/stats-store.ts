"use client";

import { fetchLatestBodyweight, logBodyweight } from "@/lib/bodyweight/store";
import { dayKey } from "@/lib/bodyweight/bodyweight";
import { fetchExerciseLibrary } from "@/lib/exercises/library";
import { healthHeldFor } from "@/lib/legal/health-gate-client";
import { ensureMyProfile, saveProfile } from "@/lib/profile/profile-store";
import type { Profile } from "@/lib/profile/profile";
import { fetchReferenceMaxes, MaxExistsError, reportMax } from "@/lib/strength/reference-max-store";
import { liftSlots, type LiftSlot, type StatsField, type StatsPlan } from "./stats";

/**
 * Reading and writing the best-lifts, sex and bodyweight step. The decisions
 * are in ./stats.ts; this is the network half.
 *
 * Every write goes through a path that already exists and already guards
 * itself: a max through POST /api/reference-max (which refuses a lift that has
 * any row, and anyone but the athlete), sex through `saveProfile`, a weigh-in
 * through `logBodyweight` (which refuses without the health consent). Nothing
 * here bypasses the health gate or writes around it.
 */

/** Whether the health consent is held. "unknown" is a read that failed: treated as closed, said differently. */
export type HealthOpen = "open" | "closed" | "unknown";

export interface StatsContext {
  profile: Profile;
  slots: LiftSlot[];
  health: HealthOpen;
  /** The latest weigh-in, when there is one and the consent lets us look. */
  latestWeightKg: number | null;
}

/**
 * With the consent flow off there is no consent step, so "you have not agreed"
 * would be false and asking would collect health data with no stated basis
 * (Mr. Mackey, 11 Dec 2026): say "unknown" and ask nothing. The condition is
 * written inline, as in health-gate-client, so the bundler folds it.
 */
export async function healthState(userId: string): Promise<HealthOpen> {
  if (process.env.NEXT_PUBLIC_CONSENT_FLOW !== "on") return "unknown";
  try {
    return (await healthHeldFor(userId)) ? "open" : "closed";
  } catch {
    return "unknown";
  }
}

/**
 * Everything the step needs to decide what to ask, in one round.
 *
 * The maxes, the library and the profile must all load, or this throws: the
 * rule that a lift with a row is never asked about cannot be kept without
 * having read the rows, so a failed read skips the step rather than guessing.
 * The weigh-in is only looked up while the consent is held, so a withheld
 * athlete's bodyweight is not even read here.
 */
export async function loadStatsContext(userId: string): Promise<StatsContext> {
  const [profile, entries, exercises, health] = await Promise.all([
    ensureMyProfile(),
    fetchReferenceMaxes(userId),
    fetchExerciseLibrary(userId),
    healthState(userId),
  ]);
  if (!profile) throw new Error("no profile");

  let latestWeightKg: number | null = null;
  if (health === "open") {
    // A failed weigh-in read leaves the field on offer; the write path is the
    // check that matters, and a second weigh-in on one day replaces the first.
    latestWeightKg = (await fetchLatestBodyweight(userId).catch(() => null))?.weightKg ?? null;
  }

  return { profile, slots: liftSlots(entries, exercises, new Date()), health, latestWeightKg };
}

export interface SaveOutcome {
  /** Fields that could not be saved. The rest were. */
  failed: StatsField[];
  /** Lifts that gained a row between the read and the write, so nothing was written for them. */
  alreadySet: StatsField[];
}

/**
 * Writes what was asked, each part on its own: one failing never blocks the
 * others, and none of them blocks the athlete from carrying on.
 */
export async function saveStats(userId: string, plan: StatsPlan, slots: readonly LiftSlot[]): Promise<SaveOutcome> {
  const failed: StatsField[] = [];
  const alreadySet: StatsField[] = [];
  const jobs: Promise<void>[] = [];

  for (const { lift, valueKg } of plan.maxes) {
    const slot = slots.find((s) => s.lift === lift);
    if (!slot) continue;
    jobs.push(
      reportMax({ athleteId: userId, exerciseId: slot.exerciseId, valueKg }).then(
        () => undefined,
        (error: unknown) => {
          if (error instanceof MaxExistsError) alreadySet.push(lift);
          else failed.push(lift);
        },
      ),
    );
  }

  if (plan.sex) {
    jobs.push(
      saveProfile(userId, { sex: plan.sex }).catch(() => {
        failed.push("sex");
      }),
    );
  }

  if (plan.bodyweight) {
    const { value, unit } = plan.bodyweight;
    jobs.push(
      logBodyweight(userId, value, dayKey(), unit).then(
        (outcome) => {
          if (!outcome.ok) failed.push("bodyweight");
        },
        () => {
          failed.push("bodyweight");
        },
      ),
    );
  }

  await Promise.all(jobs);
  return { failed, alreadySet };
}
