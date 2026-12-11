import manifestJson from "../../../../public/email/app/manifest.json";

/**
 * The real-app pictures for the emails (public/email/app, made by
 * scripts/email-assets/capture-app.mts from invented fixture data), as the kit
 * uses them. The facts come from the generated manifest.json itself, so this
 * file cannot drift from it: there is no second list to keep in step.
 *
 * Every picture is the real UI over invented data. None is a real athlete, coach
 * or clip frame (docs/email-media.md). `showsFigures` says a picture carries
 * fixture numbers or names, and the `appScreenshot` block then always prints the
 * "example" caption under it.
 */

interface ManifestAsset {
  name: string;
  file: string;
  kind: string;
  density: number;
  bytes: number;
  width: number;
  height: number;
  displayWidth: number;
  alt: string;
  emails: readonly string[];
  showsFigures: boolean;
}

export interface AppImage {
  /** "app-today": the manifest name, without a density or extension. */
  name: string;
  /** The 1x file under public/email/app, and what `src` points at. */
  file: string;
  /** The 2x file, or null for an animation (one file only). */
  file2x: string | null;
  /** CSS pixels the <img> is drawn at. Never above 600, the email's column. */
  width: number;
  height: number;
  /** The manifest's alt text, word for word. */
  alt: string;
  /** True for a picture with fixture numbers or names in it. It then carries the example caption. */
  showsFigures: boolean;
  animated: boolean;
}

function build(): ReadonlyMap<string, AppImage> {
  const assets = (manifestJson as { assets: ManifestAsset[] }).assets;
  const out = new Map<string, AppImage>();
  for (const a of assets) {
    if (a.density !== 1) continue;
    const two = assets.find((b) => b.name === a.name && b.density === 2);
    out.set(a.name, {
      name: a.name,
      file: a.file,
      file2x: two ? two.file : null,
      width: a.displayWidth,
      height: Math.round((a.height * a.displayWidth) / a.width),
      alt: a.alt,
      showsFigures: a.showsFigures,
      animated: a.kind === "animation",
    });
  }
  return out;
}

export const APP_IMAGES: ReadonlyMap<string, AppImage> = build();

/** Throws for a name the manifest does not list: a typo in a template, caught by its test. */
export function appImage(name: string): AppImage {
  const found = APP_IMAGES.get(name);
  if (!found) throw new Error(`email kit: "${name}" is not in public/email/app/manifest.json`);
  return found;
}

/** The folder under the asset directory the pictures are served from: `${assetDir}/app/<file>`. */
export const APP_IMAGE_DIR = "app";

/**
 * Printed under every picture that shows fixture figures. It says the picture is an
 * example of the app and nothing about the reader's own data, so no number in it can
 * read as their result. Fixed words: no template may change it.
 */
export const APP_IMAGE_CAPTION = "Example from the app, with invented data.";

/** Every file the dashboard preview may serve from `app/`, with its content type. A closed list, like the fonts. */
export function appImageFiles(): ReadonlyArray<{ path: string; type: string }> {
  const files: Array<{ path: string; type: string }> = [];
  for (const img of APP_IMAGES.values()) {
    for (const file of [img.file, img.file2x]) {
      if (file) files.push({ path: `${APP_IMAGE_DIR}/${file}`, type: file.endsWith(".gif") ? "image/gif" : "image/png" });
    }
  }
  return files;
}
