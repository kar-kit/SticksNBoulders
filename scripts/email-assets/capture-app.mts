/**
 * Real screens of the real app, over invented data, cut into email assets.
 *
 *   SNB_BASE=http://127.0.0.1:3201 SNB_APPWRITE_HOST=appwrite.fixture.invalid \
 *     npx tsx scripts/email-assets/capture-app.mts [shotName ...]
 *
 * Same method as scripts/marketing-shots (Chromium drives a production build,
 * every Appwrite request is answered by fake-appwrite.mjs from fixtures, anything
 * not faked is aborted, and the run fails if one slipped through), with three
 * differences: the output is public/email/app (never public/marketing), the
 * screens are the ones the emails need, and each is cut into email-sized crops.
 *
 * Build the app it points at with a dummy NEXT_PUBLIC_APPWRITE_ENDPOINT (an
 * .invalid host) and a dummy 32+ character VIDEO_TICKET_SECRET: nothing here needs
 * a real project, key or account, and the script refuses a host that is not
 * .invalid. Needs ffmpeg (the fake clip and the GIF, as capture.mjs does) and
 * Playwright's Chromium. Installs nothing.
 *
 * Every person on screen is a fixture (fixtures.mjs: @example.com, invented names
 * and numbers). Clip frames are a drawn barbell, never footage of anyone. The app
 * has one theme: `color-scheme: dark` in app/globals.css, so there is no light
 * variant to capture.
 *
 * Dynamic facts (counts, PR names, totals) belong in the email as live HTML text.
 * These images are product visuals that sit beside them; the figures visible in
 * them are fixture figures (`showsFigures` in the manifest says which).
 *
 * Writes public/email/app/*.png, the GIF, and manifest.json (from app-assets.ts).
 */
import { chromium, type BrowserContext, type Page } from "playwright";
import sharp from "sharp";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { POLICIES } from "../../appwrite/documents/policy";
import { installFakeAppwrite } from "../marketing-shots/fake-appwrite.mjs";
import { ATHLETE_BY_KEY, COACH, at, athleteUser, buildAthleteDb, buildDb, coachUser } from "../marketing-shots/fixtures.mjs";
import { ANIMATION_BUDGET_BYTES, EMAIL_ASSET_META, IMAGE_BUDGET_BYTES, buildManifest } from "./app-assets";
import { loadedSide } from "./barbell";

const root = path.resolve(import.meta.dirname, "..", "..");
const outDir = path.join(root, "public/email/app");
const BASE = process.env.SNB_BASE ?? "http://127.0.0.1:3201";
const APPWRITE_HOST = process.env.SNB_APPWRITE_HOST ?? "appwrite.fixture.invalid";
const only = process.argv.slice(2);

if (!APPWRITE_HOST.endsWith(".invalid")) {
  throw new Error(`SNB_APPWRITE_HOST must be an .invalid host (got ${APPWRITE_HOST}): this script never talks to a real Appwrite.`);
}

type Row = Record<string, unknown> & { $id: string };
type Db = Record<string, Row[]>;
/** The fixture builders are plain JS and return an object literal; the fake only needs table name to rows. */
const asDb = (db: unknown) => db as Db;
type ApiFake = (req: { postDataJSON?: () => unknown }) => Promise<{ status?: number; json?: unknown }>;

