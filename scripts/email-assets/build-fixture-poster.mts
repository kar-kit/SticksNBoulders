/**
 * Draws admin/email-fixtures/poster.jpg: the clip poster the dashboard preview shows in the clip-card
 * samples (never served by the site, never sent). A flat drawn barbell, no person, no footage.
 *
 *   npx tsx scripts/email-assets/build-fixture-poster.mts
 *
 * The load comes from barbell.ts, so it matches every other barbell in the email assets: the largest
 * plate inside, against the shoulder, stepping down going out, the collar outermost.
 */
import { join, resolve } from "node:path";
import sharp from "sharp";
import { loadedSide } from "./barbell";

const root = resolve(import.meta.dirname, "..", "..");
const W = 1200;
const H = 675;
const cy = 338;
const barFrom = 230;
const barTo = 971;
const centre = (barFrom + barTo) / 2;
const shoulderOffset = 213;
const FILL = "#4a4852";

const side = (dir: 1 | -1) => {
  const load = loadedSide({
    shoulder: centre + dir * shoulderOffset,
    dir,
    cy,
    plateWidth: 37,
    maxHeight: 217,
    steps: [
      { w: 1, h: 1 },
      { w: 0.73, h: 0.7 },
    ],
    gap: 7,
    collarWidth: 10,
    collarHeight: 60,
  });
  return (
    load.plates.map((r) => `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" rx="8" fill="${FILL}"/>`).join("") +
    `<rect x="${load.collar.x}" y="${load.collar.y}" width="${load.collar.width}" height="${load.collar.height}" rx="2" fill="#bc8c5e"/>`
  );
};

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#34323b"/><stop offset="1" stop-color="#16151a"/></linearGradient></defs>
<rect width="${W}" height="${H}" fill="url(#g)"/>
<rect x="${barFrom}" y="${cy - 12}" width="${barTo - barFrom}" height="25" fill="${FILL}"/>
${side(-1)}${side(1)}
</svg>`;

const out = join(root, "admin", "email-fixtures", "poster.jpg");
await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toFile(out);
console.log(`wrote ${out}`);
