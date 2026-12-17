import { QA_APP_NAME, qaBuildLabel, qaBuildOn } from "./flag";

describe("qaBuildOn", () => {
  it("is off when the variable is unset, which is how production runs", () => {
    expect(qaBuildOn({})).toBe(false);
  });

  it.each(["", "0", "true", "on", "yes", " 1", "1 "])("is off for %j: only the exact string 1 turns it on", (value) => {
    expect(qaBuildOn({ NEXT_PUBLIC_SNB_QA: value })).toBe(false);
  });

  it("is on for exactly 1", () => {
    expect(qaBuildOn({ NEXT_PUBLIC_SNB_QA: "1" })).toBe(true);
  });

  it("reads the process environment when given none", () => {
    vi.stubEnv("NEXT_PUBLIC_SNB_QA", "1");
    expect(qaBuildOn()).toBe(true);
    vi.stubEnv("NEXT_PUBLIC_SNB_QA", "");
    expect(qaBuildOn()).toBe(false);
    vi.unstubAllEnvs();
  });
});

describe("qaBuildLabel", () => {
  it("shortens a build id to seven characters", () => {
    expect(qaBuildLabel("723b0af0e62e")).toBe("723b0af");
  });

  it.each([undefined, "", "  ", "unversioned"])("says unversioned for %j", (id) => {
    expect(qaBuildLabel(id)).toBe("unversioned");
  });

  it("keeps the QA name distinct from the real one", () => {
    expect(QA_APP_NAME).not.toBe("Sticks N Boulders");
    expect(QA_APP_NAME).toContain("QA");
  });
});
