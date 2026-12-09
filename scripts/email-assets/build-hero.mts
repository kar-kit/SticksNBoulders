/**
 * Renders the auto-reply's hero GIF: public/email/hero.gif.
 *
 *   npx tsx scripts/email-assets/build-hero.mts
 *
 * Needs, on the machine running it: Playwright's Chromium (already a dev
 * dependency, used by scripts/marketing-shots) and ImageMagick's `convert`.
 * Nothing is installed or downloaded: the typefaces and the mark are read from
 * public/ (public/email/fonts, public/mark-transparent.png), so the output is
 * the same on any machine and never calls out to a font service.
 *
 * Frames are drawn by hero-scene.ts at 2x (1200 x 520) and stitched with one
 * shared palette, so a flat-colour scene stays small and does not flicker.
 * Frame 0 is the finished scene: Outlook for Windows shows only that frame.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { SCENE_HEIGHT, SCENE_WIDTH, heroFrames, heroSceneHtml } from "./hero-scene";

const root = resolve(import.meta.dirname, "..", "..");
const out = join(root, "public", "email", "hero.gif");
const COLOURS = Number(process.env.HERO_COLOURS ?? 96);

const work = mkdtempSync(join(tmpdir(), "snb-hero-"));
const urls = {
  archivoUrl: pathToFileURL(join(root, "public/email/fonts/archivo-var.woff2")).href,
  plexMonoUrl: pathToFileURL(join(root, "public/email/fonts/plexmono-500.woff2")).href,
  markUrl: pathToFileURL(join(root, "public/mark-transparent.png")).href,
};

const frames = heroFrames();
const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    viewport: { width: SCENE_WIDTH, height: SCENE_HEIGHT },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  for (const [i, frame] of frames.entries()) {
    const html = join(work, `f${String(i).padStart(3, "0")}.html`);
    writeFileSync(html, heroSceneHtml({ progress: frame.progress, ...urls }));
    await page.goto(pathToFileURL(html).href);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(work, `f${String(i).padStart(3, "0")}.png`), clip: { x: 0, y: 0, width: SCENE_WIDTH, height: SCENE_HEIGHT } });
  }
} finally {
  await browser.close();
}

// One palette for every frame: build it from all of them, then remap each.
const pngs = frames.map((_, i) => join(work, `f${String(i).padStart(3, "0")}.png`));
const palette = join(work, "palette.png");
execFileSync("convert", [...pngs, "-append", "-colors", String(COLOURS), "-unique-colors", palette]);
const args: string[] = ["-loop", "0"];
frames.forEach((frame, i) => args.push("-delay", String(frame.delayCs), pngs[i]));
args.push("-dither", "None", "-remap", palette, "-fuzz", "1%", "-layers", "Optimize");
mkdirSync(join(root, "public", "email"), { recursive: true });
execFileSync("convert", [...args, out]);

const kb = Math.round(statSync(out).size / 1024);
console.log(`wrote ${out} (${frames.length} frames, ${COLOURS} colours, ${kb} KB)`);
rmSync(work, { recursive: true, force: true });
