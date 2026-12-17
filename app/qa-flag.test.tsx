import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The flag-off promise: with NEXT_PUBLIC_SNB_QA unset, the title, install name,
// iOS title and layout are exactly what they were, and no banner renders.

vi.mock("next/font/google", () => ({
  Archivo: () => ({ variable: "archivo" }),
  IBM_Plex_Mono: () => ({ variable: "plex" }),
}));
vi.mock("@/lib/auth/session-context", () => ({ SessionProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/components/pwa/service-worker", () => ({ ServiceWorker: () => null }));

async function load(qa: string | undefined) {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_SNB_QA", qa ?? "");
  vi.stubEnv("NEXT_PUBLIC_SNB_BUILD_ID", "723b0af0e62e");
  const layout = await import("./layout");
  const manifest = (await import("./manifest")).default;
  return { layout, manifest };
}

afterEach(() => vi.unstubAllEnvs());

describe("flag off (production)", () => {
  it("keeps the exact title, application name and iOS title", async () => {
    const { layout } = await load(undefined);
    expect(layout.metadata.title).toBe("Sticks N Boulders");
    expect(layout.metadata.applicationName).toBe("Sticks N Boulders");
    expect(layout.metadata.appleWebApp).toMatchObject({ title: "SnB" });
  });

  it("keeps the exact install manifest names", async () => {
    const { manifest } = await load(undefined);
    expect(manifest().name).toBe("Sticks N Boulders");
    expect(manifest().short_name).toBe("SnB");
  });

  it("renders no banner", async () => {
    const { layout } = await load(undefined);
    const html = document.createElement("div");
    const tree = layout.default({ children: <p>page</p> } as never);
    render(tree, { container: html, baseElement: html });
    expect(html.querySelector("[data-qa-banner]")).toBeNull();
  });

  it.each(["0", "true", "on"])("stays off for %j", async (value) => {
    const { layout } = await load(value);
    expect(layout.metadata.title).toBe("Sticks N Boulders");
  });
});

describe("flag on (QA)", () => {
  it("prefixes every page title with QA", async () => {
    const { layout } = await load("1");
    expect(layout.metadata.title).toEqual({ default: "QA Sticks N Boulders", template: "QA %s" });
  });

  it("installs under a distinct name", async () => {
    const { layout, manifest } = await load("1");
    expect(manifest().name).toBe("QA Sticks N Boulders");
    expect(manifest().short_name).toBe("SnB QA");
    expect(layout.metadata.appleWebApp).toMatchObject({ title: "SnB QA" });
  });

  it("renders the banner with the short sha", async () => {
    const { layout } = await load("1");
    const html = document.createElement("div");
    render(layout.default({ children: <p>page</p> } as never), { container: html, baseElement: html });
    expect(html.querySelector("[data-qa-banner]")?.textContent).toBe("QA build 723b0af");
  });
});
