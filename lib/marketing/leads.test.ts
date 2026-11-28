import { parseLead } from "./leads";

const NOW = new Date("2026-11-27T12:00:00Z");

describe("parseLead", () => {
  it("accepts a normal request and normalises the address", () => {
    expect(parseLead({ email: "  Coach@Example.COM ", athletes: "6-15", source: "hero" }, NOW)).toEqual({
      kind: "lead",
      lead: { email: "coach@example.com", athletes: "6-15", source: "hero", at: NOW.toISOString() },
    });
  });

  it("needs only an email", () => {
    expect(parseLead({ email: "a@b.co" }, NOW)).toMatchObject({
      kind: "lead",
      lead: { athletes: null, source: "site" },
    });
  });

  it("rejects what is not an email, or not an object", () => {
    for (const body of [{ email: "nope" }, { email: "" }, { email: 4 }, {}, null, "a@b.co", ["a@b.co"]]) {
      expect(parseLead(body, NOW).kind).toBe("invalid");
    }
  });

  it("drops an unknown athlete band and a hostile source instead of refusing the sign-up", () => {
    expect(parseLead({ email: "a@b.co", athletes: "lots", source: "<script>" }, NOW)).toMatchObject({
      kind: "lead",
      lead: { athletes: null, source: "site" },
    });
  });

  it("treats a filled honeypot as a bot, even with a valid email", () => {
    expect(parseLead({ email: "a@b.co", website: "https://spam.example" }, NOW)).toEqual({ kind: "bot" });
  });
});
