import { SITE_URL } from "../config";
import type { RenderedEmail } from "./auto-reply";
import { AUDIENCES, type Audience, type EmailContext, type Scheme } from "./kit";
import { EMAIL_TEMPLATES, findTemplate } from "./registry";

/**
 * What the dashboard's template preview shows, and how.
 *
 * The preview renders the real templates (the same functions the sender calls)
 * with sample data and with the assets served from the dashboard itself, so
 * looking at an email fetches nothing from the public site and sends nothing
 * anywhere. It is read only: there is no send button here on purpose.
 *
 * The list comes from registry.ts. Nothing here names a template.
 */

export type { Scheme };
export type PreviewId = string;

export interface PreviewSample {
  id: string;
  label: string;
  /** The inbox preview line for this sample's data. */
  preheader: string;
}

export interface PreviewTemplate {
  id: PreviewId;
  title: string;
  /** Who gets it, in words. */
  audience: string;
  /** The audience group it is listed under. */
  group: Audience;
  /** The schemes the template has a design for. The dashboard disables the others. */
  schemes: readonly Scheme[];
  /** The hidden line a client shows after the subject in the inbox list, for the first sample. */
  preheader: string;
  note: string;
  samples: readonly PreviewSample[];
}

/** Where the dashboard serves the email assets (hero, fonts, preview fixtures) from. */
export const PREVIEW_ASSET_DIR = "/emails/assets";

/** The context the preview renders in: assets from the dashboard, links to the real app (nothing is fetched from it). */
export const PREVIEW_CONTEXT: EmailContext = { assetDir: PREVIEW_ASSET_DIR, appUrl: SITE_URL };

const groupOrder = (audience: Audience) => AUDIENCES.findIndex((a) => a.id === audience);

export const PREVIEW_TEMPLATES: readonly PreviewTemplate[] = [...EMAIL_TEMPLATES]
  .sort((a, b) => groupOrder(a.audience) - groupOrder(b.audience))
  .map((t) => ({
    id: t.id,
    title: t.title,
    audience: t.sentTo,
    group: t.audience,
    schemes: t.schemes,
    preheader: t.preheader(t.samples[0].data),
    note: t.note,
    samples: t.samples.map((s) => ({ id: s.id, label: s.label, preheader: t.preheader(s.data) })),
  }));

/** The groups that have at least one template, in display order. */
export const PREVIEW_GROUPS: ReadonlyArray<{ id: Audience; label: string }> = AUDIENCES.filter((a) => PREVIEW_TEMPLATES.some((t) => t.group === a.id));

export { SAMPLE_LEAD } from "./templates/notification";
export { SAMPLE_REPLY_TO } from "./templates/auto-reply";

export interface Preview extends RenderedEmail {
  template: PreviewTemplate;
}

export function isPreviewId(value: string): value is PreviewId {
  return findTemplate(value) !== undefined;
}

export function isPreviewSample(id: string, sample: string): boolean {
  return findTemplate(id)?.samples.some((s) => s.id === sample) ?? false;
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

/** Renders one sample (the first when none is named) in the preview's context. Throws for an id or sample that is not registered: check with isPreviewId and isPreviewSample first. */
export function renderPreview(id: PreviewId, scheme: Scheme | null = null, sample: string | null = null, ctx: EmailContext = PREVIEW_CONTEXT): Preview {
  const registered = findTemplate(id);
  const template = PREVIEW_TEMPLATES.find((t) => t.id === id);
  if (!registered || !template) throw new Error(`no email template "${id}"`);
  const chosen = sample === null ? registered.samples[0] : registered.samples.find((s) => s.id === sample);
  if (!chosen) throw new Error(`email template "${id}" has no sample "${sample}"`);
  const mail = registered.render(chosen.data, ctx);
  return { ...mail, html: forceScheme(mail.html, scheme), template };
}
