// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The public site ships dark: production is promoted by fast-forwarding `prod`
 * to `dev`, so merging it must not change what a current user sees until
 * NEXT_PUBLIC_PUBLIC_SITE is set. This holds the "off" half of that promise
 * (the "on" half is marketing-pages.test.tsx).
 */

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({ state: { status: "signed-out" }, recordMode: vi.fn() }),
}));

beforeEach(() => {
  replace.mockClear();
  vi.unstubAllEnvs();
});
afterEach(cleanup);

async function load() {
  vi.resetModules();
  return {
    Home: (await import("./page")).default,
    generateMetadata: (await import("./page")).generateMetadata,
    generateViewport: (await import("./page")).generateViewport,
    sitemap: (await import("./sitemap")).default,
    robots: (await import("./robots")).default,
    about: (await import("./about/page")).default,
    pricing: (await import("./pricing/page")).default,
    contact: (await import("./contact/page")).default,
    terms: (await import("./terms/page")).default,
    privacy: (await import("./privacy/page")).default,
    POST: (await import("./api/request-access/route")).POST,
  };
}

describe("with the public site off (production's setting)", () => {
  it("serves the root exactly as before: the redirecting Landing, no page, no metadata of its own", async () => {
    const m = await load();
    const { container } = render(<m.Home />);
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(replace).toHaveBeenCalledTimes(1);
    expect(m.generateMetadata()).toEqual({});
    expect(m.generateViewport()).toEqual({});
  });

  it("answers 404 for every other public page and the sign-up route", async () => {
    const m = await load();
    for (const page of [m.about, m.pricing, m.contact, m.terms, m.privacy]) expect(() => page()).toThrow();
    const res = await m.POST(new Request("http://localhost/api/request-access", { method: "POST", body: "{}" }));
    expect(res.status).toBe(404);
  });

  it("lists nothing in the sitemap and adds no crawl rules", async () => {
    const m = await load();
    expect(m.sitemap()).toEqual([]);
    expect(m.robots()).toEqual({ rules: { userAgent: "*", allow: "/" } });
  });
});

describe("with the public site on", () => {
  it("serves the page and keeps the redirect for people who have an account", async () => {
    vi.stubEnv("NEXT_PUBLIC_PUBLIC_SITE", "on");
    const m = await load();
    render(<m.Home />);
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
    expect(m.generateViewport()).toMatchObject({ userScalable: true });
    expect(m.sitemap().length).toBeGreaterThan(0);
  });
});
