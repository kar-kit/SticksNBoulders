import { describe, expect, it } from "vitest";
import { HEALTH_CONSENT_VERSION, PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal/versions";
import { LEGAL_UPDATED, longDate } from "./config";

describe("LEGAL_UPDATED (round-2 finding 6)", () => {
  it("is the newest wording version, written out, so the page cannot say an older date than the wording", () => {
    const newest = [TERMS_VERSION, PRIVACY_VERSION, HEALTH_CONSENT_VERSION].sort().at(-1) as string;
    expect(LEGAL_UPDATED).toBe(longDate(newest));
  });

  it("is the newest wording date, 12 December 2026 (the email-notification Privacy Policy), until a version moves", () => {
    expect(LEGAL_UPDATED).toBe("12 December 2026");
  });

  it("writes an ISO date the way the pages did, with no leading zero and no em dash", () => {
    expect(longDate("2026-12-08")).toBe("8 December 2026");
    expect(longDate("2027-01-31")).toBe("31 January 2027");
    expect(() => longDate("8 December 2026")).toThrow();
    expect(() => longDate("2026-13-01")).toThrow();
  });
});
