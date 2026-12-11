// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EMAIL_TEMPLATES } from "../lib/marketing/email/registry";
import { createEmailPreviews, EMAIL_ASSET_TYPES, EMAIL_FIXTURE_TYPES } from "./email-previews";

const previews = createEmailPreviews({
  html: readFileSync(new URL("./emails.html", import.meta.url), "utf8"),
  assetDir: fileURLToPath(new URL("../public/email/", import.meta.url)),
});

describe("the real preview wiring", () => {
  it("lists every registered template, grouped, and renders each sample in each scheme it has", () => {
    expect(previews.templates.map((t) => t.id).sort()).toEqual(EMAIL_TEMPLATES.map((t) => t.id).sort());
    const groups = new Set((previews.groups ?? []).map((g) => g.id));
    for (const t of previews.templates) {
      expect(groups.has(t.group as never), t.id).toBe(true);
      for (const s of t.samples ?? []) {
        for (const scheme of t.schemes) expect(previews.render(t.id, scheme, s.id)?.html.length, `${t.id}/${s.id}/${scheme}`).toBeGreaterThan(500);
      }
    }
  });

  it("answers null for an unknown template or an unlisted sample", () => {
    expect(previews.render("nope", "dark")).toBeNull();
    expect(previews.render("auto-reply", "dark", "nope")).toBeNull();
  });

  it("serves the closed asset list and the fixtures, and nothing else", () => {
    for (const name of Object.keys(EMAIL_ASSET_TYPES)) expect(previews.asset(name)?.bytes.length, name).toBeGreaterThan(100);
    for (const name of Object.keys(EMAIL_FIXTURE_TYPES)) expect(previews.asset(name)?.bytes.length, name).toBeGreaterThan(100);
    expect(previews.asset("fixtures/poster.jpg")?.type).toBe("image/jpeg");
    for (const name of ["server.mts", "../x", "fixtures/../hero.gif", "fixtures/missing.jpg", "constructor", "__proto__"]) expect(previews.asset(name), name).toBeNull();
  });

  it("uses only fixtures that every kit template points at (a poster that is not listed would 404 in the preview)", () => {
    const urls = EMAIL_TEMPLATES.flatMap((t) => t.samples.map((s) => t.render(s.data, { assetDir: "/emails/assets", appUrl: "https://www.sticksnboulders.co.uk" }).html));
    for (const html of urls) for (const m of html.matchAll(/\/emails\/assets\/(fixtures\/[A-Za-z0-9._-]+)/g)) expect(Object.keys(EMAIL_FIXTURE_TYPES)).toContain(m[1]);
  });
});
