/**
 * Renders the animated header band for every kit email: public/email/motion/<name>.gif,
 * its first frame <name>-still.png, and manifest.json.
 *
 *   npx tsx scripts/email-assets/build-motion.mts [name ...]
 *
 * Same pipeline as build-hero.mts: Playwright's Chromium draws each frame of
 * motion-scene.ts at 2x, ImageMagick's `convert` stitches them with one shared
 * palette. Needs both on the machine running it; installs nothing, downloads nothing,
 * and there is no text in a band, so there are no fonts to load either.
 *
 * Frame 0 is the finished scene (Outlook for Windows shows only that frame), the GIF
 * repeats MOTION_LOOPS times and then rests on its last frame, which is the same picture.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { ANIMATION_BUDGET_BYTES, IMAGE_BUDGET_BYTES, MOTION_MANIFEST_NOTE, MOTION_META, type MotionManifest, type MotionManifestEntry } from "./motion-assets";
import { imageSize } from "./app-assets";
import { BAND_HEIGHT, BAND_WIDTH, MOTION_LOOPS, MOTION_NAMES, motionFrames, motionSceneHtml, type MotionName } from "./motion-scene";

const root = resolve(import.meta.dirname, "..", "..");
const outDir = join(root, "public", "email", "motion");
const COLOURS = Number(process.env.MOTION_COLOURS ?? 128);
mkdirSync(outDir, { recursive: true });

const wanted = process.argv.slice(2);
for (const w of wanted) if (!(MOTION_NAMES as readonly string[]).includes(w)) throw new Error(`unknown band "${w}"`);
const names = (wanted.length ? wanted : [...MOTION_NAMES]) as MotionName[];

const work = mkdtempSync(join(tmpdir(), "snb-motion-"));
const frames = motionFrames();
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: BAND_WIDTH, height: BAND_HEIGHT }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  for (const name of names) {
    const dir = join(work, name);
    mkdirSync(dir);
    const pngs: string[] = [];
    for (const [i, frame] of frames.entries()) {
      const html = join(dir, `f${String(i).padStart(3, "0")}.html`);
      const png = join(dir, `f${String(i).padStart(3, "0")}.png`);
      writeFileSync(html, motionSceneHtml(name, frame.progress));
      await page.goto(pathToFileURL(html).href);
      await page.screenshot({ path: png, clip: { x: 0, y: 0, width: BAND_WIDTH, height: BAND_HEIGHT } });
      pngs.push(png);
    }
    // One palette for every frame of this band, then each frame remapped to it.
    const palette = join(dir, "palette.png");
    execFileSync("convert", [...pngs, "-append", "-colors", String(COLOURS), "-unique-colors", palette]);
    const args = ["-loop", String(MOTION_LOOPS)];
    frames.forEach((frame, i) => args.push("-delay", String(frame.delayCs), pngs[i]));
    // No -fuzz: the last frame must come out pixel-identical to the first, or the GIF would rest on a ghost of the build.
    args.push("-dither", "None", "-remap", palette, "-layers", "Optimize");
    execFileSync("convert", [...args, join(outDir, `${name}.gif`)]);
    // The still: frame 0, the finished scene, palette-reduced.
    execFileSync("convert", [pngs[0], "-dither", "None", "-colors", String(COLOURS), `PNG8:${join(outDir, `${name}-still.png`)}`]);
    console.log(`${name}: ${statSync(join(outDir, `${name}.gif`)).size} bytes gif, ${statSync(join(outDir, `${name}-still.png`)).size} bytes still`);
  }
} finally {
  await browser.close();
  rmSync(work, { recursive: true, force: true });
}

// The manifest always describes every band on disk, not only the ones just built.
const durationMs = frames.reduce((a, f) => a + f.delayCs, 0) * 10;
const assets: MotionManifestEntry[] = [];
for (const name of MOTION_NAMES) {
  const meta = MOTION_META[name];
  for (const kind of ["animation", "still"] as const) {
    const file = kind === "animation" ? `${name}.gif` : `${name}-still.png`;
    const bytes = statSync(join(outDir, file)).size;
    const { width, height } = imageSize(readFileSync(join(outDir, file)));
    assets.push({
      name,
      file,
      kind,
      bytes,
      budgetBytes: kind === "animation" ? ANIMATION_BUDGET_BYTES : IMAGE_BUDGET_BYTES,
      width,
      height,
      displayWidth: BAND_WIDTH,
      displayHeight: BAND_HEIGHT,
      alt: meta.alt,
      source: meta.source,
      ...(kind === "animation" ? { frames: frames.length, durationMs, loops: MOTION_LOOPS } : {}),
    });
  }
}
const manifest: MotionManifest = { generatedBy: "scripts/email-assets/build-motion.mts", note: MOTION_MANIFEST_NOTE, assets };
writeFileSync(join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`wrote manifest for ${MOTION_NAMES.length} bands to ${outDir}`);
