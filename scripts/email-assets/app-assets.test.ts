import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ANIMATION_BUDGET_BYTES,
  EMAIL_ASSET_META,
  EMAIL_KINDS,
  IMAGE_BUDGET_BYTES,
  imageSize,
  parseAssetFile,
  type Manifest,
} from "./app-assets";

const dir = path.resolve(import.meta.dirname, "../../public/email/app");
const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as Manifest;

describe("public/email/app manifest", () => {
  it("lists every entry on disk, within its size budget, at the size it says", () => {
    expect(manifest.assets.length).toBeGreaterThan(0);
    for (const asset of manifest.assets) {
      const file = path.join(dir, asset.file);
      const bytes = statSync(file).size; // throws when the file is missing
      expect(bytes, `${asset.file} bytes`).toBe(asset.bytes);
      expect(bytes, `${asset.file} budget`).toBeLessThanOrEqual(asset.budgetBytes);
      const { width, height } = imageSize(readFileSync(file));
      expect({ width, height }, `${asset.file} pixels`).toEqual({ width: asset.width, height: asset.height });
    }
  });

  it("budgets are the ones the brief set: 80 KB a still, 400 KB an animation", () => {
    expect(IMAGE_BUDGET_BYTES).toBe(80 * 1024);
    expect(ANIMATION_BUDGET_BYTES).toBe(400 * 1024);
    for (const asset of manifest.assets) {
      expect(asset.budgetBytes, asset.file).toBe(asset.kind === "animation" ? ANIMATION_BUDGET_BYTES : IMAGE_BUDGET_BYTES);
    }
  });

  it("leaves no file in the folder unlisted", () => {
    const listed = new Set(manifest.assets.map((a) => a.file));
    const onDisk = readdirSync(dir).filter((f) => f !== "manifest.json");
    expect(onDisk.sort()).toEqual([...listed].sort());
  });

  it("gives each still a 1x and a 2x at twice the pixels, and fits the 600px column", () => {
    const byName = new Map<string, typeof manifest.assets>();
    for (const asset of manifest.assets) byName.set(asset.name, [...(byName.get(asset.name) ?? []), asset]);
    for (const [name, files] of byName) {
      expect(parseAssetFile(files[0].file).name).toBe(name);
      const { displayWidth } = files[0];
      expect(displayWidth, name).toBeLessThanOrEqual(600);
      if (files[0].kind === "animation") {
        expect(files, name).toHaveLength(1);
        expect(files[0].width, name).toBe(displayWidth);
        continue;
      }
      const one = files.find((f) => f.density === 1);
      const two = files.find((f) => f.density === 2);
      expect(one && two, `${name} needs a 1x and a 2x`).toBeTruthy();
      expect(one!.width, name).toBe(displayWidth);
      expect(two!.width, name).toBe(displayWidth * 2);
    }
  });

  it("carries alt text, a source and an email for every asset, with no em dashes", () => {
    for (const asset of manifest.assets) {
      expect(asset.alt.trim().length, asset.file).toBeGreaterThan(10);
      expect(asset.source.trim().length, asset.file).toBeGreaterThan(10);
      expect(asset.emails.length, asset.file).toBeGreaterThan(0);
      expect(`${asset.alt} ${asset.source}`, asset.file).not.toMatch(/[—–]/);
    }
  });

  it("covers all six emails", () => {
    const covered = new Set(manifest.assets.flatMap((a) => a.emails));
    for (const kind of EMAIL_KINDS) expect(covered.has(kind), kind).toBe(true);
  });

  it("matches the metadata the capture script reads", () => {
    for (const asset of manifest.assets) {
      const meta = EMAIL_ASSET_META[asset.name];
      expect(meta, asset.name).toBeDefined();
      expect(asset.alt).toBe(meta.alt);
      expect(asset.emails).toEqual(meta.emails);
      expect(asset.displayWidth).toBe(meta.displayWidth);
    }
  });
});
