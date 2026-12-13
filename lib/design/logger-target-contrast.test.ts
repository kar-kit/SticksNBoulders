import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contrastRatio, meetsAA } from "./contrast";

/**
 * The logger's prefilled rows (Order 22) add two small things to the set row: a
 * percentage label under the set number, and a dashed target in the RPE cell.
 * Both are checked against the real stylesheet and the real component source,
 * so a token or a tint changed later fails here rather than on a phone in a gym.
 */
const root = process.cwd();
const css = readFileSync(join(root, "app/globals.css"), "utf8");
const cell = readFileSync(join(root, "components/logging/load-cell.tsx"), "utf8");
const row = readFileSync(join(root, "components/logging/set-row.tsx"), "utf8");

function token(name: string): string {
  const match = new RegExp(`^\\s*--${name}:\\s*(#[0-9a-fA-F]{6});`, "m").exec(css);
  if (!match) throw new Error(`Token --${name} is not defined in app/globals.css`);
  return match[1].toLowerCase();
}

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
function mix(top: string, over: string, share: number): string {
  const [a, b] = [channels(top), channels(over)];
  return `#${a.map((c, i) => Math.round(c * share + b[i]! * (1 - share)).toString(16).padStart(2, "0")).join("")}`;
}

describe("the percentage label under the set number", () => {
  it("uses the muted token at the label size, with no colour of its own", () => {
    const label = /<span className="([^"]*text-label[^"]*)">\s*<span aria-hidden/.exec(row);
    expect(label, "the label's span moved: update this test").not.toBeNull();
    expect(label![1]).toContain("text-muted");
    expect(label![1]).not.toMatch(/text-accent|#[0-9a-f]{3,6}|text-\[/i);
    expect(row).not.toMatch(/text-muted-2[^"]*">\s*<span aria-hidden/);
  });

  it("clears AA at 10px on the surface of an active or planned row (--surface-2) and of a logged one (--surface)", () => {
    for (const bg of ["surface", "surface-2"]) {
      expect(contrastRatio(token("muted"), token(bg))).toBeGreaterThanOrEqual(4.5);
      expect(meetsAA(token("muted"), token(bg), 10)).toBe(true);
    }
  });
});

describe("the dashed RPE target", () => {
  const share = (() => {
    const found = /color-mix\(in_srgb,var\(--accent-fill\)_(\d+)%,var\(--surface\)\)/.exec(cell);
    if (!found) throw new Error("The target cell's tint moved: update this test");
    return Number(found[1]) / 100;
  })();
  const wash = mix(token("accent-fill"), token("surface"), share);

  it("tints the cell only a little, so it stays a quiet hint", () => {
    expect(share).toBeGreaterThan(0);
    expect(share).toBeLessThanOrEqual(0.1);
  });

  it("keeps its number, in the accent fill, above AA even as small text on the tint", () => {
    // It is a 24px figure, where the large-text 3:1 would do; this holds it to the stricter bar.
    expect(contrastRatio(token("accent-fill"), wash)).toBeGreaterThanOrEqual(4.5);
    expect(meetsAA(token("accent-fill"), wash, 24)).toBe(true);
  });

  it("does not use the accent line for the number: that token is 4.22:1 and only for borders and large figures", () => {
    expect(cell).toContain("text-accent-fill");
    expect(cell).not.toContain("text-accent-line");
  });

  it("draws the dashed outline in a token that stands out from the cell by 3:1, so it reads as an outline", () => {
    expect(contrastRatio(token("muted-2"), wash)).toBeGreaterThanOrEqual(3);
  });
});
