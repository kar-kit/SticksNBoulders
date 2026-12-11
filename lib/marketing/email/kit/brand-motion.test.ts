import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EMAIL_TEMPLATES } from "../registry";
import { BRAND_DIR, BRAND_MARK, BRAND_NAME, MOTION_BANDS, MOTION_DIR, motion, motionBand, renderEmail } from "./index";
import { LIGHT } from "./theme";
import { TEST_CTX, urlsIn, visibleText, withoutLogo } from "./testing";

/**
 * The brand header and the animated header bands (docs/email-kit.md, "Brand header" and
 * "Motion"). The header comes from the layout, so every kit template gets it for free; the
 * band is a block a template opts into.
 */

const EMAIL_DIR = path.resolve(import.meta.dirname, "../../../../public/email");
const BRAND_PATH = path.join(EMAIL_DIR, "brand");
const MOTION_PATH = path.join(EMAIL_DIR, "motion");
const NO_ANIMATION = { ...TEST_CTX, animations: false };

/** The two early-access emails predate the kit and keep their own layouts (templates/auto-reply.ts, notification.ts). */
const OWN_LAYOUT = new Set(["auto-reply", "notification"]);
const KIT_TEMPLATES = EMAIL_TEMPLATES.filter((t) => !OWN_LAYOUT.has(t.id));

