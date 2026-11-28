// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AboutPage from "./about/page";
import ContactPage from "./contact/page";
import PricingPage from "./pricing/page";
import PrivacyPage, { metadata as privacyMeta } from "./privacy/page";
import TermsPage, { metadata as termsMeta } from "./terms/page";
import robots from "./robots";
import sitemap from "./sitemap";
import { MarketingPage } from "@/components/marketing/marketing-page";
import { LEGAL_REVIEWED } from "@/lib/marketing/config";
import { FAQS } from "@/lib/marketing/faq";

/**
 * The public pages make promises on the product's behalf, so this test holds the
 * ones the 2026-11-27 data audit said must not be made: a backup, a full
 * export, encryption at rest, instant deletion. If one of these phrases comes
 * back, the product has to have changed first.
 */

vi.stubEnv("NEXT_PUBLIC_PUBLIC_SITE", "on");

vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({ state: { status: "signed-out" }, recordMode: vi.fn() }),
}));

afterEach(cleanup);

const PAGES = {
  home: () => <MarketingPage />,
  about: () => <AboutPage />,
  pricing: () => <PricingPage />,
  contact: () => <ContactPage />,
  terms: () => <TermsPage />,
  privacy: () => <PrivacyPage />,
} as const;

const NOT_PROMISED = [
  /everything exports to csv/i,
  /your data is backed up/i,
  /\bwe (back up|backup)\b/i,
  /\bdaily backups?\b/i,
  /encrypted at rest/i,
  /delete your account (and|&) (all )?your data/i,
  /\bunder-?18s? (are )?(welcome|supported)\b/i,
  /trusted by|thousands of coaches|\b#1\b/i,
  /—/, // house style: no em dashes in page copy
];

describe("every public page", () => {
  for (const [name, page] of Object.entries(PAGES)) {
    it(`${name} has one h1 and keeps to the promises the product can keep`, () => {
      const { container } = render(page());
      expect(container.querySelectorAll("h1")).toHaveLength(1);
      const text = container.textContent ?? "";
      for (const banned of NOT_PROMISED) expect(text, String(banned)).not.toMatch(banned);
    });
  }
});

describe("the legal pages", () => {
  it("print their open gaps and the draft notice until a solicitor has reviewed them", () => {
    if (LEGAL_REVIEWED) return;
    for (const page of [PAGES.terms, PAGES.privacy]) {
      const { container, unmount } = render(page());
      expect(container.textContent).toMatch(/Draft\. Not yet reviewed by a solicitor/);
      expect(container.textContent).toMatch(/\[To confirm:/);
      unmount();
    }
    expect(termsMeta.robots).toEqual({ index: false, follow: false });
    expect(privacyMeta.robots).toEqual({ index: false, follow: false });
  });

  it("do not promise billing, a cap or a backup that does not exist", () => {
    const { container } = render(PAGES.terms());
    const text = container.textContent ?? "";
    expect(text).toMatch(/Billing is not switched on yet/);
    expect(text).toMatch(/do not promise the service will be uninterrupted/);
  });
});

describe("the animated screenshots", () => {
  it("are decoration: every overlay layer is hidden from assistive tech", () => {
    const { container } = render(PAGES.home());
    const layers = [...container.querySelectorAll(".lv-layer")];
    expect(layers.length).toBeGreaterThanOrEqual(6);
    for (const layer of layers) expect(layer.getAttribute("aria-hidden")).toBe("true");
  });

  it("only move when the visitor allows it, and show nothing extra otherwise", () => {
    const { container } = render(PAGES.home());
    const css = [...container.querySelectorAll("style")].map((s) => s.textContent ?? "").find((t) => t.includes(".lv-layer")) ?? "";
    const gate = css.indexOf("@media (prefers-reduced-motion: no-preference)");
    expect(gate).toBeGreaterThan(-1);
    // Layers start hidden, and every keyframe sits behind the gate.
    expect(css.slice(0, gate)).toMatch(/\.lv-layer\{display:none/);
    expect(css.slice(0, gate)).not.toMatch(/@keyframes/);
    expect(css.slice(0, gate)).not.toMatch(/animation:/);
  });
});

describe("the hero's proof clips", () => {
  it("are three silent real clips with the coach's comment, and promise nothing the app does not do", () => {
    const { container } = render(PAGES.home());
    const videos = [...container.querySelectorAll("video")];
    expect(videos).toHaveLength(3);
    for (const v of videos) {
      expect(v.muted).toBe(true);
      expect(v.hasAttribute("poster")).toBe(true);
      expect(v.hasAttribute("controls")).toBe(false);
    }
    // A pause control exists for anything that autoplays, and the first
    // comment is in the server markup so the no-script page still has proof.
    expect(container.querySelector('button[aria-label="Play the clips"]')).not.toBeNull();
    expect(container.textContent).toContain("Moved slow but very good");
    expect(container.textContent).toContain("Ruairi Mullan coaches");
  });
});

describe("structured data and crawling", () => {
  it("the pricing page's FAQ schema carries exactly the visible questions", () => {
    const { container } = render(PAGES.pricing());
    const ld = [...container.querySelectorAll('script[type="application/ld+json"]')]
      .map((s) => JSON.parse(s.textContent ?? "{}"))
      .find((d) => d["@type"] === "FAQPage");
    expect(ld.mainEntity.map((q: { name: string }) => q.name)).toEqual(FAQS.map((f) => f.q));
    const summaries = [...container.querySelectorAll("details > summary")].map((s) => s.textContent?.trim());
    expect(summaries).toEqual(FAQS.map((f) => f.q));
  });

  it("keeps the app and the API out of crawlers and unreviewed legal pages out of the sitemap", () => {
    const rule = robots().rules;
    const disallow = (Array.isArray(rule) ? rule[0] : rule).disallow as string[];
    expect(disallow).toContain("/api/");
    const urls = sitemap().map((s) => new URL(s.url).pathname);
    expect(urls).toContain("/pricing");
    if (!LEGAL_REVIEWED) expect(urls).not.toContain("/terms");
  });
});
