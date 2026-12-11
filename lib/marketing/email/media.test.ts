import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { APP_IMAGE_CAPTION } from "./kit";
import { APP_IMAGES, appImage } from "./kit/app-images";
import { TEST_CTX, visibleText } from "./kit/testing";
import { EMAIL_TEMPLATES } from "./registry";

/**
 * The checks every template gets for the real-app pictures (kit/app-images.ts,
 * the `appScreenshot` block), in every sample. They hold for a template that has
 * no picture too, so a later template is covered the day it adds one.
 *
 * Rules (docs/email-media.md): the manifest's alt text, a fixed example caption
 * under any picture that shows fixture figures, an absolute https address on our
 * own asset directory with no query or token, a file that exists, one large picture
 * an email, and a render that is complete without the picture.
 */

const APP_DIR = path.resolve(import.meta.dirname, "../../../public/email/app");
const NO_IMAGES = { ...TEST_CTX, appImages: false };
const flat = (t: string) => t.replace(/\s+/g, " ").trim();
const ORIGIN_DIR = `${TEST_CTX.assetDir}/app/`;

const imgTags = (html: string) => [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const appImgTags = (html: string) => imgTags(html).filter((t) => (attr(t, "src") ?? "").includes("/email/app/"));
const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#39;/g, "'");

const cases = EMAIL_TEMPLATES.flatMap((t) => t.samples.map((s) => ({ t, s, name: `${t.id} / ${s.id}` })));

describe("app pictures in every template", () => {
  it("covers a registry that has templates", () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  it.each(cases)("$name: each picture has the manifest's alt text, a real file, and a plain https address with no token", ({ t, s }) => {
    for (const tag of appImgTags(t.render(s.data, TEST_CTX).html)) {
      const src = attr(tag, "src")!;
      expect(src.startsWith(ORIGIN_DIR), src).toBe(true);
      const file = src.slice(ORIGIN_DIR.length);
      expect(file, src).toMatch(/^[A-Za-z0-9._@-]+\.(png|gif)$/); // no query, no fragment, no sub-path
      expect(existsSync(path.join(APP_DIR, file)), `${file} exists in public/email/app`).toBe(true);
      const known = [...APP_IMAGES.values()].find((i) => i.file === file);
      expect(known, `${file} is in the manifest`).toBeDefined();
      expect(unescape(attr(tag, "alt") ?? ""), file).toBe(known!.alt);
      expect(known!.alt.trim().length, file).toBeGreaterThan(10);
      expect(Number(attr(tag, "width")), file).toBe(known!.width);
      expect(known!.width, file).toBeLessThanOrEqual(600);
      const srcset = attr(tag, "srcset");
      if (known!.file2x) {
        expect(srcset, file).toBe(`${src} 1x, ${ORIGIN_DIR}${known!.file2x} 2x`);
        expect(existsSync(path.join(APP_DIR, known!.file2x)), known!.file2x).toBe(true);
      } else {
        expect(srcset, file).toBeUndefined();
      }
      // Fits a phone: it shrinks to the column, never overflows it.
      expect(attr(tag, "style"), file).toContain(`width:100%;max-width:${known!.width}px`);
    }
  });

  it.each(cases)("$name: a picture with fixture figures carries the example caption, in words a reader cannot take for their own data", ({ t, s }) => {
    const html = t.render(s.data, TEST_CTX).html;
    for (const tag of appImgTags(html)) {
      const file = attr(tag, "src")!.slice(ORIGIN_DIR.length);
      const known = [...APP_IMAGES.values()].find((i) => i.file === file)!;
      if (known.showsFigures) expect(visibleText(html), file).toContain(APP_IMAGE_CAPTION);
    }
    if (appImgTags(html).some((tag) => APP_IMAGES.get(attr(tag, "src")!.slice(ORIGIN_DIR.length).replace(/(@2x)?\.(png|gif)$/, ""))?.showsFigures)) {
      expect(visibleText(html)).toMatch(/\bexample\b/i);
      expect(visibleText(html)).toMatch(/\binvented\b/i);
    }
  });

  it.each(cases)("$name: at most one large picture, counting a clip poster", ({ t, s }) => {
    const html = t.render(s.data, TEST_CTX).html;
    const posters = [...html.matchAll(/background-image:url\(([^)]*\/email\/app\/[^)]*)\)/g)].length;
    expect(appImgTags(html).length + posters).toBeLessThanOrEqual(1);
  });

  it.each(cases)("$name: renders complete without its picture, and the plain text never carries it", ({ t, s }) => {
    const withPic = t.render(s.data, TEST_CTX);
    const without = t.render(s.data, NO_IMAGES);
    expect(appImgTags(without.html), "no app picture with appImages off").toHaveLength(0);
    expect(without.html).not.toContain("/email/app/app-");
    expect(without.text, "the plain-text part is the same with or without the picture").toBe(withPic.text);
    for (const tag of appImgTags(withPic.html)) {
      const alt = unescape(attr(tag, "alt") ?? "");
      expect(withPic.text, "alt text is not in the plain-text part").not.toContain(alt);
    }
    expect(withPic.text).not.toContain(APP_IMAGE_CAPTION);
    // What a reader sees is the same words, plus the caption.
    expect(flat(visibleText(withPic.html).replace(APP_IMAGE_CAPTION, ""))).toBe(flat(visibleText(without.html)));
  });
});

