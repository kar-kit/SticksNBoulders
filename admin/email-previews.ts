import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { appImageFiles } from "../lib/marketing/email/kit/app-images";
import { brandImageFiles } from "../lib/marketing/email/kit/brand";
import { motionFiles } from "../lib/marketing/email/kit/motion";
import { PREVIEW_GROUPS, PREVIEW_TEMPLATES, isPreviewId, isPreviewSample, renderPreview } from "../lib/marketing/email/previews";
import type { EmailPreviews } from "./handler";

/**
 * The template preview, wired to the real templates and the real files in
 * public/email. Shared by server.mts and the browser check (ui-check.mts) so
 * both look at exactly what the sender sends.
 *
 * The asset list is closed: a name that is not a key below is a 404, so a path
 * cannot reach anything else in public/.
 */
export const EMAIL_ASSET_TYPES: Readonly<Record<string, string>> = {
  "hero.gif": "image/gif",
  "fonts/archivo-var.woff2": "font/woff2",
  "fonts/plexmono-500.woff2": "font/woff2",
  // The real-app pictures (public/email/app): every file the manifest lists, and nothing else.
  ...Object.fromEntries(appImageFiles().map((f) => [f.path, f.type])),
  // The header logo (public/email/brand) and the animated header bands with their stills (public/email/motion), likewise.
  ...Object.fromEntries(brandImageFiles().map((f) => [f.path, f.type])),
  ...Object.fromEntries(motionFiles().map((f) => [f.path, f.type])),
};

/**
 * Pictures that only the preview uses (a clip poster for the sample data). They
 * live in admin/email-fixtures, not public/, so they are never served by the
 * site. Same closed-list rule as above.
 */
export const EMAIL_FIXTURE_TYPES: Readonly<Record<string, string>> = {
  "fixtures/poster.jpg": "image/jpeg",
};

export function createEmailPreviews(options: { html: string; assetDir: string; fixtureDir?: string }): EmailPreviews {
  const assetDir = options.assetDir.endsWith("/") ? options.assetDir : `${options.assetDir}/`;
  const fixtureSource = options.fixtureDir ?? fileURLToPath(new URL("./email-fixtures/", import.meta.url));
  const fixtureDir = fixtureSource.endsWith("/") ? fixtureSource : `${fixtureSource}/`;
  return {
    html: options.html,
    templates: PREVIEW_TEMPLATES,
    groups: PREVIEW_GROUPS,
    render: (id, scheme, sample) => {
      if (!isPreviewId(id)) return null;
      if (sample !== undefined && !isPreviewSample(id, sample)) return null;
      return renderPreview(id, scheme, sample ?? null);
    },
    asset: (name) => {
      const fixture = Object.hasOwn(EMAIL_FIXTURE_TYPES, name);
      const type = fixture ? EMAIL_FIXTURE_TYPES[name] : Object.hasOwn(EMAIL_ASSET_TYPES, name) ? EMAIL_ASSET_TYPES[name] : undefined;
      if (!type) return null;
      try {
        return { type, bytes: readFileSync(fixture ? `${fixtureDir}${name.slice("fixtures/".length)}` : `${assetDir}${name}`) };
      } catch {
        return null;
      }
    },
  };
}
