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
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ replace }),
}));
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
    PublicHome: (await import("./public-home/page")).default,
    sitemap: (await import("./sitemap")).default,
    robots: (await import("./robots")).default,
    about: (await import("./about/page")).default,
    pricing: (await import("./pricing/page")).default,
    contact: (await import("./contact/page")).default,
    terms: (await import("./terms/page")).default,
    privacy: (await import("./privacy/page")).default,
    POST: (await import("./api/request-access/route")).POST,
    config: (await import("../next.config")).default,
  };
}

describe("with the public site off (production's setting)", () => {
  it("leaves `/` alone: no rewrite, and the page it would rewrite to is a 404", async () => {
    const m = await load();
    expect(await m.config.rewrites?.()).toEqual([]);
    expect(() => m.PublicHome()).toThrow();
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
  it("rewrites `/` to the public page, which renders for a stranger", async () => {
    vi.stubEnv("NEXT_PUBLIC_PUBLIC_SITE", "on");
    const m = await load();
    expect(await m.config.rewrites?.()).toMatchObject({ beforeFiles: [{ source: "/", destination: "/public-home" }] });
    render(<m.PublicHome />);
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
    expect(replace).not.toHaveBeenCalled(); // a signed-out visitor in a browser tab stays on the page (root-gate.test.tsx holds the redirects)
    expect(m.sitemap().length).toBeGreaterThan(0);
    expect(m.robots()).toMatchObject({ rules: { disallow: expect.arrayContaining(["/public-home"]) } });
  });
});
