import { NOTIFICATION } from "../copy";
import { defineEmail } from "../kit";
import { renderNotification, type NotificationLead } from "../notification";

export const SAMPLE_LEAD: NotificationLead = {
  email: "coach@example.com",
  athletes: "6-15",
  source: "hero",
  createdAt: "2026-12-09T18:42:00.000Z",
  consentVersion: "2026-12-09",
};

/** The notification to Joey. It predates the kit and keeps its own plain layout, so this file only registers it. */
export const notificationTemplate = defineEmail<NotificationLead>({
  id: "notification",
  title: "Notification",
  audience: "owner",
  sentTo: "Joey, one per request",
  schemes: ["light", "dark"],
  note: "Plain, system fonts, no images. Follows the reader's light or dark setting.",
  preheader: () => NOTIFICATION.preheader,
  samples: [{ id: "default", label: "Default", data: SAMPLE_LEAD }],
  render: (data) => renderNotification(data),
});
