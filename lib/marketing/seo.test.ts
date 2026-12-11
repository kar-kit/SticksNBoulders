// @vitest-environment node
import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { OG_IMAGE, pageMetadata } from "./seo";

describe("share image", () => {
  const meta = pageMetadata({ title: "Sticks N Boulders", description: "d", path: "/" });

  it("is versioned, so platforms that cache share images by URL refetch it", () => {
    expect(OG_IMAGE).toMatch(/^\/marketing\/og\.jpg\?v=\d+$/);
  });

  it("is never a squat photo (Joey's standing rule for share and SEO images)", () => {
    expect(JSON.stringify(meta)).not.toMatch(/squat/i);
  });

  it("is the image both Open Graph and Twitter cards point at", () => {
    const og = meta.openGraph as { images: { url: string; width: number; height: number }[] };
    expect(og.images[0]).toMatchObject({ url: OG_IMAGE, width: 1200, height: 630 });
    expect((meta.twitter as { images: string[] }).images).toEqual([OG_IMAGE]);
  });

  it("is a 1200x630 JPEG on disk, small enough to unfurl quickly", async () => {
    const file = path.join(process.cwd(), "public", OG_IMAGE.split("?")[0]);
    const buf = await readFile(file);
    const info = await sharp(buf).metadata();
    expect([info.format, info.width, info.height]).toEqual(["jpeg", 1200, 630]);
    expect(buf.byteLength).toBeLessThan(200 * 1024);
  });
});