/** CSS pixels of the captured viewport; the asset's display width comes from EMAIL_ASSET_META. */
interface Crop {
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A looping animation of a real interaction: one frame per step, held for `hold` ms. */
interface Animation {
  name: string;
  region: Omit<Crop, "name">;
  /** Frame 0 is the page as it stands; each step acts, then a frame is taken. */
  steps: { hold: number; act?: (page: Page) => Promise<void> }[];
  firstHold: number;
}

interface Shot {
  name: string;
  route: string;
  viewport: { width: number; height: number };
  mobile?: boolean;
  now: number;
  db: Db;
  user: ReturnType<typeof athleteUser>;
  apiRoutes?: Record<string, ApiFake>;
  initScript?: string;
  resetScroll?: boolean;
  ready: (page: Page) => Promise<void>;
  after?: (page: Page) => Promise<void>;
  crops: Crop[];
  /** Taken after the stills, because it changes the page. */
  animation?: Animation;
}

const SCALE = 2;
const THU = (hhmm: string) => at(0, 3, hhmm);
const waitGone = (page: Page, text: string) => page.getByText(text, { exact: true }).waitFor({ state: "detached", timeout: 15000 }).catch(() => {});

/* ------------------------------------------------------------ fixture extras */

const iso = (ms: number) => new Date(ms).toISOString();

/** A comment row with the stamp the app checks (appwrite/documents/provenance.ts). */
function comment(id: string, setId: string, athleteId: string, authorId: string, body: string, ms: number, parentId?: string): Row {
  return {
    $id: id, set_id: setId, athlete_id: athleteId, author_id: authorId, body, parent_id: parentId ?? null,
    created_at: iso(ms), client_comment_id: id, $permissions: POLICIES.set_comments({ athleteId, authorId }),
  };
}

/** The coach has answered one of Aiden's clips, and he has replied. */
function withThreads(db: Db): Db {
  const aiden = ATHLETE_BY_KEY.aiden.id;
  db.set_comments ??= [];
  db.set_comments.push(
    comment("cm_1", "set_c1", aiden, COACH.id, "Depth is good. You are folding forward a touch out of the hole: think chest up and drive your upper back into the bar.", at(0, 3, "07:12")),
    comment("cm_2", "set_c1", aiden, aiden, "Got it. I will cue upper back on the next top set.", at(0, 3, "07:40"), "cm_1"),
  );
  return db;
}

/* ----------------------------------------------------------------- the frame */

/**
 * The picture every clip in the fixtures is: a barbell loaded on a rack, drawn,
 * in the app's greys and copper. No person, no gym, nothing to identify.
 */
const frameSvg = (w: number, h: number) => {
  const cx = w / 2;
  const barY = h * 0.42;
  // The load comes from barbell.ts: the largest plate inside, against the shoulder, stepping down going out,
  // the collar outside the stack. Same plate sizes as before (0.4h, 0.34h, 0.28h tall, 0.03w wide).
  const side = (dir: 1 | -1) => {
    const load = loadedSide({
      shoulder: cx + dir * w * 0.3,
      dir,
      cy: barY,
      plateWidth: w * 0.03,
      maxHeight: h * 0.4,
      steps: [{ w: 1, h: 1 }, { w: 1, h: 0.85 }, { w: 1, h: 0.7 }],
      gap: w * 0.006,
      collarWidth: w * 0.012,
      collarHeight: h * 0.04,
    });
    const plates = load.plates.map((r) => `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" rx="${w * 0.006}" fill="${r.index === 0 ? "#3b3f47" : "#454a53"}"/>`).join("");
    return `${plates}<rect x="${load.collar.x}" y="${load.collar.y}" width="${load.collar.width}" height="${load.collar.height}" fill="#bc8c5e"/>`;
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs>
      <radialGradient id="g" cx="50%" cy="40%" r="80%"><stop offset="0" stop-color="#555c66"/><stop offset="0.55" stop-color="#2d3138"/><stop offset="1" stop-color="#16181c"/></radialGradient>
    </defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <rect y="${h * 0.8}" width="100%" height="${h * 0.2}" fill="#101215" opacity="0.75"/>
    <rect x="${cx - w * 0.36}" y="${barY - h * 0.28}" width="${w * 0.02}" height="${h * 0.7}" fill="#262a30"/>
    <rect x="${cx + w * 0.34}" y="${barY - h * 0.28}" width="${w * 0.02}" height="${h * 0.7}" fill="#262a30"/>
    ${side(1)}${side(-1)}
    <rect x="${cx - w * 0.44}" y="${barY - h * 0.006}" width="${w * 0.88}" height="${h * 0.012}" rx="2" fill="#b5b9c0"/>
  </svg>`;
};

/** The same frame with a play button, for the email poster: 16:9, no text (counts are live text beside it). */
const posterSvg = (w: number, h: number) => {
  const r = h * 0.13;
  return frameSvg(w, h).replace(
    "</svg>",
    `<circle cx="${w / 2}" cy="${h / 2}" r="${r}" fill="#1d1c22" fill-opacity="0.82" stroke="#bc8c5e" stroke-width="${h * 0.008}"/>
     <path d="M ${w / 2 - r * 0.28} ${h / 2 - r * 0.45} L ${w / 2 + r * 0.5} ${h / 2} L ${w / 2 - r * 0.28} ${h / 2 + r * 0.45} Z" fill="#bc8c5e"/></svg>`,
  );
};

/* ------------------------------------------------------------------- shots */

const clipUrls: ApiFake = async (req) => {
  const body = (req.postDataJSON?.() ?? {}) as { fileIds?: string[] };
  return { json: { urls: Object.fromEntries((body.fileIds ?? []).map((id) => [id, `${BASE}/__fake/clip.webm`])) } };
};
const circleOk: ApiFake = async () => ({ json: { ok: true } });

const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 800 };

/** The phone screen above the tab bar (the bar starts at about y 767). */
const phoneTop = (name: string, h = 760): Crop => ({ name, x: 0, y: 0, w: 390, h });

/** Chromium's own buffering ring can sit on a paused clip: play it a beat, pause on a frame. */
const settleVideo = async (page: Page) => {
  await page.evaluate(async () => {
    const v = document.querySelector("video");
    if (!v) return;
    v.muted = true;
    await v.play().catch(() => {});
    await new Promise((r) => setTimeout(r, 500));
    v.pause();
    v.currentTime = 0.5;
    v.muted = false;
  });
  await page.waitForTimeout(600);
};
const videoReady = async (page: Page) => {
  await page.locator("video").first().waitFor({ timeout: 20000 });
  await page.waitForFunction(() => ((document.querySelector("video") as HTMLVideoElement | null)?.readyState ?? 0) >= 3, null, { timeout: 15000 }).catch(() => {});
  await page.getByText("Loading").waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
};

const COMMENT_TEXT = "Depth is good. Chest up out of the hole.";

function buildShots(): Shot[] {
  const live = (when: number) => asDb(buildAthleteDb("log", when));
  const today = (when: number) => asDb(buildAthleteDb("today", when));
  const wait = (ms: number) => async (page: Page) => void (await page.waitForTimeout(ms));
  return [
    {
      name: "athlete-log",
      route: "/log",
      viewport: PHONE, mobile: true, now: THU("18:08"),
      db: live(THU("18:08")), user: athleteUser("aiden"), apiRoutes: { "/api/circle": circleOk },
      // A rest 55 seconds in, of a three-minute rest.
      initScript: `try { if (!localStorage.getItem("snb.rest-timer")) localStorage.setItem("snb.rest-timer", JSON.stringify({ startedAt: new Date(Date.now() - 55000).toISOString(), restMs: 180000 })); } catch {}`,
      resetScroll: false,
      ready: async (page) => {
        await page.getByText("Add set").first().waitFor({ timeout: 20000 });
        await page.waitForTimeout(1500);
      },
      // The next back-off set, added and waiting for its confirm tap: the one active row.
      after: async (page) => {
        await page.getByText("Add set").first().click();
        await page.waitForTimeout(800);
        await page.evaluate(() => document.querySelector('[aria-label="Log Set 4"]')?.scrollIntoView({ block: "center" }));
        await page.waitForTimeout(500);
      },
      crops: [{ name: "app-log-midsession", x: 0, y: 0, w: 390, h: 844 }],
    },
    {
      // Finishes the live session on the real screen: the PR card and totals are what the app computes from the fixture sets.
      name: "athlete-finished",
      route: "/log",
      viewport: PHONE, mobile: true, now: THU("18:08"),
      db: live(THU("18:08")), user: athleteUser("aiden"), apiRoutes: { "/api/circle": circleOk },
      ready: async (page) => {
        await page.getByLabel("Finish session").waitFor({ timeout: 20000 });
        await page.waitForTimeout(1200);
      },
      after: async (page) => {
        await page.getByLabel("Finish session").click();
        await page.getByRole("button", { name: "Finish", exact: true }).click();
        await page.getByText("Session done").waitFor({ timeout: 15000 });
        await page.waitForTimeout(1200);
      },
      crops: [
        { name: "app-session-summary", x: 0, y: 0, w: 390, h: 480 },
        { name: "app-pr-celebration", x: 0, y: 24, w: 390, h: 312 },
      ],
    },
    {
      name: "athlete-week",
      route: "/log",
      viewport: PHONE, mobile: true, now: THU("07:50"),
      db: today(THU("07:50")), user: athleteUser("aiden"), apiRoutes: { "/api/circle": circleOk },
      ready: async (page) => {
        await page.getByText("This week").first().waitFor({ timeout: 20000 });
        await page.getByText("Start a session").first().waitFor({ timeout: 20000 });
        await page.waitForTimeout(1500);
      },
      crops: [{ name: "app-week", x: 0, y: 0, w: 390, h: 420 }, { name: "app-week-card", x: 0, y: 76, w: 390, h: 104 }],
    },
    {
      name: "athlete-today",
      route: "/today",
      viewport: PHONE, mobile: true, now: THU("07:50"),
      db: today(THU("07:50")), user: athleteUser("aiden"), apiRoutes: { "/api/circle": circleOk },
      ready: wait(2000),
      crops: [phoneTop("app-today")],
    },
    {
      name: "athlete-program",
      route: "/today/program",
      viewport: PHONE, mobile: true, now: THU("07:50"),
      db: today(THU("07:50")), user: athleteUser("aiden"), apiRoutes: { "/api/circle": circleOk },
      ready: wait(2500),
      crops: [phoneTop("app-my-program")],
    },
    {
      name: "athlete-feedback",
      route: "/today/feedback",
      viewport: PHONE, mobile: true, now: THU("08:10"),
      db: withThreads(today(THU("08:10"))), user: athleteUser("aiden"), apiRoutes: { "/api/circle": circleOk, "/api/clip": clipUrls },
      ready: async (page) => {
        await videoReady(page);
        await page.waitForTimeout(800);
      },
      after: settleVideo,
      crops: [phoneTop("app-feedback")],
    },
    {
      name: "coach-review",
      route: "/coach/review",
      viewport: { width: 1440, height: 900 }, now: THU("18:20"),
      db: asDb(buildDb()), user: coachUser(), apiRoutes: { "/api/clip": clipUrls },
      ready: async (page) => {
        await page.getByRole("heading").first().waitFor({ timeout: 20000 });
        await videoReady(page);
      },
      after: settleVideo,
      crops: [{ name: "app-coach-review-inbox", x: 0, y: 0, w: 1440, h: 500 }],
      animation: {
        name: "app-clips-ready",
        region: { x: 216, y: 64, w: 1224, h: 836 },
        firstHold: 1600,
        steps: [
          { hold: 500, act: async (page) => { await page.getByPlaceholder("What did you see?").click(); await page.keyboard.type(COMMENT_TEXT.slice(0, 18), { delay: 0 }); } },
          { hold: 1500, act: async (page) => { await page.keyboard.type(COMMENT_TEXT.slice(18), { delay: 0 }); } },
          {
            hold: 2200,
            act: async (page) => {
              await page.keyboard.press("Control+Enter");
              await page.waitForTimeout(900);
              await videoReady(page);
              await settleVideo(page);
            },
          },
        ],
      },
    },
    {
      name: "coach-thread",
      route: "/coach/replies/set_c1",
      viewport: DESK, now: THU("18:20"),
      db: withThreads(asDb(buildDb())), user: coachUser(), apiRoutes: { "/api/clip": clipUrls },
      ready: async (page) => {
        await page.getByText("upper back").first().waitFor({ timeout: 25000 });
        await videoReady(page);
      },
      after: settleVideo,
      crops: [
        { name: "app-coach-clip-thread", x: 114, y: 6, w: 1052, h: 790 },
        { name: "app-coach-thread-card", x: 545, y: 100, w: 600, h: 420 },
      ],
    },
    {
      name: "coach-program",
      route: "/coach/programs/prog_aiden",
      viewport: DESK, now: THU("18:20"),
      db: asDb(buildAthleteDb("editor", THU("18:20"))), user: coachUser(),
      ready: async (page) => {
        await page.getByRole("button", { name: "Week", exact: true }).or(page.getByRole("tab", { name: "Week", exact: true })).first().waitFor({ timeout: 20000 });
        await page.waitForTimeout(1500);
      },
      after: async (page) => {
        await page.getByRole("button", { name: "Week", exact: true }).or(page.getByRole("tab", { name: "Week", exact: true })).first().click();
        await page.waitForTimeout(1200);
        // The weekday buttons RESCHEDULE a day, so only the week label is clicked. Week 4 is the first live week.
        await page.getByText("Week 4", { exact: true }).first().click();
        await page.waitForTimeout(1800);
      },
      crops: [{ name: "app-coach-program", x: 0, y: 0, w: 1280, h: 800 }],
    },
    {
      name: "coach-roster",
      route: "/coach/roster",
      viewport: { width: 1280, height: 900 }, now: THU("18:20"),
      db: asDb(buildDb()), user: coachUser(),
      ready: async (page) => {
        await page.getByRole("heading", { name: "Roster" }).waitFor({ timeout: 20000 });
        await page.locator('[role="row"]').nth(6).waitFor({ timeout: 20000 });
        await waitGone(page, "Loading…");
      },
      crops: [{ name: "app-coach-roster", x: 0, y: 0, w: 1280, h: 880 }],
    },
  ];
}

/* ------------------------------------------------------------------- harness */

const run = promisify(execFile);

/** The page believes it is `target`, and time still flows (as capture.mjs). */
const dateShim = (target: number) => `(() => {
  const RealDate = Date;
  const offset = ${target} - RealDate.now();
  class FakeDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(RealDate.now() + offset); else super(...args); }
    static now() { return RealDate.now() + offset; }
  }
  window.Date = FakeDate;
})();`;

/** The fixtures' clip: a two-second VP8 WebM of the drawn frame, which headless Chromium can decode. */
async function fixtureClip(scratch: string) {
  const png = path.join(scratch, "frame.png");
  await writeFile(png, await sharp(Buffer.from(frameSvg(480, 640))).png().toBuffer());
  const file = path.join(scratch, "clip.webm");
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-loop", "1", "-i", png, "-t", "2", "-r", "10", "-c:v", "libvpx", "-b:v", "150k", "-pix_fmt", "yuv420p", "-an", file]);
  return { poster: await readFile(png), clip: await readFile(file) };
}

async function openContext(browser: Awaited<ReturnType<typeof chromium.launch>>, shot: Shot, media: { poster: Buffer; clip: Buffer }) {
  const context: BrowserContext = await browser.newContext({
    viewport: shot.viewport, deviceScaleFactor: SCALE, isMobile: shot.mobile ?? false, hasTouch: shot.mobile ?? false,
    locale: "en-GB", timezoneId: "Europe/London", colorScheme: "dark", serviceWorkers: "block", reducedMotion: "reduce",
  });
  await context.addInitScript(dateShim(shot.now));
  if (shot.initScript) await context.addInitScript(shot.initScript);
  const stats = await installFakeAppwrite(context, {
    appwriteHost: APPWRITE_HOST, appOrigin: BASE, db: shot.db, user: shot.user, posterPng: media.poster, apiRoutes: shot.apiRoutes ?? {},
  });
  const { clip } = media;
  await context.route(`${BASE}/__fake/clip.webm`, (route) => {
    // Honour byte ranges, as a real file server does: the player seeks.
    const range = /bytes=(\d*)-(\d*)/.exec(route.request().headers()["range"] ?? "");
    const base = { "accept-ranges": "bytes", "content-type": "video/webm" };
    if (!range) return route.fulfill({ status: 200, headers: { ...base, "content-length": String(clip.length) }, body: clip });
    const start = range[1] ? Number(range[1]) : 0;
    const end = Math.min(range[2] ? Number(range[2]) : clip.length - 1, clip.length - 1);
    return route.fulfill({ status: 206, headers: { ...base, "content-range": `bytes ${start}-${end}/${clip.length}`, "content-length": String(end - start + 1) }, body: clip.subarray(start, end + 1) });
  });
  return { context, stats };
}

/** Prints the network audit and returns the count of Appwrite requests that were not accounted for. */
function audit(stats: Awaited<ReturnType<typeof installFakeAppwrite>>): number {
  const unhandled = stats.seenAppwrite - stats.fulfilled - stats.aborted;
  console.log(
    `  appwrite: ${stats.seenAppwrite} seen, ${stats.fulfilled} faked, ${stats.aborted} aborted, ${unhandled} passed through; app api faked ${stats.appApiFulfilled}, aborted ${stats.appApiAborted.length}; external blocked ${stats.external.length}`,
  );
  if (stats.external.length) console.log(`  external: ${[...new Set(stats.external as string[])].join(", ")}`);
  return unhandled;
}

/* ------------------------------------------------------------------- encoding */

const displayWidthOf = (name: string) => {
  const meta = EMAIL_ASSET_META[name];
  if (!meta) throw new Error(`${name} has no entry in EMAIL_ASSET_META (scripts/email-assets/app-assets.ts)`);
  return meta.displayWidth;
};

/** Smallest palette PNG under the budget: fewer colours until it fits, else the run fails. */
async function encodePng(input: Buffer, width: number, file: string): Promise<string> {
  const resized = await sharp(input).resize({ width, kernel: "lanczos3", withoutEnlargement: true }).toBuffer();
  for (const colours of [256, 192, 128, 96, 64, 48, 32]) {
    const out = await sharp(resized).png({ palette: true, colours, quality: 90, effort: 10, dither: 0.6 }).toBuffer();
    if (out.length <= IMAGE_BUDGET_BYTES) {
      await writeFile(file, out);
      const meta = await sharp(out).metadata();
      return `${path.basename(file)}: ${meta.width}x${meta.height}, ${(out.length / 1024).toFixed(1)} KB, ${colours} colours`;
    }
  }
  throw new Error(`${path.basename(file)} does not fit ${IMAGE_BUDGET_BYTES} bytes even at 32 colours: crop tighter or show it smaller`);
}

/** <name>@2x.png (twice the display width) and <name>.png (the display width). */
async function writeStill(buffer: Buffer, crop: Crop, scale = SCALE) {
  const piece = await sharp(buffer).extract({ left: crop.x * scale, top: crop.y * scale, width: crop.w * scale, height: crop.h * scale }).toBuffer();
  const dw = displayWidthOf(crop.name);
  console.log(await encodePng(piece, dw * 2, path.join(outDir, `${crop.name}@2x.png`)));
  console.log(await encodePng(piece, dw, path.join(outDir, `${crop.name}.png`)));
}

/**
 * Frames from the live page, joined into a looping GIF with one shared palette.
 * Frame 0 is the page as it stands and holds longest: Outlook for Windows shows
 * only the first frame, so it has to say what the email is about on its own.
 */
async function writeGif(page: Page, anim: Animation, scratch: string) {
  const dir = await mkdtemp(path.join(scratch, "gif-"));
  const holds: number[] = [];
  const grab = async (hold: number) => {
    const n = holds.length;
    await page.screenshot({ path: path.join(dir, `f${String(n).padStart(2, "0")}.png`), clip: { x: anim.region.x, y: anim.region.y, width: anim.region.w, height: anim.region.h }, animations: "disabled", caret: "hide" });
    holds.push(hold);
  };
  await grab(anim.firstHold);
  for (const step of anim.steps) {
    await step.act?.(page);
    await page.waitForTimeout(250);
    await grab(step.hold);
  }
  const list = holds.map((h, i) => `file 'f${String(i).padStart(2, "0")}.png'\nduration ${(h / 1000).toFixed(2)}`).join("\n") + `\nfile 'f${String(holds.length - 1).padStart(2, "0")}.png'\n`;
  await writeFile(path.join(dir, "list.txt"), list);
  const width = displayWidthOf(anim.name);
  const file = path.join(outDir, `${anim.name}.gif`);
  for (const colours of [96, 64, 48, 32]) {
    const filter = `scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${colours}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`;
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", path.join(dir, "list.txt"), "-vf", filter, "-loop", "0", file]);
    const bytes = (await stat(file)).size;
    if (bytes <= ANIMATION_BUDGET_BYTES) {
      console.log(`${anim.name}.gif: ${holds.length} frames, ${(bytes / 1024).toFixed(1)} KB, ${colours} colours, ${(holds.reduce((a, b) => a + b, 0) / 1000).toFixed(1)} s loop`);
      return;
    }
  }
  throw new Error(`${anim.name}.gif does not fit ${ANIMATION_BUDGET_BYTES} bytes: fewer frames or a smaller region`);
}

/** The email poster: the drawn frame with a play button, 16:9, no text. */
async function writePoster() {
  const name = "app-clip-poster";
  const dw = displayWidthOf(name);
  const art = await sharp(Buffer.from(posterSvg(dw * 2, Math.round((dw * 2 * 9) / 16)))).png().toBuffer();
  console.log(await encodePng(art, dw * 2, path.join(outDir, `${name}@2x.png`)));
  console.log(await encodePng(art, dw, path.join(outDir, `${name}.png`)));
}

/* ----------------------------------------------------------------------- main */

const scratch = await mkdtemp(path.join(os.tmpdir(), "snb-email-capture-"));
await mkdir(outDir, { recursive: true });
const rawDir = process.env.SNB_RAW_DIR;
if (rawDir) await mkdir(rawDir, { recursive: true });

const browser = await chromium.launch({
  env: { ...process.env, LANGUAGE: "en_GB:en" },
  args: [`--host-resolver-rules=MAP ${APPWRITE_HOST} ~NOTFOUND`, "--lang=en-GB"],
});
const media = await fixtureClip(scratch);
let failed = 0;

for (const shot of buildShots().filter((s) => only.length === 0 || only.includes(s.name))) {
  console.log(shot.name);
  const { context, stats } = await openContext(browser, shot, media);
  const page = await context.newPage();
  try {
    await page.goto(`${BASE}${shot.route}`, { waitUntil: "domcontentloaded" });
    await shot.ready(page);
    await page.waitForTimeout(700);
    if (shot.resetScroll !== false) {
      // Autofocus can scroll the layout; the picture is of the top of the screen.
      await page.evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur?.();
        for (const el of document.querySelectorAll("*")) if (el.scrollTop) el.scrollTop = 0;
        window.scrollTo(0, 0);
      });
      await page.waitForTimeout(150);
    }
    if (shot.after) await shot.after(page);
    const buffer = await page.screenshot({ type: "png", animations: "disabled", caret: "hide" });
    if (rawDir) await writeFile(path.join(rawDir, `${shot.name}.png`), buffer);
    for (const crop of shot.crops) await writeStill(buffer, crop);
    if (shot.animation) await writeGif(page, shot.animation, scratch);
  } catch (error) {
    failed += 1;
    console.error(`${shot.name}: FAILED ${(error as Error).message.split("\n")[0]}`);
    const frame = path.join(scratch, `fail-${shot.name}.png`);
    await page.screenshot({ path: frame }).catch(() => {});
    console.error(`  failure frame: ${frame}`);
  }
  if (audit(stats) !== 0) {
    failed += 1;
    console.error("  NETWORK AUDIT FAILED");
  }
  await context.close();
}

await browser.close();

if (only.length === 0 || only.includes("poster")) await writePoster();

if (!failed) {
  const manifest = await buildManifest(outDir);
  await writeFile(path.join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`manifest.json: ${manifest.assets.length} files`);
  await rm(scratch, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
