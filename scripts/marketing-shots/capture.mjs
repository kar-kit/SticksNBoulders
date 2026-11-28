/**
 * Real screenshots of the real app for the public page, over invented data.
 *
 *   node scripts/marketing-shots/capture.mjs [name ...]
 *
 * The app is a production build already running (default http://127.0.0.1:3101).
 * Chromium drives it, and EVERY request to the Appwrite host is answered by
 * fake-appwrite.mjs from fixtures.mjs: nothing is read from, or written to, a
 * real instance. Any Appwrite request that is not explicitly faked is aborted,
 * and the script fails if one ever slips through.
 *
 * Output: public/marketing/<name>.png (+ .webp). The screenshots are Playwright
 * viewport screenshots, so they contain the app and no browser chrome.
 */
import { chromium } from "playwright";
import sharp from "sharp";
import { mkdir, writeFile, stat, readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeAppwrite } from "./fake-appwrite.mjs";
import { buildShots } from "./shots.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, "../../public/marketing");
const BASE = process.env.SNB_BASE ?? "http://127.0.0.1:3101";
const APPWRITE_HOST = process.env.SNB_APPWRITE_HOST ?? "appwrite.jp-homelab.work";
const only = process.argv.slice(2);

/** A neutral, dark 3:4 frame: the clip poster. No footage of anyone. */
async function posterPng() {
  const w = 480;
  const h = 640;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs>
      <radialGradient id="g" cx="50%" cy="42%" r="75%">
        <stop offset="0" stop-color="#3a3f47"/>
        <stop offset="0.6" stop-color="#23262b"/>
        <stop offset="1" stop-color="#121417"/>
      </radialGradient>
    </defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <rect y="${h * 0.8}" width="100%" height="${h * 0.2}" fill="#101215" opacity="0.7"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** Date shim: the page believes it is `target`, and time still flows. */
const dateShim = (target) => `(() => {
  const RealDate = Date;
  const offset = ${target} - RealDate.now();
  class FakeDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(RealDate.now() + offset); else super(...args); }
    static now() { return RealDate.now() + offset; }
  }
  window.Date = FakeDate;
})();`;

/** A two-second dark 3:4 WebM (VP8, which headless Chromium can decode), made with ffmpeg if present. */
async function darkClip() {
  const file = path.join(os.tmpdir(), "snb-marketing-dark.webm");
  try {
    await promisify(execFile)("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=0x2a2e34:s=480x640:d=2:r=10,vignette=PI/2.5", "-c:v", "libvpx", "-b:v", "50k", "-an", file]);
    return await readFile(file);
  } catch {
    return null;
  }
}

const browser = await chromium.launch({
  env: { ...process.env, LANGUAGE: "en_GB:en" },
  args: [`--host-resolver-rules=MAP ${APPWRITE_HOST} ~NOTFOUND`, "--lang=en-GB"],
});
const poster = await posterPng();
const clip = await darkClip();
await mkdir(outDir, { recursive: true });

const shots = buildShots({ BASE }).filter((s) => only.length === 0 || only.includes(s.name));
let failed = 0;