describe("which emails carry an app picture", () => {
  // Joey's review, 2026-12-11: the example screenshot stays in the coach's "athlete joined" email only.
  const EXAMPLE_CAPTION = /Example from the app/i;
  const ONLY = "coach-athlete-joined";

  it.each(cases)("$name: renders an appScreenshot or the example caption only in coach-athlete-joined", ({ t, s }) => {
    const mail = t.render(s.data, TEST_CTX);
    if (t.id === ONLY) {
      expect(appImgTags(mail.html), "the one email that keeps its picture").toHaveLength(1);
      expect(visibleText(mail.html)).toMatch(EXAMPLE_CAPTION);
    } else {
      expect(appImgTags(mail.html), "no app picture").toHaveLength(0);
      expect(visibleText(mail.html)).not.toMatch(EXAMPLE_CAPTION);
      expect(mail.text).not.toMatch(EXAMPLE_CAPTION);
    }
  });
});

describe("the picture catalog", () => {
  const manifest = JSON.parse(readFileSync(path.join(APP_DIR, "manifest.json"), "utf8")) as {
    assets: Array<{ name: string; file: string; density: number; kind: string; displayWidth: number; width: number; height: number; alt: string; showsFigures: boolean }>;
  };

  it("lists every manifest picture, with the manifest's own alt, size and files", () => {
    const names = new Set(manifest.assets.map((a) => a.name));
    expect([...APP_IMAGES.keys()].sort()).toEqual([...names].sort());
    for (const a of manifest.assets.filter((m) => m.density === 1)) {
      const img = appImage(a.name);
      expect(img.file).toBe(a.file);
      expect(img.alt).toBe(a.alt);
      expect(img.width).toBe(a.displayWidth);
      expect(img.height).toBe(Math.round((a.height * a.displayWidth) / a.width));
      expect(img.showsFigures).toBe(a.showsFigures);
      expect(img.animated).toBe(a.kind === "animation");
    }
  });

  it("every figure-showing picture is flagged, and only the drawn poster is not", () => {
    expect([...APP_IMAGES.values()].filter((i) => !i.showsFigures).map((i) => i.name)).toEqual(["app-clip-poster"]);
  });

  it("has a caption with no em dash and no claim about the reader", () => {
    expect(APP_IMAGE_CAPTION).toMatch(/^Example from the app/);
    expect(APP_IMAGE_CAPTION).not.toMatch(/[–—]/);
    expect(APP_IMAGE_CAPTION).not.toMatch(/\b(your|you|yours)\b/i);
  });
});
