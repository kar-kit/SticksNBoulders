import { renderAutoReply, type RenderedEmail } from "./auto-reply";
import { AUTO_REPLY, NOTIFICATION } from "./copy";
import { renderNotification, type NotificationLead } from "./notification";

/**
 * What the dashboard's template preview shows, and how.
 *
 * The preview renders the real templates (the same functions the sender calls)
 * with sample data and with the assets served from the dashboard itself, so
 * looking at an email fetches nothing from the public site and sends nothing
 * anywhere. It is read only: there is no send button here on purpose.
 */

export type PreviewId = "auto-reply" | "notification";
export type Scheme = "light" | "dark";

export interface PreviewTemplate {
  id: PreviewId;
  title: string;
  /** Who gets it, in words. */
  audience: string;
  /** The schemes the template has a design for. The dashboard disables the others. */
  schemes: readonly Scheme[];
  /** The hidden line a client shows after the subject in the inbox list. */
  preheader: string;
  note: string;
}

export const PREVIEW_TEMPLATES: readonly PreviewTemplate[] = [
  {
    id: "auto-reply",
    title: "Auto-reply",
    audience: "The person who asked for access",
    schemes: ["dark"],
    preheader: AUTO_REPLY.preheader,
    note: "Like the product. The hero animates, and its first frame is already the finished picture. Replay restarts the animation.",
  },
  {
    id: "notification",
    title: "Notification",
    audience: "Joey, one per request",
    schemes: ["light", "dark"],
    preheader: NOTIFICATION.preheader,
    note: "Plain, system fonts, no images. Follows the reader's light or dark setting.",
  },
];

/** Where the dashboard serves the email assets (hero, fonts) from. */
export const PREVIEW_ASSET_DIR = "/emails/assets";

export const SAMPLE_LEAD: NotificationLead = {
  email: "coach@example.com",
  athletes: "6-15",
  source: "hero",
  createdAt: "2026-12-09T18:42:00.000Z",
  consentVersion: "2026-12-09",
};

export const SAMPLE_REPLY_TO = "hello@example.com";

export interface Preview extends RenderedEmail {
  template: PreviewTemplate;
}

export function isPreviewId(value: string): value is PreviewId {
  return PREVIEW_TEMPLATES.some((t) => t.id === value);
}

export function isScheme(value: string | null | undefined): value is Scheme {
  return value === "light" || value === "dark";
}

/**
 * Makes a template's own dark-mode rules apply (or not) regardless of the
 * browser's setting, so a preview can show both. It swaps the media query the
 * template wrote, which is exactly what the reader's client would evaluate;
 * the template itself is untouched.
 */
export function forceScheme(html: string, scheme: Scheme | null): string {
  if (scheme === null) return html;
  return html.replaceAll("@media (prefers-color-scheme: dark)", scheme === "dark" ? "@media all" : "@media not all");
}

export function renderPreview(id: PreviewId, scheme: Scheme | null = null): Preview {
  const template = PREVIEW_TEMPLATES.find((t) => t.id === id)!;
  const mail =
    id === "auto-reply"
      ? renderAutoReply({ assetDir: PREVIEW_ASSET_DIR, replyTo: SAMPLE_REPLY_TO })
      : renderNotification(SAMPLE_LEAD);
  return { ...mail, html: forceScheme(mail.html, scheme), template };
}
