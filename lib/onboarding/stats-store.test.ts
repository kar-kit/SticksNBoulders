import { healthState } from "./stats-store";

/**
 * Whether the step may ask bodyweight. With the consent flow off there is no
 * consent step, so the answer is "unknown" (ask nothing, say it is off for
 * now), never "open", and never "closed" ("you have not agreed" would be
 * false). Mr. Mackey, 11 Dec 2026.
 */

const held = vi.fn<(userId: string) => Promise<boolean>>();
vi.mock("@/lib/legal/health-gate-client", () => ({ healthHeldFor: (userId: string) => held(userId) }));
vi.mock("@/lib/bodyweight/store", () => ({ fetchLatestBodyweight: vi.fn(), logBodyweight: vi.fn() }));
vi.mock("@/lib/exercises/library", () => ({ fetchExerciseLibrary: vi.fn() }));
vi.mock("@/lib/profile/profile-store", () => ({ ensureMyProfile: vi.fn(), saveProfile: vi.fn() }));
vi.mock("@/lib/strength/reference-max-store", () => ({
  fetchReferenceMaxes: vi.fn(),
  reportMax: vi.fn(),
  MaxExistsError: class extends Error {},
}));

beforeEach(() => {
  held.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("healthState", () => {
  it("is unknown with the flag unset, and never reads the consent", async () => {
    held.mockResolvedValue(true);
    expect(await healthState("u1")).toBe("unknown");
    expect(held).not.toHaveBeenCalled();
  });

  it("is unknown with the flag set to anything but on", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "off");
    held.mockResolvedValue(true);
    expect(await healthState("u1")).toBe("unknown");
  });

  it("is open with the flag on and the consent granted", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    held.mockResolvedValue(true);
    expect(await healthState("u1")).toBe("open");
  });

  it("is closed with the flag on and the consent not granted", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    held.mockResolvedValue(false);
    expect(await healthState("u1")).toBe("closed");
  });

  it("is unknown with the flag on when the consent cannot be read", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    held.mockRejectedValue(new Error("offline"));
    expect(await healthState("u1")).toBe("unknown");
  });
});
