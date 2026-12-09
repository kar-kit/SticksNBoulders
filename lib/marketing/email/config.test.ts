import { emailConfigFromEnv, isSafeFrom, normaliseAssetBase } from "./config";

const GOOD = {
  RESEND_API_KEY: "re_test_key",
  EARLY_ACCESS_FROM: "Sticks N Boulders <hello@mail.example.co.uk>",
  EARLY_ACCESS_NOTIFY_TO: "Joey@Example.com",
};

describe("emailConfigFromEnv", () => {
  it("builds a config from the three required variables, with documented defaults", () => {
    const result = emailConfigFromEnv(GOOD);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config).toMatchObject({
      from: "Sticks N Boulders <hello@mail.example.co.uk>",
      notifyTo: "joey@example.com",
      assetBase: "https://www.sticksnboulders.co.uk",
    });
    // Replies default to the public contact address already printed in the site footer.
    expect(result.config.replyTo).toMatch(/@/);
  });

  it("names each missing or malformed variable and never repeats a value", () => {
    const result = emailConfigFromEnv({ RESEND_API_KEY: "has space", EARLY_ACCESS_FROM: "nope", EARLY_ACCESS_NOTIFY_TO: "" });
    expect(result).toEqual({ ok: false, missing: ["RESEND_API_KEY", "EARLY_ACCESS_FROM", "EARLY_ACCESS_NOTIFY_TO"] });
    expect(JSON.stringify(result)).not.toContain("has space");
  });

  it("reports nothing configured when the environment is empty", () => {
    const result = emailConfigFromEnv({});
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.missing).toEqual(["RESEND_API_KEY", "EARLY_ACCESS_FROM", "EARLY_ACCESS_NOTIFY_TO"]);
  });

  it("refuses a reply address or asset base that is not safe", () => {
    const bad = emailConfigFromEnv({ ...GOOD, EARLY_ACCESS_REPLY_TO: "a@b.co\r\nBcc: x@y.co", EARLY_ACCESS_ASSET_BASE: "http://example.com" });
    expect(bad).toEqual({ ok: false, missing: ["EARLY_ACCESS_REPLY_TO", "EARLY_ACCESS_ASSET_BASE"] });
  });

  it("takes an override for the reply address and the asset base", () => {
    const result = emailConfigFromEnv({ ...GOOD, EARLY_ACCESS_REPLY_TO: "hello@example.com", EARLY_ACCESS_ASSET_BASE: "https://cdn.example.com/x/" });
    expect(result.ok && result.config).toMatchObject({ replyTo: "hello@example.com", assetBase: "https://cdn.example.com/x" });
  });
});

describe("isSafeFrom", () => {
  it("accepts a bare address and a display name with an address", () => {
    expect(isSafeFrom("hello@example.com")).toBe(true);
    expect(isSafeFrom("Sticks N Boulders <hello@example.com>")).toBe(true);
  });

  it("refuses a line break, a second address, a quote or an unclosed bracket", () => {
    for (const bad of [
      "Name <a@b.co>\r\nBcc: x@y.co",
      "Name <a@b.co>, <c@d.co>",
      'Na"me <a@b.co>',
      "Name <a@b.co",
      "<>",
      "",
    ]) {
      expect(isSafeFrom(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("normaliseAssetBase", () => {
  it("accepts an https origin or path and trims the trailing slash", () => {
    expect(normaliseAssetBase("https://www.sticksnboulders.co.uk/")).toBe("https://www.sticksnboulders.co.uk");
    expect(normaliseAssetBase("https://a.example/b/c//")).toBe("https://a.example/b/c");
  });

  it("refuses http, credentials, a query, a fragment and anything that could leave an attribute", () => {
    for (const bad of ["http://a.example", "https://u:p@a.example", "https://a.example/?x=1", "https://a.example/#x", 'https://a.example/"x', "nonsense"]) {
      expect(normaliseAssetBase(bad), bad).toBeNull();
    }
  });
});
