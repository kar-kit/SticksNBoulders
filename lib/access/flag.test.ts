import { accessCodeGateOn } from "./flag";

afterEach(() => vi.unstubAllEnvs());

describe("accessCodeGateOn", () => {
  it("is on when the variable is unset, which is how production runs", () => {
    vi.stubEnv("NEXT_PUBLIC_ACCESS_CODE_GATE", undefined);
    expect(accessCodeGateOn()).toBe(true);
  });

  it('is off only for the exact string "off", the emergency kill switch', () => {
    vi.stubEnv("NEXT_PUBLIC_ACCESS_CODE_GATE", "off");
    expect(accessCodeGateOn()).toBe(false);
  });

  it.each(["", "on", "OFF", "Off", "false", "0", "no", " off", "off "])("stays on for %j", (value) => {
    // A gate that half-turns-off for a typo would open public sign-up.
    vi.stubEnv("NEXT_PUBLIC_ACCESS_CODE_GATE", value);
    expect(accessCodeGateOn()).toBe(true);
  });
});
