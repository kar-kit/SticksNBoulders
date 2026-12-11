import { describe, expect, it } from "vitest";
import { HEALTH_CONSENT_VERSION, PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal/versions";
import { LEGAL_UPDATED, LEGAL_UPDATED_ISO, longDate } from "./config";

describe("LEGAL_UPDATED (round-2 finding 6; decoupled from the version strings on 2026-12-11)", () => {
  it("shows the real change date, 11 December 2026, while the version strings are 2026-12-12 (a version is a unique key, not the date the words changed)", () => {
    expect(LEGAL_UPDATED_ISO).toBe("2026-12-11");
    expect(LEGAL_UPDATED).toBe("11 December 2026");
    expect(PRIVACY_VERSION).toBe("2026-12-12");
    expect(HEALTH_CONSENT_VERSION).toBe("2026-12-12");
  });

  it("is never later than the newest wording version, so the page cannot claim a change that no version records", () => {
    const newest = [TERMS_VERSION, PRIVACY_VERSION, HEALTH_CONSENT_VERSION].sort().at(-1) as string;
    expect(LEGAL_UPDATED_ISO <= newest).toBe(true);
    expect(LEGAL_UPDATED).toBe(longDate(LEGAL_UPDATED_ISO));
  });

  it("writes an ISO date the way the pages did, with no leading zero and no em dash", () => {
    expect(longDate("2026-12-08")).toBe("8 December 2026");
    expect(longDate("2027-01-31")).toBe("31 January 2027");
    expect(() => longDate("8 December 2026")).toThrow();
    expect(() => longDate("2026-13-01")).toThrow();
  });
});
