/**
 * Renders the two emails to files and screenshots, for looking at without the
 * dashboard and for handing to someone else.
 *
 *   npx tsx scripts/email-assets/render-previews.mts [outDir]
 *
 * Default outDir is ~/personal/snb-live-notes/w7-previews. Needs Playwright's
 * Chromium (a dev dependency) and ImageMagick's `convert`; installs nothing.
 *
 * Offline and send-free: it serves the output folder on a loopback port for the
 * screenshots, reads public/email for the hero and fonts, and sends nothing.
 *
 * Writes, per email, the HTML (assets by relative path, so it opens from disk
 * or from a static server), the plain-text part, and desktop and phone
 * screenshots, light and dark where the template has both. Also the hero's
 * first frame and a strip of frames, and an approximation of Outlook for
 * Windows (outlook-approximation.ts: an approximation, not Outlook).
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { chromium } from "playwright";
import { renderAutoReply } from "../../lib/marketing/email/auto-reply";
import { renderNotification } from "../../lib/marketing/email/notification";
import { SAMPLE_LEAD, SAMPLE_REPLY_TO, forceScheme } from "../../lib/marketing/email/previews";
import { outlookWindowsApproximation } from "./outlook-approximation";

const root = resolve(import.meta.dirname, "..", "..");
const out = resolve(process.argv[2] ?? join(homedir(), "personal/snb-live-notes/w7-previews"));
const shots = join(out, "screenshots");
mkdirSync(shots, { recursive: true });

// --- Assets, next to the HTML, referenced relatively ----------------------
cpSync(join(root, "public/email"), join(out, "assets"), { recursive: true });
const hero = join(out, "assets/hero.gif");
const frame0 = join(out, "assets/hero-frame0.png");

const delays = execFileSync("identify", ["-format", "%T\n", hero], { encoding: "utf8" }).trim().split("\n").map(Number);
const frameCount = delays.length;
const totalMs = delays.reduce((a, b) => a + b, 0) * 10;

const scratch = mkdtempSync(join(tmpdir(), "snb-previews-"));
try {
  execFileSync("convert", ["-coalesce", hero, join(scratch, "f-%03d.png")]);
  execFileSync("convert", [join(scratch, "f-000.png"), frame0]);
  const picks = [0, 0.12, 0.3, 0.5, 0.75, 1].map((p) => Math.round(p * (frameCount - 1)));
  execFileSync("convert", [
    ...picks.map((i) => join(scratch, `f-${String(i).padStart(3, "0")}.png`)),
    "-resize", "380x", "+append", join(shots, "hero-frames-strip.png"),
  ]);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
// The Outlook-for-Windows picture of the hero is exactly this file.
execFileSync("convert", [frame0, "-resize", "600x", join(shots, "hero-first-frame.png")]);

// --- The HTML and text ------------------------------------------------------
const autoReply = renderAutoReply({ assetDir: "assets", replyTo: SAMPLE_REPLY_TO });
const notification = renderNotification(SAMPLE_LEAD);

interface Variant {
  name: string;
  html: string;
  /** Wait for the fade-up (about 1.1s) before the screenshot. */
  animated: boolean;
  note: string;
}

const variants: Variant[] = [
  { name: "auto-reply", html: autoReply.html, animated: true, note: "As sent. Dark only. Apple Mail-style: web fonts, fade-up, animated hero." },
  {
    name: "auto-reply-outlook-windows-approx",
    html: outlookWindowsApproximation(autoReply.html),
    animated: false,
    note: "APPROXIMATION of Outlook for Windows, made in Chromium: no web fonts, no fade-up, still first frame, Arial, square corners. Not Outlook itself.",
  },
  { name: "notification-light", html: forceScheme(notification.html, "light"), animated: false, note: "Notification, light scheme." },
  { name: "notification-dark", html: forceScheme(notification.html, "dark"), animated: false, note: "Notification, dark scheme." },
];

for (const v of variants) writeFileSync(join(out, `${v.name}.html`), v.html);
writeFileSync(join(out, "auto-reply.txt"), autoReply.text);
writeFileSync(join(out, "notification.txt"), notification.text);

// --- Screenshots, from a loopback static server ---------------------------
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".gif": "image/gif",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};
const server = createServer((req, res) => {
  const rel = decodeURIComponent((req.url ?? "/").split("?")[0]);
  const file = resolve(out, `.${rel}`);
  if (!file.startsWith(out + sep)) return void res.writeHead(403).end();
  try {
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as { port: number }).port;

const browser = await chromium.launch();
const written: string[] = [];
try {
  for (const [label, width, scale] of [["desktop", 760, 1], ["phone", 375, 2]] as const) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: scale });
    const page = await context.newPage();
    for (const v of variants) {
      await page.goto(`http://127.0.0.1:${port}/${v.name}.html`, { waitUntil: "load" });
      if (v.animated) await page.waitForTimeout(1800);
      const file = `${v.name}-${label}.png`;
      await page.screenshot({ path: join(shots, file), fullPage: true });
      written.push(file);
    }
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}

// --- An index, so the folder opens as a page ------------------------------
const rows = variants
  .map(
    (v) => `<section><h2>${v.name}</h2><p>${v.note}</p>
<p><a href="${v.name}.html">HTML</a>${v.name.startsWith("auto-reply") && !v.name.includes("outlook") ? ' · <a href="auto-reply.txt">plain text</a>' : ""}${v.name.startsWith("notification-light") ? ' · <a href="notification.txt">plain text</a>' : ""}</p>
<p><img src="screenshots/${v.name}-desktop.png" alt="${v.name}, desktop" width="380"> <img src="screenshots/${v.name}-phone.png" alt="${v.name}, phone" width="190"></p></section>`,
  )
  .join("\n");
writeFileSync(
  join(out, "index.html"),
  `<!doctype html><meta charset="utf-8"><title>SNB early-access email previews</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:900px;margin:24px auto;padding:0 16px}img{border:1px solid #ccc;vertical-align:top}</style>
<h1>SNB early-access email previews</h1>
<p>Rendered by <code>scripts/email-assets/render-previews.mts</code> in headless Chromium. Chromium is not an email client: see README.md for what this does and does not show.</p>
<section><h2>Hero</h2><p>${frameCount} frames, about ${(totalMs / 1000).toFixed(1)}s. Frame 0 is the finished scene, which is all Outlook for Windows shows.</p>
<p><img src="screenshots/hero-frames-strip.png" alt="Six frames from the hero animation, in order" width="860"></p></section>
${rows}`,
);

writeFileSync(
  join(out, "README.md"),
  `# Early-access email previews

Made by \`npx tsx scripts/email-assets/render-previews.mts\` from the real templates with sample data. Nothing was sent.

**What these are:** Chromium renders of the two emails at 760px and 375px wide, light and dark where the template has both, plus the hero's frames and the plain-text parts.

**What they are not:** a test in any email client. Chromium reads every CSS feature the templates use, so these show the best case. The Outlook for Windows file is an approximation (see \`scripts/email-assets/outlook-approximation.ts\`), not Outlook, which has its own layout engine. Gmail, Apple Mail and Outlook have not been tried. [Unverified] until each is sent a real test message.

Hero: ${frameCount} frames, about ${(totalMs / 1000).toFixed(1)}s; \`screenshots/hero-first-frame.png\` is what Outlook for Windows shows.

Files: \`index.html\` (open this), \`*.html\` (the emails, assets under \`assets/\`), \`*.txt\` (plain-text parts), \`screenshots/\`.
`,
);

console.log(`Wrote ${variants.length} emails, ${written.length} screenshots, hero stills and index to ${out}`);
