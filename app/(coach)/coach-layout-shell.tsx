"use client";

import { lazy, Suspense, useEffect, useState } from "react";
import { CoachShell, type CoachAthlete } from "@/components/shell/coach-shell";
import { fetchAthleteNames } from "@/lib/auth/athletes";
import { fetchProfile } from "@/lib/profile/profile-store";
import { useRecordMode, useSession } from "@/lib/auth/session-context";
import { fetchClips, fetchReviews, subscribeToClips } from "@/lib/review/queue-store";
import { CoachRepliesProvider, useCoachReplies } from "@/lib/review/coach-replies-context";
import { stillReviewed } from "@/lib/review/queue";
import { browserAppwrite } from "@/appwrite/browser-client";

/**
 * Loads the athlete rail for the coach shell.
 *
 * The rail is the same on every coach screen, so it is fetched here once rather
 * than by each page.
 *
 * The Review badge is counted from the same two reads the queue itself uses, so
 * the number beside the nav and the number of clips on the screen cannot
 * disagree. A badge that says seven over a queue of four is worse than no badge:
 * it sends a coach looking for work that is not there.
 *
 * The Replies badge (F26) comes from the provider mounted here, which every
 * coach screen shares, so opening a thread anywhere clears the same number
 * the nav shows. It listens to `set_comments` and the coach's own
 * `thread_reads`, never to the clip queue: a reply on a clip he has already
 * cleared surfaces under Replies and does not put the clip back in Review
 * (docs/replies.md).
 *
 * Mounting it records coach as the side in use, whether the coach arrived by
 * the switch or by a link (last-used wins; lib/auth/mode.ts).
 */
/** As in app/(athlete)/providers.tsx: folded away at build time with the flag unset. */
const ConsentGate =
  process.env.NEXT_PUBLIC_CONSENT_FLOW === "on" ? lazy(() => import("@/components/consent/consent-gate")) : null;

export function CoachLayoutShell({ children }: { children: React.ReactNode }) {
  const { state } = useSession();
  useRecordMode("coach");
  const [athletes, setAthletes] = useState<CoachAthlete[]>([]);
  const [reviewCount, setReviewCount] = useState(0);

  const athleteIds = state.status === "signed-in" ? state.coach.athleteIds : null;
  const coachId = state.status === "signed-in" ? state.user.id : null;

  // The coach's own profile, read once, so their picture is in the registry
  // for the header. A read and not `ensureMyProfile`: the welcome screen
  // already wrote it, and the coach side has no reason to create one.
  useEffect(() => {
    if (coachId) void fetchProfile(coachId).catch(() => {});
  }, [coachId]);

  useEffect(() => {
    if (!athleteIds || athleteIds.length === 0) return;
    let cancelled = false;
    // An empty rail is a worse outcome than a stale one, but a failed lookup
    // must not blank the whole coach side.
    void fetchAthleteNames(athleteIds)
      .then((found) => {
        if (!cancelled) setAthletes(found);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [athleteIds]);

  useEffect(() => {
    if (!coachId || !athleteIds || athleteIds.length === 0) return;
    let cancelled = false;

    const count = async () => {
      const [clips, reviews] = await Promise.all([fetchClips(athleteIds), fetchReviews(coachId)]);
      const reviewed = stillReviewed(clips, reviews);
      if (!cancelled) setReviewCount(clips.filter((clip) => !reviewed.has(clip.id)).length);
    };

    void count().catch(() => {});
    // Live, like the queue: a clip arriving while the coach is on the Roster
    // should change the badge, which is the whole reason the badge is in the
    // nav rather than on the Review screen.
    try {
      const { databaseId } = browserAppwrite();
      const stop = subscribeToClips(databaseId, () => {
        void count().catch(() => {});
      });
      return () => {
        cancelled = true;
        stop();
      };
    } catch {
      return () => {
        cancelled = true;
      };
    }
  }, [athleteIds, coachId]);

  // Order 16.6: filtered against the session rather than trusted. Both effects
  // above return early at zero athletes, so without this the last athlete to
  // unlink would stay in the rail, badge and all, until a reload.
  const linkedNow = new Set(athleteIds ?? []);
  const rail = athletes.filter((athlete) => linkedNow.has(athlete.id));
  const badge = linkedNow.size > 0 ? reviewCount : 0;

  return (
    <CoachRepliesProvider coachId={coachId} athleteIds={athleteIds}>
      <ShellWithReplies athletes={rail} reviewCount={badge} linked={linkedNow.size > 0}>
        {children}
        {ConsentGate && coachId ? (
          <Suspense fallback={null}>
            <ConsentGate userId={coachId} />
          </Suspense>
        ) : null}
      </ShellWithReplies>
    </CoachRepliesProvider>
  );
}

/** Reads the provider it sits under, which the layout above cannot. */
function ShellWithReplies({
  athletes,
  reviewCount,
  linked,
  children,
}: {
  athletes: CoachAthlete[];
  reviewCount: number;
  linked: boolean;
  children: React.ReactNode;
}) {
  const { unreadCount } = useCoachReplies();
  return (
    <CoachShell athletes={athletes} reviewCount={reviewCount} repliesCount={linked ? unreadCount : 0}>
      {children}
    </CoachShell>
  );
}
