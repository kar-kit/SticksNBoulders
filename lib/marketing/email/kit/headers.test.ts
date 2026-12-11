import { EMAIL_TEMPLATES } from "../registry";
import { PREF_KINDS, isPrefKind, isPrefTarget } from "@/lib/email/prefs";
import { UNSUBSCRIBE_TARGET, carriesUnsubscribe, listUnsubscribeHeaders } from "./headers";

const URL_OK = "https://www.sticksnboulders.co.uk/unsubscribe?t=abc.def";

describe("listUnsubscribeHeaders", () => {
  it("builds the two RFC 8058 headers around one https address", () => {
    expect(listUnsubscribeHeaders(URL_OK)).toEqual({
      "List-Unsubscribe": `<${URL_OK}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });

  it("refuses an address that is not https, or that could break out of the header", () => {
    for (const bad of ["http://www.sticksnboulders.co.uk/unsubscribe?t=a", "mailto:x@example.com", "javascript:alert(1)", "https://a.example/x,https://b.example/y", "https://a.example/<x>", "https://a.example/x>, <https://evil.example/", "", "not a url"]) {
      expect(() => listUnsubscribeHeaders(bad), bad).toThrow();
    }
  });

  it("carries no CR or LF, so a header cannot be split", () => {
    expect(() => listUnsubscribeHeaders("https://a.example/x\r\nBcc: someone@example.com")).toThrow();
    const headers = listUnsubscribeHeaders(URL_OK);
    for (const value of Object.values(headers)) expect(value).not.toMatch(/[\r\n]/);
  });
});

describe("which templates carry the one-click link", () => {
  const ids = EMAIL_TEMPLATES.map((t) => t.id);

  it("names only templates that exist, and only real switches", () => {
    for (const [id, target] of Object.entries(UNSUBSCRIBE_TARGET)) {
      expect(ids, id).toContain(id);
      expect(isPrefTarget(target), `${id} -> ${target}`).toBe(true);
    }
  });

  it("covers every notification template, and every switch has a template", () => {
    // Not notifications: the two early-access emails and the kit gallery. The thank-you is not exempt (below).
    const exempt = new Set(["auto-reply", "notification", "kit-gallery"]);
    for (const id of ids.filter((id) => !exempt.has(id))) expect(carriesUnsubscribe(id), id).toBe(true);
    for (const id of exempt) expect(carriesUnsubscribe(id), id).toBe(false);
    // The thank-you has no switch of its own, so it stops everything ("all"); every other target is a real switch.
    expect(UNSUBSCRIBE_TARGET["athlete-welcome"]).toBe("all");
    const switches = Object.entries(UNSUBSCRIBE_TARGET).filter(([id]) => id !== "athlete-welcome").map(([, target]) => target);
    expect(new Set(switches)).toEqual(new Set(PREF_KINDS));
    expect(switches.every(isPrefKind)).toBe(true);
  });
});
