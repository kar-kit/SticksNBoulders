import { EARLY_ACCESS_CONSENT, isSafeEmail, parseLead } from "./leads";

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

describe("isSafeEmail", () => {
  it("accepts ordinary addresses, plus-tags and long domains", () => {
    for (const ok of ["a@b.co", "first.last+gym@sub.example.co.uk", "o'brien@example.com", "x_y-z@a-b.example.org"]) {
      expect(isSafeEmail(ok), ok).toBe(true);
    }
  });

  it("refuses anything that could end a header value, open a tag or smuggle a second recipient", () => {
    for (const bad of [
      "a@b.co\r\nBcc: x@y.co",
      "a@b.co\nSubject: hi",
      "a@b.co, c@d.co",
      "a@b.co;c@d.co",
      "<a@b.co>",
      "a b@c.co",
      '"a"@b.co',
      "a@b.co>",
      "a@@b.co",
      "a@b..co",
      "a@-b.co",
      "ü@b.co",
      "a@b",
      `${"a".repeat(65)}@b.co`,
      `a@${"b".repeat(250)}.co`,
    ]) {
      expect(isSafeEmail(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("is applied by parseLead, so such an address is a 400 and never stored", () => {
    expect(parseLead({ email: "a@b.co,c@d.co" }, NOW)).toEqual({ kind: "invalid", field: "email" });
    expect(parseLead({ email: "<x>@b.co" }, NOW)).toEqual({ kind: "invalid", field: "email" });
  });
});

describe("EARLY_ACCESS_CONSENT", () => {
  it("fits the column it is stored in, and promises only the emails that are sent", () => {
    expect(EARLY_ACCESS_CONSENT.version.length).toBeLessThanOrEqual(16);
    expect(EARLY_ACCESS_CONSENT.text.length).toBeLessThanOrEqual(300);
    expect(EARLY_ACCESS_CONSENT.text).toMatch(/confirm/);
    expect(EARLY_ACCESS_CONSENT.text).toMatch(/when founding places open/);
    expect(EARLY_ACCESS_CONSENT.text).toMatch(/No newsletter, nothing else/);
    expect(EARLY_ACCESS_CONSENT.text).not.toMatch(/\u2014|\u2013/);
  });
});
