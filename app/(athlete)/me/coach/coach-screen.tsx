"use client";

import { CoachLink } from "@/components/coach/coach-link";
import { InviteCodePanel } from "@/components/coach/invite-code";
import { ContentRow, Group, NavRow, SubHeader } from "@/components/profile/settings-list";
import { SuggestionModeNote } from "@/components/profile/suggestion-mode-note";
import { KeyIcon, PeopleIcon, WhistleIcon } from "@/components/ui/settings-icons";
import { COACH_HOME } from "@/lib/auth/destinations";
import { canCoach } from "@/lib/auth/mode";
import { useSession } from "@/lib/auth/session-context";

/**
 * Me, Coach: everything about the coach relationship in one place.
 *
 * Your coach (link or unlink, with the consent sentences CoachLink states),
 * and, for anyone who coaches, the invite code and the way to the roster.
 * Load suggestions is the existing note: an athlete is told when their coach
 * holds suggestions, a coach is told where the switch is (per athlete, in
 * coach mode). Sections that do not apply are absent, not greyed out: an
 * athlete with no coach sees the link-a-coach entry and nothing else.
 */
export function CoachScreen() {
  const { state } = useSession();
  if (state.status !== "signed-in") return null;
  const coaching = canCoach(state.prefs, state.coach.isCoach);
  const athletes = state.coach.athleteIds.length;

  return (
    <div className="pt-8 flex flex-col gap-5 pb-6">
      <SubHeader title="Coach" />

      <Group label="Your coach">
        <ContentRow icon={<WhistleIcon />} className="min-h-[60px]">
          <CoachLink labelled={false} />
        </ContentRow>
      </Group>

      {coaching ? (
        <Group label="Invite code" note="Athletes enter this to link to you.">
          <ContentRow icon={<KeyIcon />}>
            <InviteCodePanel labelled={false} />
          </ContentRow>
        </Group>
      ) : null}

      <SuggestionModeNote athleteId={state.user.id} isCoach={state.coach.isCoach} />

      {coaching ? (
        <Group label="Athletes">
          <NavRow
            icon={<PeopleIcon />}
            href={COACH_HOME}
            label="Roster"
            hint={`${athletes} linked`}
          />
        </Group>
      ) : null}
    </div>
  );
}
