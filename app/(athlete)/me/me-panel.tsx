"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { TempCoachModeChip } from "@/components/profile/temp-coach-mode-chip";
import { TrainingSettings } from "@/components/profile/training-settings";
import { PhotoSettings } from "@/components/profile/photo-settings";
import { ConnectionsLink } from "@/components/profile/connections-link";
import { Group, NavRow } from "@/components/profile/settings-list";
import { CallInSick } from "@/components/sick/call-in-sick";
import { Button } from "@/components/ui/button";
import { BellIcon, DumbbellIcon, ExitIcon, ShieldIcon, WhistleIcon } from "@/components/ui/settings-icons";
import { signOut } from "@/lib/auth/session";
import { useSession } from "@/lib/auth/session-context";
import { canCoach } from "@/lib/auth/mode";
import { fetchMyCoach } from "@/lib/coach/link-store";
import { useFeedbackBadge } from "@/lib/review/feedback-context";
import { hasUnsynced } from "@/lib/offline/client";
import { meHashTarget } from "@/lib/ui/me-routes";

/**
 * Me: who is signed in, and the doors to everything else.
 *
 * The page itself is short on purpose. A large round photo that is the photo
 * button, then Training (name, sex, units, My exercises), then one row each
 * for Coach, Notifications, Privacy and data, and Connections (only for the
 * accounts the server allows). The settings that used to run down this page
 * live on those four sub-pages: /me/coach, /me/notifications, /me/privacy and
 * /me/connections.
 *
 * Best lifts and Bodyweight are not rows here any more: they are Home's
 * stats graph (docs in the UI build brief, 2026-12-11), and /me/stats and
 * /bodyweight still work.
 *
 * Old anchors keep landing somewhere right. Every email footer links to
 * /me/email, which redirects to /me/notifications#email (app/(athlete)/me/email).
 * An old bookmark or link to `/me#email` or `/me#best-lifts` is sent on here,
 * on the client, by `meHashTarget`.
 */
export function MePanel() {
  const router = useRouter();
  const { state, refresh } = useSession();
  const feedback = useFeedbackBadge();

  // Anchors that used to be sections of this page. A fragment never reaches
  // the server, so the move has to happen here, on mount and on a later
  // hash change. `replace`, so Back does not land on the redirecting URL.
  useEffect(() => {
    const move = () => {
      const target = meHashTarget(window.location.hash);
      if (target) router.replace(target);
    };
    move();
    window.addEventListener("hashchange", move);
    return () => window.removeEventListener("hashchange", move);
  }, [router]);

  const [coachName, setCoachName] = useState<string | null | undefined>(undefined);
  const userId = state.status === "signed-in" ? state.user.id : null;
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    void fetchMyCoach()
      .then((coach) => {
        if (!cancelled) setCoachName(coach ? coach.coachName || "Your coach" : null);
      })
      .catch(() => {
        // No signal is not "no coach": leave the row neutral.
        if (!cancelled) setCoachName(undefined);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  if (state.status !== "signed-in") return null;
  const coaching = canCoach(state.prefs, state.coach.isCoach);
  const athletes = state.coach.athleteIds.length;

  return (
    <div className="pt-8 flex flex-col gap-5 pb-6">
      <header className="-mt-2 flex min-h-[44px] items-center justify-between gap-3">
        <h1 className="m-0 text-display font-semibold">Me</h1>
        <TempCoachModeChip />
      </header>

      <PhotoSettings variant="hero" userId={state.user.id} name={state.user.name} email={state.user.email} />

      <TrainingSettings>
        {/* The lifts this athlete typed into existence, which until now could
            only be seen in the typeahead and never corrected. */}
        <NavRow icon={<DumbbellIcon />} href="/me/exercises" label="My exercises" hint="Rename & tidy" />
      </TrainingSettings>

      <Group label="Coach">
        <NavRow
          icon={<WhistleIcon />}
          href="/me/coach"
          label={coachName === null && !coaching ? "Link a coach" : "Coach"}
          hint={coachName ? coachName : coaching && athletes > 0 ? `${athletes} athlete${athletes === 1 ? "" : "s"}` : undefined}
        />
      </Group>

      <Group label="Settings">
        <NavRow icon={<BellIcon />} href="/me/notifications" label="Notification settings" />
        <NavRow icon={<ShieldIcon />} href="/me/privacy" label="Privacy and data" />
        {/* F29. Read API tokens, for the user ids on API_TOKEN_USER_IDS only;
            the row asks the server and stays hidden for everyone else. */}
        <ConnectionsLink userId={state.user.id} />
      </Group>

      {/* F31, moved here from Home. Absent without a coach; a call-in already
          made still shows. The consent gate on the note is inside it. */}
      <CallInSick athleteId={state.user.id} hasCoach={feedback.hasCoach} variant="row" />

      <SignOutButton
        onSignOut={async () => {
          await signOut();
          // Told before navigating, or sign-in reads a stale session and sends
          // them straight back into the app they just left.
          await refresh();
          router.replace("/sign-in");
        }}
      />
    </div>
  );
}

/**
 * Sign out, with a word first if training is still waiting to sync.
 *
 * Nothing is lost by signing out -- the queue holds it for this athlete -- but
 * it only sends once they sign in on this phone again. On a borrowed phone
 * that may be never, and that is worth one extra tap to know.
 */
export function SignOutButton({ onSignOut }: { onSignOut: () => Promise<void> }) {
  const [warning, setWarning] = useState(false);

  if (warning) {
    return (
      <div role="alert" className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
        <p className="m-0 text-body">
          Some of your training hasn&rsquo;t synced yet. It stays on this phone and sends the next time you
          sign in here.
        </p>
        <div className="flex gap-3">
          <Button block variant="secondary" onClick={() => setWarning(false)}>
            Stay signed in
          </Button>
          <Button block onClick={() => void onSignOut()}>
            Sign out anyway
          </Button>
        </div>
      </div>
    );
  }

  return (
    <Button
      variant="secondary"
      block
      className="gap-2"
      onClick={async () => {
        if (hasUnsynced()) {
          setWarning(true);
          return;
        }
        await onSignOut();
      }}
    >
      <ExitIcon width={18} height={18} />
      Sign out
    </Button>
  );
}
