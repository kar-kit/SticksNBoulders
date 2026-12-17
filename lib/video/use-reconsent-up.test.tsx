import { act, renderHook, waitFor } from "@testing-library/react";

/**
 * The hook reads the consent flag once, when its module loads (docs/consent.md),
 * so each test sets the env and imports it fresh.
 */

const consents = vi.hoisted(() => ({
  known: null as unknown,
  read: vi.fn(),
  listeners: new Set<() => void>(),
  needsRequired: vi.fn(),
}));
vi.mock("@/lib/legal/consent-store", () => ({
  knownConsents: () => consents.known,
  readMyConsents: consents.read,
  subscribeConsents: (listener: () => void) => {
    consents.listeners.add(listener);
    return () => void consents.listeners.delete(listener);
  },
}));
vi.mock("@/lib/legal/consent", () => ({ needsRequired: consents.needsRequired }));

async function load(flag: string) {
  vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", flag);
  vi.resetModules();
  return (await import("./use-reconsent-up")).useReconsentUp;
}

const online = (value: boolean) => vi.spyOn(navigator, "onLine", "get").mockReturnValue(value);

beforeEach(() => {
  vi.clearAllMocks();
  consents.known = null;
  consents.listeners.clear();
  consents.read.mockResolvedValue({});
  consents.needsRequired.mockReturnValue(false);
  online(true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("whether the re-consent screen is up", () => {
  it("with the flag off is never up, and reads nothing", async () => {
    const useReconsentUp = await load("");
    const { result } = renderHook(() => useReconsentUp("joey", true));
    expect(result.current).toBe(false);
    expect(consents.read).not.toHaveBeenCalled();
  });

  it("is not asked when there is nothing to show", async () => {
    const useReconsentUp = await load("on");
    const { result } = renderHook(() => useReconsentUp("joey", false));
    expect(result.current).toBe(false);
    expect(consents.read).not.toHaveBeenCalled();
  });

  it("holds until the consent rows have been read, then follows what the gate would do", async () => {
    consents.read.mockImplementation(async () => {
      consents.known = { terms: null };
      return consents.known;
    });
    consents.needsRequired.mockReturnValue(true);
    const useReconsentUp = await load("on");
    const { result } = renderHook(() => useReconsentUp("joey", true));
    expect(result.current).toBe(true); // unknown holds
    await waitFor(() => expect(consents.read).toHaveBeenCalledWith("joey"));
    await waitFor(() => expect(result.current).toBe(true)); // the Terms are out of date: the gate shows
  });

  it("lets go when the required consents are current", async () => {
    consents.known = { terms: "current" };
    consents.needsRequired.mockReturnValue(false);
    const useReconsentUp = await load("on");
    const { result } = renderHook(() => useReconsentUp("joey", true));
    await waitFor(() => expect(result.current).toBe(false));
  });

  it("lets go once the athlete has accepted, when the consent store reports it", async () => {
    consents.known = { terms: "old" };
    consents.needsRequired.mockReturnValue(true);
    const useReconsentUp = await load("on");
    const { result } = renderHook(() => useReconsentUp("joey", true));
    await waitFor(() => expect(result.current).toBe(true));
    consents.needsRequired.mockReturnValue(false);
    act(() => consents.listeners.forEach((listener) => listener()));
    await waitFor(() => expect(result.current).toBe(false));
  });

  it("fails open when the read fails, as the gate does", async () => {
    consents.read.mockRejectedValue(new TypeError("Failed to fetch"));
    const useReconsentUp = await load("on");
    const { result } = renderHook(() => useReconsentUp("joey", true));
    await waitFor(() => expect(result.current).toBe(false));
  });

  it("is not up offline: the gate shows nothing without signal", async () => {
    online(false);
    const useReconsentUp = await load("on");
    const { result } = renderHook(() => useReconsentUp("joey", true));
    await waitFor(() => expect(result.current).toBe(false));
    expect(consents.read).not.toHaveBeenCalled();
  });
});
