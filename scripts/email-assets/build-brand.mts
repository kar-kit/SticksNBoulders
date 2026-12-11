/**
 * Resizes the app's own logo mark into the email header pictures:
 * public/email/brand/snb-mark.png (1x) and snb-mark@2x.png, plus manifest.json.
 *
 *   npx tsx scripts/email-assets/build-brand.mts
 *
 * Source: public/mark-transparent.png, the file the marketing site header draws.
 * It is resized (Lanczos) and palette-optimised, never redrawn. The background
 * stays transparent, so the same file sits on the light and on the dark design.
 * Needs only `sharp`, which the repo already depends on.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { BRAND_META, buildBrandManifest } from "./brand-assets";

const root = resolve(import.meta.dirname, "..", "..");
const source = join(root, "public", "mark-transparent.png");
const dir = join(root, "public", "email", "brand");
mkdirSync(dir, { recursive: true });

const meta = BRAND_META["snb-mark"];
for (const density of [1, 2] as const) {
  const file = join(dir, density === 1 ? "snb-mark.png" : "snb-mark@2x.png");
  await sharp(source)
    .resize(meta.displayWidth * density, meta.displayHeight * density, { fit: "fill", kernel: "lanczos3" })
    .png({ compressionLevel: 9, palette: true, quality: 90, effort: 10 })
    .toFile(file);
}

const manifest = await buildBrandManifest(dir);
writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
for (const a of manifest.assets) console.log(`${a.file}: ${a.width}x${a.height}, ${a.bytes} bytes (budget ${a.budgetBytes})`);
