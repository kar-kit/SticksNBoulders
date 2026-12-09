import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The marketing copy is advertising, so it is held to the CAP Code: a headline
 * claim cannot be contradicted by its qualification, a claim of limited
 * availability has to be accurate, and a number needs evidence.
 *
 * The Terms (Fees) are the source of truth, and since 2026-12-09 they name no price,
 * no founding-price lock and no athlete cap, so neither does any marketing source.
 * No number of founding places is decided, so nothing may say places are limited,
 * few, or running out. If a number is decided,
 * state it with its source and update this list in the same change.
 *
 * This reads the sources, not the rendered pages, so it also covers metadata,
 * Open Graph text, the FAQ list and comments. `app/terms` and `app/privacy` are
 * not scanned: they are the Terms themselves.
 */

const ROOT = join(__dirname, "..", "..");
const THIS_FILE = join("lib", "marketing", "copy-claims.test.ts");

const SOURCES = [
  "lib/marketing",
  "components/marketing",
  "app/about",
  "app/pricing",
  "app/contact",
  "app/public-home",
];

function files(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const rel = join(dir, name);
    if (statSync(join(ROOT, rel)).isDirectory()) return files(rel);
    return /\.(tsx?|md)$/.test(name) && !/\.test\./.test(name) ? [rel] : [];
  });
}

const sources = SOURCES.flatMap(files)
  .filter((f) => f !== THIS_FILE)
  .map((f) => ({ file: f, text: readFileSync(join(ROOT, f), "utf8") }));

const LOCK_CLAIMS: [string, RegExp][] = [
  ["locked for life", /locked\s+for\s+life/i],
  ["for life", /\bfor\s+life\b/i],
  ["lifetime price", /\blife-?time\s+(price|rate|deal|pricing)\b/i],
  ["price locked", /\bprice\b[^.\n]{0,30}\blocked\b|\blocked\b[^.\n]{0,12}\b(price|rate)\b/i],
  ["locked for as long as", /\blocked\s+for\s+as\s+long\b|\/mo,?\s+locked\b/i],
  ["forever", /\bforever\b/i],
];

const SCARCITY_CLAIMS: [string, RegExp][] = [
  ["limited", /\blimited\b/i],
  ["places or spots left", /\b(places?|spots?|seats?|slots?)\s+(left|remaining)\b/i],
  ["only N places", /\bonly\s+(\d+|a\s+few|a\s+handful)\b[^.\n]{0,20}\b(places?|spots?|seats?|slots?|coaches)\b/i],
  ["few places", /\b(few|handful of|small group of)\s+(places?|spots?|seats?|slots?|coaches)\b/i],
  ["running out", /\brunning\s+out\b|\bselling\s+fast\b|\blast\s+chance\b|\bhurry\b|\bwhile\s+(places|spots|they)\s+last\b/i],
  ["countdown", /\bcountdown\b|\bcloses?\s+(in|on|soon)\b|\bends?\s+(in|soon)\b/i],
  ["places gone", /\bplaces\s+are\s+gone\b/i],
];

function hits(claims: [string, RegExp][]) {
  return sources.flatMap(({ file, text }) =>
    text.split("\n").flatMap((line, i) =>
      claims.filter(([, re]) => re.test(line)).map(([label]) => `${file}:${i + 1} [${label}] ${line.trim()}`),
    ),
  );
}

describe("marketing copy claims", () => {
  it("scans the marketing sources", () => {
    const names = sources.map((s) => s.file);
    expect(names).toContain(join("lib", "marketing", "faq.ts"));
    expect(names).toContain(join("components", "marketing", "hero.tsx"));
    expect(names).toContain(join("app", "pricing", "page.tsx"));
  });

  it("states no pound amount or athlete cap in any marketing source, comments included (Joey, 2026-12-09)", () => {
    const hitsOf = (re: RegExp) =>
      sources.flatMap(({ file, text }) =>
        text.split("\n").flatMap((line, i) => (re.test(line) ? [`${file}:${i + 1} ${line.trim()}`] : [])),
      );
    // £0 (athletes never pay) is not a price; any other amount is.
    expect(hitsOf(/£\s?[1-9]\d*/)).toEqual([]);
    expect(hitsOf(/\bup to \d+ athletes|\b\d+[- ]athletes? (per coach|cap|limit)|\bATHLETE_CAP\b|\bFOUNDING_PRICE\b|\bLIST_PRICE\b/)).toEqual([]);
  });

  it("never says a founding price is locked for life: the Terms say while the subscription runs without a break", () => {
    expect(hits(LOCK_CLAIMS)).toEqual([]);
  });

  it("never claims limited founding places, a countdown or any other unquantified scarcity", () => {
    expect(hits(SCARCITY_CLAIMS)).toEqual([]);
  });
});