const imgTags = (html: string) => [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const pngSize = (file: string) => {
  const b = readFileSync(file);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
};
const gifInfo = (file: string) => {
  const b = readFileSync(file);
  const marker = b.indexOf(Buffer.from("NETSCAPE2.0"));
  // After the 11-byte application id: sub-block length 3, id 1, then the loop count (little endian).
  const loops = marker === -1 ? null : b.readUInt16LE(marker + 11 + 2);
  return { signature: b.subarray(0, 6).toString("latin1"), width: b.readUInt16LE(6), height: b.readUInt16LE(8), loops };
};

const brandManifest = JSON.parse(readFileSync(path.join(BRAND_PATH, "manifest.json"), "utf8")) as {
  assets: Array<{ name: string; file: string; density: number; bytes: number; budgetBytes: number; width: number; height: number; displayWidth: number; displayHeight: number; alt: string }>;
};
const motionManifest = JSON.parse(readFileSync(path.join(MOTION_PATH, "manifest.json"), "utf8")) as {
  assets: Array<{ name: string; file: string; kind: string; bytes: number; budgetBytes: number; width: number; height: number; displayWidth: number; displayHeight: number; alt: string; frames?: number; loops?: number }>;
};

describe("the brand mark files", () => {
  it("has the mark at 1x and 2x, in budget, with the brand name as alt", () => {
    expect(brandManifest.assets.map((a) => `${a.name}@${a.density}`).sort()).toEqual(["snb-mark@1", "snb-mark@2"]);
    for (const a of brandManifest.assets) {
      const file = path.join(BRAND_PATH, a.file);
      expect(existsSync(file), a.file).toBe(true);
      expect(statSync(file).size, a.file).toBe(a.bytes);
      expect(a.bytes, `${a.file} within its ${a.budgetBytes} byte budget`).toBeLessThanOrEqual(a.budgetBytes);
      expect(pngSize(file), a.file).toEqual({ width: a.displayWidth * a.density, height: a.displayHeight * a.density });
      expect(a.alt).toBe("Sticks N Boulders");
    }
  });

  it("is a logo height of 32 to 40 pixels", () => {
    expect(BRAND_MARK.height).toBeGreaterThanOrEqual(32);
    expect(BRAND_MARK.height).toBeLessThanOrEqual(40);
  });

  it("is made from the app's own logo file and not redrawn: the file name the build script reads is the marketing header's", () => {
    const script = readFileSync(path.resolve(import.meta.dirname, "../../../../scripts/email-assets/build-brand.mts"), "utf8");
    expect(script).toContain('"public", "mark-transparent.png"');
    expect(readFileSync(path.resolve(import.meta.dirname, "../../../../components/marketing/site-header.tsx"), "utf8")).toContain("/mark-transparent.png");
  });
});

describe("the layout's brand header", () => {
  const base = { subject: "Hello", preheader: "Hi", ctx: TEST_CTX, blocks: [] };
  for (const scheme of ["adaptive", "dark"] as const) {
    const mail = renderEmail({ ...base, scheme });

    it(`${scheme}: the logo is the first picture, above everything, linked to the site root over https with no token`, () => {
      const tags = imgTags(mail.html);
      expect(tags.length).toBeGreaterThan(0);
      const logo = tags[0];
      expect(attr(logo, "src")).toBe(`${TEST_CTX.assetDir}/${BRAND_DIR}/${BRAND_MARK.file}`);
      expect(attr(logo, "srcset")).toBe(`${TEST_CTX.assetDir}/${BRAND_DIR}/${BRAND_MARK.file} 1x, ${TEST_CTX.assetDir}/${BRAND_DIR}/${BRAND_MARK.file2x} 2x`);
      expect(attr(logo, "alt")).toBe("Sticks N Boulders");
      expect(Number(attr(logo, "width"))).toBe(BRAND_MARK.width);
      expect(Number(attr(logo, "height"))).toBe(BRAND_MARK.height);
      // The link wraps it, and nothing else in the document comes before the link.
      const link = mail.html.match(/<a href="([^"]*)"[^>]*><img src="[^"]*snb-mark\.png"/);
      expect(link?.[1]).toBe(`${TEST_CTX.appUrl}/`);
      expect(link![1]).toMatch(/^https:\/\/[^?#@]*$/);
      expect(mail.html.indexOf("<a ")).toBe(mail.html.indexOf(link![0]));
    });

    it(`${scheme}: the plain-text part starts with the brand name`, () => {
      expect(mail.text.startsWith(`${BRAND_NAME}\n\n`)).toBe(true);
    });

    it(`${scheme}: the name is also live text beside the mark, hidden from screen readers because the mark's alt says it`, () => {
      expect(mail.html).toMatch(/aria-hidden="true"[^>]*>Sticks N Boulders<\/td>/);
    });
  }

  it("the adaptive design recolours the name in dark; the mark is transparent so the same file serves both", () => {
    const mail = renderEmail({ ...base, scheme: "adaptive" });
    expect(mail.html).toMatch(/class="k-text" aria-hidden="true"/);
  });
});

describe.each(KIT_TEMPLATES.flatMap((t) => t.samples.map((s) => ({ t, s, name: `${t.id} / ${s.id}` }))))("kit template $name", ({ t, s }) => {
  it("shows the logo first and starts its plain text with the brand", () => {
    const mail = t.render(s.data, TEST_CTX);
    expect(imgTags(mail.html)[0]).toContain(`/${BRAND_DIR}/${BRAND_MARK.file}"`);
    expect(mail.text.startsWith(`${BRAND_NAME}\n`)).toBe(true);
    // Nothing in the page is a picture before the logo.
    expect(mail.html.indexOf("<img")).toBe(mail.html.indexOf(`<img src="${TEST_CTX.assetDir}/${BRAND_DIR}/${BRAND_MARK.file}"`));
  });
});

describe("the animated header bands", () => {
  const TEMPLATE_IDS = ["athlete-welcome", "coach-athlete-joined", "program-updated", "weekly-summary", "workout-completed", "clips-ready", "coach-commented", "athlete-replied"];

  it("has one band per kit template that opts in, named by the template id", () => {
    expect([...MOTION_BANDS.keys()].sort()).toEqual([...TEMPLATE_IDS].sort());
  });

  it.each(TEMPLATE_IDS)("%s: the GIF and its still exist, are in budget, are at most 600px wide and 2x sharp, and carry alt text", (name) => {
    const band = motionBand(name);
    const entries = motionManifest.assets.filter((a) => a.name === name);
    expect(entries.map((a) => a.kind).sort()).toEqual(["animation", "still"]);
    for (const a of entries) {
      const file = path.join(MOTION_PATH, a.file);
      expect(existsSync(file), a.file).toBe(true);
      expect(statSync(file).size, a.file).toBe(a.bytes);
      expect(a.bytes, `${a.file} within its ${a.budgetBytes} byte budget`).toBeLessThanOrEqual(a.budgetBytes);
      expect(a.budgetBytes).toBeLessThanOrEqual(400 * 1024);
      expect(a.displayWidth).toBeLessThanOrEqual(600);
      expect(a.alt.trim().length, a.file).toBeGreaterThan(10);
    }
    expect(band.width).toBeLessThanOrEqual(600);
    expect(gifInfo(path.join(MOTION_PATH, band.gif))).toMatchObject({ signature: "GIF89a", width: band.width * 2, height: band.height * 2 });
    expect(pngSize(path.join(MOTION_PATH, band.still))).toEqual({ width: band.width * 2, height: band.height * 2 });
  });

  it.each(TEMPLATE_IDS)("%s: loops a finite number of times, so it rests on its last frame", (name) => {
    const { loops } = gifInfo(path.join(MOTION_PATH, motionBand(name).gif));
    expect(loops).not.toBeNull();
    expect(loops).toBeGreaterThan(0); // 0 would be forever
    expect(loops).toBeLessThanOrEqual(3);
  });

  it.each(TEMPLATE_IDS)("%s: the block draws the GIF with the manifest's alt, our asset directory, no token, and nothing in the plain text", (name) => {
    const band = motionBand(name);
    const block = motion({ name });
    const mail = renderEmail({ subject: "S", preheader: "P", scheme: "adaptive", ctx: TEST_CTX, blocks: [block] });
    const tags = imgTags(withoutLogo(mail.html));
    expect(tags).toHaveLength(1);
    const src = attr(tags[0], "src")!;
    expect(src).toBe(`${TEST_CTX.assetDir}/${MOTION_DIR}/${band.gif}`);
    expect(src).not.toMatch(/[?#]/);
    expect(attr(tags[0], "alt")).toBe(band.alt);
    expect(Number(attr(tags[0], "width"))).toBe(band.width);
    expect(attr(tags[0], "style")).toContain(`width:100%;max-width:${band.width}px`);
    expect(block.text).toBe("");
    expect(mail.text).not.toContain(band.alt);
    expect(visibleText(block.html({ p: LIGHT, ctx: TEST_CTX }))).toBe(""); // the band's own row carries no words and no figure
  });

  it.each(TEMPLATE_IDS)("%s: animations false sends the first-frame still and no GIF anywhere", (name) => {
    const band = motionBand(name);
    const mail = renderEmail({ subject: "S", preheader: "P", scheme: "adaptive", ctx: NO_ANIMATION, blocks: [motion({ name })] });
    expect(mail.html).not.toMatch(/\.gif/i);
    const tags = imgTags(withoutLogo(mail.html));
    expect(tags).toHaveLength(1);
    expect(attr(tags[0], "src")).toBe(`${TEST_CTX.assetDir}/${MOTION_DIR}/${band.still}`);
    expect(attr(tags[0], "alt")).toBe(band.alt);
    // Same words and same plain text either way.
    const on = renderEmail({ subject: "S", preheader: "P", scheme: "adaptive", ctx: TEST_CTX, blocks: [motion({ name })] });
    expect(mail.text).toBe(on.text);
  });

  it("has no per-recipient part in any band address, and rejects a name the manifest does not list", () => {
    for (const band of MOTION_BANDS.values()) {
      for (const ctx of [TEST_CTX, NO_ANIMATION]) {
        const mail = renderEmail({ subject: "S", preheader: "P", scheme: "dark", ctx, blocks: [motion({ name: band.name })] });
        for (const url of urlsIn(mail.html).filter((u) => u.includes(`/${MOTION_DIR}/`))) expect(url).toMatch(/^https:\/\/www\.sticksnboulders\.co\.uk\/email\/motion\/[a-z0-9-]+(-still\.png|\.gif)$/);
      }
    }
    expect(() => motionBand("../../etc/passwd")).toThrow(/not in public\/email\/motion\/manifest\.json/);
    expect(() => motion({ name: "nope" })).toThrow();
  });

  it("every kit template that wires a band uses at most one, and it sits right under the logo, above the headline", () => {
    for (const t of KIT_TEMPLATES) {
      for (const s of t.samples) {
        const html = t.render(s.data, TEST_CTX).html;
        const bands = html.match(/\/email\/motion\/[a-z0-9-]+\.gif/g) ?? [];
        expect(bands.length, `${t.id} / ${s.id}`).toBeLessThanOrEqual(1);
        if (bands.length === 1) {
          const at = html.indexOf(bands[0]);
          expect(html.indexOf(`/${BRAND_DIR}/${BRAND_MARK.file}`), t.id).toBeLessThan(at);
          expect(at, t.id).toBeLessThan(html.indexOf("<h1"));
        }
      }
    }
  });
});

describe("the eight templates wire their own band", () => {
  const WIRED = ["athlete-welcome", "coach-athlete-joined", "program-updated", "weekly-summary", "workout-completed", "clips-ready", "coach-commented", "athlete-replied"];

  it.each(WIRED)("%s: every sample carries its own band, once, as the only animation, under the logo and above the headline", (id) => {
    const t = EMAIL_TEMPLATES.find((x) => x.id === id)!;
    expect(t, id).toBeDefined();
    for (const s of t.samples) {
      const html = t.render(s.data, TEST_CTX).html;
      expect(html.match(/\.gif/gi) ?? [], `${id} / ${s.id}: one animation, counting every picture`).toHaveLength(1);
      expect(html).toContain(`src="${TEST_CTX.assetDir}/${MOTION_DIR}/${id}.gif"`);
      const logoAt = html.indexOf(`/${BRAND_DIR}/${BRAND_MARK.file}`);
      const bandAt = html.indexOf(`/${MOTION_DIR}/${id}.gif`);
      expect(logoAt).toBeGreaterThan(-1);
      expect(bandAt).toBeGreaterThan(logoAt);
      expect(bandAt).toBeLessThan(html.indexOf("<h1"));
      // Nothing but the logo's table sits between the two: the band is the first block.
      expect(html.slice(logoAt, bandAt)).not.toMatch(/<h1|<p\b/);
    }
  });

  it.each(WIRED)("%s: with animations off no GIF is sent, and the words and plain text do not change", (id) => {
    const t = EMAIL_TEMPLATES.find((x) => x.id === id)!;
    for (const s of t.samples) {
      const on = t.render(s.data, TEST_CTX);
      const off = t.render(s.data, NO_ANIMATION);
      expect(off.html, `${id} / ${s.id}`).not.toMatch(/\.gif/i);
      expect(off.html).toContain(`/${MOTION_DIR}/${id}-still.png`);
      expect(off.text).toBe(on.text);
      expect(visibleText(off.html)).toBe(visibleText(on.html));
    }
  });
});

