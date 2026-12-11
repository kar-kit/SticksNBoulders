import manifestJson from "../../../../public/email/brand/manifest.json";
import { safeFileName } from "./format";

/**
 * The brand pictures in public/email/brand (made by scripts/email-assets/build-brand.mts
 * from the app's own logo file), as the layout uses them. The facts come from the
 * generated manifest.json itself, so this file cannot drift from it.
 */

interface ManifestAsset {
  name: string;
  file: string;
  density: number;
  width: number;
  height: number;
  displayWidth: number;
  displayHeight: number;
  alt: string;
}

export interface BrandImage {
  name: string;
  /** The 1x file under public/email/brand, and what `src` points at. */
  file: string;
  file2x: string;
  /** CSS pixels the <img> is drawn at. */
  width: number;
  height: number;
  alt: string;
}

/** The folder under the asset directory the brand pictures are served from: `${assetDir}/brand/<file>`. */
export const BRAND_DIR = "brand";

/** What the header's plain-text line and the logo's alt text both say. */
export const BRAND_NAME = "Sticks N Boulders";

function build(): BrandImage {
  const assets = (manifestJson as { assets: ManifestAsset[] }).assets.filter((a) => a.name === "snb-mark");
  const one = assets.find((a) => a.density === 1);
  const two = assets.find((a) => a.density === 2);
  if (!one || !two) throw new Error("email kit: public/email/brand/manifest.json has no snb-mark at 1x and 2x");
  return {
    name: one.name,
    file: safeFileName(one.file),
    file2x: safeFileName(two.file),
    width: one.displayWidth,
    height: one.displayHeight,
    alt: one.alt,
  };
}

/** The Sticks N Boulders mark, the header logo of every kit email. */
export const BRAND_MARK: BrandImage = build();

/** Every file the dashboard preview may serve from `brand/`, with its content type. A closed list, like the fonts. */
export function brandImageFiles(): ReadonlyArray<{ path: string; type: string }> {
  return [BRAND_MARK.file, BRAND_MARK.file2x].map((file) => ({ path: `${BRAND_DIR}/${file}`, type: "image/png" }));
}
