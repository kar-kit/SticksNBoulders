"use client";

import { EmailSettings } from "@/components/profile/email-settings";
import { useScrollToHash } from "@/components/profile/hash-scroll";
import { NotificationSettings } from "@/components/profile/notification-settings";
import { SubHeader } from "@/components/profile/settings-list";
import { canCoach } from "@/lib/auth/mode";
import { useSession } from "@/lib/auth/session-context";

/**
 * Me, Notifications: push for coaches (nothing notifies an athlete by push
 * yet, so offering them a switch would be a switch that does nothing), email
 * for everyone.
 *
 * The footer of every email lands on the Email section here, through
 * /me/email -> /me/notifications#email; `useScrollToHash` brings it into view.
 */
export function NotificationsScreen() {
  const { state } = useSession();
  useScrollToHash();
  if (state.status !== "signed-in") return null;
  const coaching = canCoach(state.prefs, state.coach.isCoach);

  return (
    <div className="pt-8 flex flex-col gap-5 pb-6">
      <SubHeader title="Notifications" />
      {coaching ? <NotificationSettings userId={state.user.id} /> : null}
      <EmailSettings email={state.user.email} isCoach={coaching} />
    </div>
  );
}
