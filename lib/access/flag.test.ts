import { accessCodeGateOn } from "./flag";

afterEach(() => vi.unstubAllEnvs());

describe("accessCodeGateOn", () => {
  it("is off when the variable is unset, which is how production runs", () => {
    vi.stubEnv("NEXT_PUBLIC_ACCESS_CODE_GATE", undefined);
    expect(accessCodeGateOn()).toBe(false);
  });

  it('is on only for the exact string "on"', () => {
    vi.stubEnv("NEXT_PUBLIC_ACCESS_CODE_GATE", "on");
    expect(accessCodeGateOn()).toBe(true);
  });

  it.each(["", "off", "ON", "true", "1", " on"])("is off for %j", (value) => {
    // A gate that half-turns-on for a typo would send the form to a route that
    // answers 404 while the cap is not set.
    vi.stubEnv("NEXT_PUBLIC_ACCESS_CODE_GATE", value);
    expect(accessCodeGateOn()).toBe(false);
  });
});
