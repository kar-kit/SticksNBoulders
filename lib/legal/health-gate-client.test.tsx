import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { consentServer, fakeFetch, resetConsentServer, seedConsent } from "@/components/consent/test-kit";
import { HEALTH_CONSENT_VERSION, PRIVACY_VERSION, TERMS_VERSION } from "./versions";

/**
 * The browser's gate, with the flag off (production) and on. The hook picks
 * its implementation when the module loads, so each case sets the env and
 * re-imports.
 */

vi.mock("@/appwrite/browser-client", async () => (await import("@/components/consent/test-kit")).fakeBrowserClient);
vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({ state: { status: "signed-in", user: { id: "u1", name: "J", email: "j@e.com" } }, refresh: vi.fn() }),
}));

async function load(flag: "on" | "") {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", flag);
  const client = await import("./health-gate-client");
  const store = await import("./consent-store");
  return { client, store };
}

beforeEach(() => {
  resetConsentServer();
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  for (const kind of ["age18", "terms", "privacy"] as const) {
    seedConsent({ user_id: "u1", kind, version: kind === "privacy" ? PRIVACY_VERSION : TERMS_VERSION });
  }
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("flag off (production)", () => {
  it("is open without reading anything", async () => {
    const { client } = await load("");
    expect(await client.healthHeldFor("u1")).toBe(true);
    expect(consentServer.reads).toBe(0);
    const { result } = renderHook(() => client.useHealthConsent());
    expect(result.current).toEqual({ status: "open" });
    expect(client.isClosed(result.current)).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(consentServer.reads).toBe(0);
  });
});

describe("flag on", () => {
  it("is shut for someone who never agreed, says so, and opens when they agree", async () => {
    const { client, store } = await load("on");
    expect(await client.healthHeldFor("u1")).toBe(false);
    const { result } = renderHook(() => client.useHealthConsent());
    await waitFor(() => expect(result.current).toEqual({ status: "closed", reason: "never" }));
    await act(async () => {
      await store.saveConsents("u1", "settings", [{ kind: "health", version: HEALTH_CONSENT_VERSION, granted: true }]);
    });
    await waitFor(() => expect(result.current).toEqual({ status: "open" }));
  });

  it("reads withdrawn as withdrawn, and an old grant as outdated", async () => {
    seedConsent({ user_id: "u1", kind: "health", version: HEALTH_CONSENT_VERSION, granted: false });
    const withdrawn = await load("on");
    const a = renderHook(() => withdrawn.client.useHealthConsent());
    await waitFor(() => expect(a.result.current).toEqual({ status: "closed", reason: "withdrawn" }));
    cleanup();
    resetConsentServer();
    seedConsent({ user_id: "u1", kind: "health", version: "2020-01-01" });
    const old = await load("on");
    const b = renderHook(() => old.client.useHealthConsent());
    await waitFor(() => expect(b.result.current).toEqual({ status: "closed", reason: "outdated" }));
  });

  it("stays open while the consent cannot be read (offline), because the server enforces", async () => {
    consentServer.reachable = false;
    const { client } = await load("on");
    const { result } = renderHook(() => client.useHealthConsent());
    await new Promise((r) => setTimeout(r, 30));
    expect(result.current).toEqual({ status: "unknown" });
    expect(client.isClosed(result.current)).toBe(false);
  });

  it("a write asks again after a minute, so a withdrawal on another device takes effect", async () => {
    seedConsent({ user_id: "u1", kind: "health", version: HEALTH_CONSENT_VERSION, granted: true });
    const { client } = await load("on");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      expect(await client.healthHeldFor("u1")).toBe(true);
      seedConsent({ user_id: "u1", kind: "health", version: HEALTH_CONSENT_VERSION, granted: false });
      expect(await client.healthHeldFor("u1")).toBe(true); // within the minute: trusted
      vi.setSystemTime(Date.now() + 61_000);
      expect(await client.healthHeldFor("u1")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("throws when the consent cannot be read, so the offline queue retries", async () => {
    const { client } = await load("on");
    consentServer.reachable = false;
    await expect(client.healthHeldFor("u1")).rejects.toThrow();
  });

  it("tells an upload the moment health is turned off", async () => {
    seedConsent({ user_id: "u1", kind: "health", version: HEALTH_CONSENT_VERSION, granted: true });
    const { client, store } = await load("on");
    await store.readMyConsents("u1");
    const closed = vi.fn();
    const stop = client.watchHealthClosed("u1", closed);
    await new Promise((r) => setTimeout(r, 10));
    await store.saveConsents("u1", "settings", [{ kind: "health", version: HEALTH_CONSENT_VERSION, granted: false }]);
    expect(closed).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe("discardClipFile (B1)", () => {
  it("deletes the clip, its poster and its proxy, so none of them stays readable to a coach", async () => {
    const { client } = await load("on");
    const { posterIdFor } = await import("@/appwrite/documents/poster");
    const { proxyIdFor } = await import("@/appwrite/documents/proxy");
    await client.discardClipFile("clip1");
    expect(consentServer.fileDeletes.sort()).toEqual(
      ["set_videos/clip1", `set_video_posters/${posterIdFor("clip1")}`, `set_video_proxies/${proxyIdFor("clip1")}`].sort(),
    );
  });

  it("goes on to the next file when one is already gone, and never throws", async () => {
    const { client } = await load("on");
    consentServer.filesGone = ["set_videos/clip1"];
    await expect(client.discardClipFile("clip1")).resolves.toBeUndefined();
    expect(consentServer.fileDeletes).toHaveLength(3);
  });

  it("does not throw when offline", async () => {
    const { client } = await load("on");
    consentServer.reachable = false;
    await expect(client.discardClipFile("clip1")).resolves.toBeUndefined();
  });
});
