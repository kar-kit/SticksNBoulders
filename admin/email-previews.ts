import { readFileSync } from "node:fs";
import { PREVIEW_TEMPLATES, isPreviewId, renderPreview } from "../lib/marketing/email/previews";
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
};

export function createEmailPreviews(options: { html: string; assetDir: string }): EmailPreviews {
  const assetDir = options.assetDir.endsWith("/") ? options.assetDir : `${options.assetDir}/`;
  return {
    html: options.html,
    templates: PREVIEW_TEMPLATES,
    render: (id, scheme) => (isPreviewId(id) ? renderPreview(id, scheme) : null),
    asset: (name) => {
      const type = Object.hasOwn(EMAIL_ASSET_TYPES, name) ? EMAIL_ASSET_TYPES[name] : undefined;
      if (!type) return null;
      try {
        return { type, bytes: readFileSync(`${assetDir}${name}`) };
      } catch {
        return null;
      }
    },
  };
}
