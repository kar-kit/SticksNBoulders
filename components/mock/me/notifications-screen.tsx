"use client";

import { useState } from "react";
import {
  BellIcon,
  CalendarSummaryIcon,
  CheckCircleIcon,
  ClockIcon,
  ExitIcon,
  FeedbackIcon,
  PlayIcon,
} from "./me-icons";
import { Group, SubHeader, SwitchRow, NavRow } from "./me-ui";

/** /mock/me/notifications */
export function NotificationsScreen() {
  const [push, setPush] = useState({ comments: true, sessions: true, reminders: false });
  const [email, setEmail] = useState({ completed: false, clips: true, weekly: true });
  const [unsubscribed, setUnsubscribed] = useState(false);

  const allOff = () => {
    setEmail({ completed: false, clips: false, weekly: false });
    setUnsubscribed(true);
  };

  return (
    <div className="pt-8 flex flex-1 flex-col gap-5 pb-6">
      <SubHeader title="Notifications" />

      <Group label="Push notifications">
        <SwitchRow
          icon={<FeedbackIcon />}
          label="Coach comments"
          hint="When Ruairi comments on a set or a clip."
          checked={push.comments}
          onChange={(v) => setPush({ ...push, comments: v })}
        />
        <SwitchRow
          icon={<BellIcon />}
          label="New sessions"
          hint="When your coach adds or changes a session."
          checked={push.sessions}
          onChange={(v) => setPush({ ...push, sessions: v })}
        />
        <SwitchRow
          icon={<ClockIcon />}
          label="Reminders"
          hint="A nudge on training days you haven’t logged."
          checked={push.reminders}
          onChange={(v) => setPush({ ...push, reminders: v })}
        />
      </Group>

      <Group
        label="Email"
        note="Sent from messages@sticksnboulders.co.uk to joey@example.com."
      >
        <SwitchRow
          icon={<CheckCircleIcon />}
          label="Workout completed"
          checked={email.completed}
          onChange={(v) => {
            setUnsubscribed(false);
            setEmail({ ...email, completed: v });
          }}
        />
        <SwitchRow
          icon={<PlayIcon />}
          label="Clip comments"
          checked={email.clips}
          onChange={(v) => {
            setUnsubscribed(false);
            setEmail({ ...email, clips: v });
          }}
        />
        <SwitchRow
          icon={<CalendarSummaryIcon />}
          label="Weekly summary"
          hint="On by default. Sent on Sunday evening."
          checked={email.weekly}
          onChange={(v) => {
            setUnsubscribed(false);
            setEmail({ ...email, weekly: v });
          }}
        />
        <NavRow
          icon={<ExitIcon />}
          label="Unsubscribe from all"
          hint={unsubscribed ? "Done" : undefined}
          onClick={allOff}
        />
      </Group>
    </div>
  );
}
