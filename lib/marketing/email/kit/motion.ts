import manifestJson from "../../../../public/email/motion/manifest.json";
import { safeFileName } from "./format";

/**
 * The animated header bands in public/email/motion (made by scripts/email-assets/build-motion.mts),
 * as the `motion` block uses them. One band per template, named by the template's id. The facts come
 * from the generated manifest.json itself, so this file cannot drift from it.
 *
 * Every band is generic: shapes only, no text, no per-recipient data and no figure that could
 * contradict the live words under it (docs/email-kit.md, "Motion").
 */

interface ManifestAsset {
  name: string;
  file: string;
  kind: "animation" | "still";
  displayWidth: number;
  displayHeight: number;
  alt: string;
}

export interface MotionBand {
  /** The template id: "athlete-welcome". */
  name: string;
  /** The animated GIF. Frame 1 is the finished scene. */
  gif: string;
  /** Frame 1 as a still PNG: what `ctx.animations === false` sends. */
  still: string;
  /** CSS pixels the <img> is drawn at. The files are 2x pixels, so they stay sharp on a phone. */
  width: number;
  height: number;
  alt: string;
}

/** The folder under the asset directory the bands are served from: `${assetDir}/motion/<file>`. */
export const MOTION_DIR = "motion";

function build(): ReadonlyMap<string, MotionBand> {
  const assets = (manifestJson as { assets: ManifestAsset[] }).assets;
  const out = new Map<string, MotionBand>();
  for (const a of assets) {
    if (a.kind !== "animation") continue;
    const still = assets.find((b) => b.name === a.name && b.kind === "still");
    if (!still) throw new Error(`email kit: motion band "${a.name}" has no still in public/email/motion/manifest.json`);
    out.set(a.name, { name: a.name, gif: safeFileName(a.file), still: safeFileName(still.file), width: a.displayWidth, height: a.displayHeight, alt: a.alt });
  }
  return out;
}

export const MOTION_BANDS: ReadonlyMap<string, MotionBand> = build();

/** Throws for a name the manifest does not list: a typo in a template, caught by its test. */
export function motionBand(name: string): MotionBand {
  const found = MOTION_BANDS.get(name);
  if (!found) throw new Error(`email kit: "${name}" is not in public/email/motion/manifest.json`);
  return found;
}

/** Every file the dashboard preview may serve from `motion/`, with its content type. A closed list, like the fonts. */
export function motionFiles(): ReadonlyArray<{ path: string; type: string }> {
  return [...MOTION_BANDS.values()].flatMap((b) => [
    { path: `${MOTION_DIR}/${b.gif}`, type: "image/gif" },
    { path: `${MOTION_DIR}/${b.still}`, type: "image/png" },
  ]);
}
