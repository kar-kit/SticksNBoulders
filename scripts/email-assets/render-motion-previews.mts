/**
 * Renders each animated header band inside the real kit layout (logo header, band,
 * a sample headline, paragraph and button, footer), for looking at: frame 1, a frame
 * mid-build and the resting last frame, desktop and phone, light and dark.
 *
 *   npx tsx scripts/email-assets/render-motion-previews.mts [outDir]
 *
 * Default outDir is ~/personal/snb-live-notes/w20-previews. Needs Playwright's Chromium
 * and ImageMagick's `identify`/`convert`/`compare`; installs nothing. Offline and send-free:
 * it serves the output folder on a loopback port and sends nothing. The words in the sample
 * email are invented placeholders, not any template's copy.
 *
 * Chromium is not an email client (see render-previews.mts): this shows the best case.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { chromium } from "playwright";
import { SITE_URL } from "../../lib/marketing/config";
import { button, headline, motion, MOTION_BANDS, paragraph, renderEmail, type EmailContext } from "../../lib/marketing/email/kit";
import { forceScheme } from "../../lib/marketing/email/previews";

const root = resolve(import.meta.dirname, "..", "..");
const out = resolve(process.argv[2] ?? join(homedir(), "personal/snb-live-notes/w20-previews"));
const shots = join(out, "screenshots");
mkdirSync(shots, { recursive: true });
cpSync(join(root, "public/email"), join(out, "assets"), { recursive: true });

const ctx: EmailContext = { assetDir: "assets", appUrl: SITE_URL };
const names = [...MOTION_BANDS.keys()];
const html = (name: string, scheme: "light" | "dark", animations: boolean) =>
  forceScheme(
    renderEmail({
      subject: "Preview",
      preheader: "Preview",
      scheme: "adaptive",
      ctx: { ...ctx, animations },
      blocks: [motion({ name }), headline("A headline sits here"), paragraph("Placeholder words under the band. This is not a template's copy."), button({ label: "A button", href: `${SITE_URL}/today` })],
      reason: "Preview of the kit header and band.",
    }).html,
    scheme,
  );
for (const name of names) {
  for (const scheme of ["light", "dark"] as const) {
    writeFileSync(join(out, `${name}-${scheme}.html`), html(name, scheme, true));
    writeFileSync(join(out, `${name}-${scheme}-still.html`), html(name, scheme, false));
  }
}

// Frame facts straight from the GIFs: frame count, the delays, and whether the last frame is the first.
const scratch = mkdtempSync(join(tmpdir(), "snb-motion-previews-"));
const facts: string[] = [];
try {
  for (const name of names) {
    const gif = join(out, "assets/motion", `${name}.gif`);
    const delays = execFileSync("identify", ["-format", "%T\n", gif], { encoding: "utf8" }).trim().split("\n").map(Number);
    execFileSync("convert", ["-coalesce", gif, join(scratch, `${name}-%03d.png`)]);
    const last = String(delays.length - 1).padStart(3, "0");
    const first = join(scratch, `${name}-000.png`);
    const final = join(scratch, `${name}-${last}.png`);
    let diff = "0";
    try {
      execFileSync("compare", ["-metric", "AE", first, final, "null:"], { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      diff = String((error as { stderr?: Buffer }).stderr ?? "").trim() || "different";
    }
    const picks = [0, 3, 7, 12, 18, 24, delays.length - 1].map((i) => Math.min(i, delays.length - 1));
    execFileSync("convert", [...picks.map((i) => join(scratch, `${name}-${String(i).padStart(3, "0")}.png`)), "-resize", "300x", "+append", join(shots, `${name}-frames.png`)]);
    execFileSync("convert", [first, "-resize", "528x", join(shots, `${name}-frame1.png`)]);
    execFileSync("convert", [final, "-resize", "528x", join(shots, `${name}-final.png`)]);
    facts.push(`${name}: ${delays.length} frames, ${delays.reduce((a, b) => a + b, 0) / 100}s per play, differing pixels between first and last frame: ${diff}`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".gif": "image/gif", ".png": "image/png", ".woff2": "font/woff2" };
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
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const browser = await chromium.launch();
try {
  for (const [label, width, scale] of [["desktop", 760, 1], ["phone", 375, 2]] as const) {
    for (const scheme of ["light", "dark"] as const) {
      const context = await browser.newContext({ viewport: { width, height: 760 }, deviceScaleFactor: scale });
      // Still version (frame 1, which is also what Outlook for Windows shows): every band, loaded at once.
      await Promise.all(
        names.map(async (name) => {
          const page = await context.newPage();
          await page.goto(`${base}/${name}-${scheme}-still.html`, { waitUntil: "load" });
          await page.screenshot({ path: join(shots, `${name}-${scheme}-${label}-frame1.png`), fullPage: true });
          await page.close();
        }),
      );
      await context.close();
    }
  }
  // The animated GIF in a page, desktop light: shortly after load (frame 1 holds 1.5 s) and after it has rested.
  const context = await browser.newContext({ viewport: { width: 760, height: 760 }, deviceScaleFactor: 1 });
  const pages = await Promise.all(
    names.map(async (name) => {
      const page = await context.newPage();
      await page.goto(`${base}/${name}-light.html`, { waitUntil: "load" });
      await page.screenshot({ path: join(shots, `${name}-light-desktop-gif-start.png`), fullPage: true });
      return page;
    }),
  );
  await pages[0].waitForTimeout(24000);
  await Promise.all(names.map((name, i) => pages[i].screenshot({ path: join(shots, `${name}-light-desktop-gif-rested.png`), fullPage: true })));
  await context.close();
} finally {
  await browser.close();
  server.close();
}

writeFileSync(
  join(out, "README.md"),
  `# Motion band previews (W20)

Made by \`npx tsx scripts/email-assets/render-motion-previews.mts\`. Nothing was sent. The words in the sample email are placeholders.

${facts.map((f) => `- ${f}`).join("\n")}

Per band: \`screenshots/<name>-frames.png\` (seven frames in order), \`<name>-frame1.png\` and \`<name>-final.png\`, then the whole email: \`-light|dark-desktop|phone-frame1.png\` (the still, which is what Outlook for Windows shows) and \`-light-desktop-gif-start.png\` / \`-gif-rested.png\` (the real GIF in Chromium, at load and after it has finished looping).

Chromium is not an email client. [Unverified] until a real test message is opened in Gmail, Apple Mail and Outlook.
`,
);
console.log(facts.join("\n"));
console.log(`Wrote previews to ${out}`);
