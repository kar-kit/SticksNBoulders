import type { AnyEmailTemplate } from "./kit";
import { athleteRepliedTemplate } from "./templates/athlete-replied";
import { athleteWelcomeTemplate } from "./templates/athlete-welcome";
import { autoReplyTemplate } from "./templates/auto-reply";
import { clipsReadyTemplate } from "./templates/clips-ready";
import { coachAthleteJoinedTemplate } from "./templates/coach-athlete-joined";
import { coachCommentedTemplate } from "./templates/coach-commented";
import { kitGalleryTemplate } from "./templates/kit-gallery";
import { notificationTemplate } from "./templates/notification";
import { programUpdatedTemplate } from "./templates/program-updated";
import { weeklySummaryTemplate } from "./templates/weekly-summary";
import { workoutCompletedTemplate } from "./templates/workout-completed";

/**
 * Every email template, in one list. The dashboard preview, the offline render
 * script and the registry tests (registry.test.ts) all read this and nothing
 * else, so a template appears everywhere once it is here.
 *
 * To add one: write `templates/<id>.ts` exporting a definition (docs/email-kit.md),
 * then add its import and its entry below. Keep both lists in file-name order,
 * and add yours at its own place in the order rather than at the end: two people
 * adding a template then edit different lines, and git merges them without a
 * conflict. (If it does conflict, keep both lines.)
 */
export const EMAIL_TEMPLATES: readonly AnyEmailTemplate[] = [
  athleteRepliedTemplate,
  athleteWelcomeTemplate,
  autoReplyTemplate,
  clipsReadyTemplate,
  coachAthleteJoinedTemplate,
  coachCommentedTemplate,
  kitGalleryTemplate,
  notificationTemplate,
  programUpdatedTemplate,
  weeklySummaryTemplate,
  workoutCompletedTemplate,
];

export function findTemplate(id: string): AnyEmailTemplate | undefined {
  return EMAIL_TEMPLATES.find((t) => t.id === id);
}