for (const shot of shots) {
  const context = await browser.newContext({
    viewport: shot.viewport,
    deviceScaleFactor: shot.scale,
    isMobile: shot.mobile ?? false,
    hasTouch: shot.mobile ?? false,
    locale: "en-GB",
    timezoneId: "Europe/London",
    colorScheme: shot.colorScheme ?? "light",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  await context.addInitScript(dateShim(shot.now));
  if (shot.initScript) await context.addInitScript(shot.initScript);

  const stats = await installFakeAppwrite(context, {
    appwriteHost: APPWRITE_HOST,
    appOrigin: BASE,
    db: shot.db,
    user: shot.user,
    posterPng: poster,
    apiRoutes: shot.apiRoutes ?? {},
  });
  // The neutral clip every fake playback URL points at. Served from the app's origin by this route; no real footage exists here.
  await context.route(`${BASE}/__fake/clip.webm`, (route) => {
    if (!clip) return route.abort("blockedbyclient");
    // Honour byte ranges, as a real file server does: the player seeks.
    const range = /bytes=(\d*)-(\d*)/.exec(route.request().headers()["range"] ?? "");
    const base = { "accept-ranges": "bytes", "content-type": "video/webm" };
    if (!range) return route.fulfill({ status: 200, headers: { ...base, "content-length": String(clip.length) }, body: clip });
    const start = range[1] ? Number(range[1]) : 0;
    const end = Math.min(range[2] ? Number(range[2]) : clip.length - 1, clip.length - 1);
    return route.fulfill({
      status: 206,
      headers: { ...base, "content-range": `bytes ${start}-${end}/${clip.length}`, "content-length": String(end - start + 1) },
      body: clip.subarray(start, end + 1),
    });
  });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console: ${m.text().slice(0, 200)}`);
  });

  try {
    await page.goto(`${BASE}${shot.route}`, { waitUntil: "domcontentloaded" });
    await shot.ready(page);
    await page.waitForTimeout(shot.settleMs ?? 700);
    if (shot.resetScroll !== false) {
      // Autofocus can scroll the layout; the screenshot is of the top of the screen.
      await page.evaluate(() => {
        document.activeElement?.blur?.();
        for (const el of document.querySelectorAll("*")) if (el.scrollTop) el.scrollTop = 0;
        window.scrollTo(0, 0);
      });
      await page.waitForTimeout(150);
    }
    if (shot.after) await shot.after(page);
    const file = path.join(outDir, `${shot.name}.png`);
    const buffer = await page.screenshot({ type: "png", animations: "disabled", caret: "hide" });
    await writeFile(file, buffer);
    const optimised = await sharp(buffer).png({ compressionLevel: 9, palette: false }).toBuffer();
    await writeFile(file, optimised);
    await sharp(buffer).webp({ quality: 85, effort: 6 }).toFile(path.join(outDir, `${shot.name}.webp`));
    const kb = async (f) => Math.round((await stat(path.join(outDir, f))).size / 1024);
    console.log(`${shot.name}: png ${await kb(`${shot.name}.png`)} KB, webp ${await kb(`${shot.name}.webp`)} KB, final url ${page.url().replace(BASE, "")}`);
  } catch (error) {
    failed += 1;
    console.error(`${shot.name}: FAILED ${error.message.split("\n")[0]}`);
    await page.screenshot({ path: path.join("/tmp", `snb-fail-${shot.name}.png`) }).catch(() => {});
  }

  // Network audit: every request to the Appwrite host went through the fake
  // (fulfilled or aborted), and nothing else left the machine.
  const unhandled = stats.seenAppwrite - stats.fulfilled - stats.aborted;
  console.log(
    `  appwrite requests: ${stats.seenAppwrite} seen, ${stats.fulfilled} faked, ${stats.aborted} aborted, ${unhandled} passed through; ` +
      `app api faked ${stats.appApiFulfilled}, aborted ${stats.appApiAborted.length}; websockets mocked ${stats.ws}; external blocked ${stats.external.length}`,
  );
  if (stats.abortedList.length) console.log(`  aborted appwrite: ${[...new Set(stats.abortedList)].join(", ")}`);
  if (stats.appApiAborted.length) console.log(`  aborted app api: ${[...new Set(stats.appApiAborted)].join(", ")}`);
  if (stats.external.length) console.log(`  external: ${[...new Set(stats.external)].join(", ")}`);
  if (problems.length && process.env.SNB_VERBOSE) console.log(`  page problems:\n    ${[...new Set(problems)].join("\n    ")}`);
  if (unhandled !== 0) {
    failed += 1;
    console.error(`  NETWORK AUDIT FAILED: ${unhandled} appwrite request(s) not accounted for`);
  }
  await context.close();
}

await browser.close();
process.exit(failed ? 1 : 0);
