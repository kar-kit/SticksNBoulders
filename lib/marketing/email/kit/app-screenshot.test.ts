import { describe, expect, it } from "vitest";
import { APP_IMAGE_CAPTION, appScreenshot } from "./index";
import { renderEmail } from "./layout";
import { TEST_CTX, urlsIn, visibleText } from "./testing";
import { DARK, LIGHT } from "./theme";

const env = (p = LIGHT, ctx = TEST_CTX) => ({ p, ctx });

describe("appScreenshot", () => {
  it("draws the picture from the asset directory, with the manifest's alt text, size, 2x and no token", () => {
    const html = appScreenshot({ name: "app-today" }).html(env());
    expect(html).toContain('src="https://www.sticksnboulders.co.uk/email/app/app-today.png"');
    expect(html).toContain('srcset="https://www.sticksnboulders.co.uk/email/app/app-today.png 1x, https://www.sticksnboulders.co.uk/email/app/app-today@2x.png 2x"');
    expect(html).toContain('alt="The Today screen in Sticks N Boulders: today&#39;s lifts, a note from the coach and a Start today&#39;s session button."');
    expect(html).toContain('width="300" height="585"');
    expect(html).toContain("width:100%;max-width:300px");
    for (const u of urlsIn(html)) expect(u).not.toMatch(/[?#]/);
  });

  it("puts the example caption under a picture that shows figures, and not under the drawn poster", () => {
    expect(visibleText(appScreenshot({ name: "app-week-card" }).html(env()))).toBe(APP_IMAGE_CAPTION);
    expect(visibleText(appScreenshot({ name: "app-clip-poster" }).html(env()))).toBe("");
  });

  it("is an animation with one file and no srcset", () => {
    const html = appScreenshot({ name: "app-clips-ready" }).html(env());
    expect(html).toContain("/email/app/app-clips-ready.gif");
    expect(html).not.toContain("srcset");
    expect(html).toContain('width="600" height="410"');
  });

  it("can link the picture to one of the template's own addresses, and refuses a bad one", () => {
    const html = appScreenshot({ name: "app-today", href: "https://www.sticksnboulders.co.uk/today" }).html(env());
    expect(html).toContain('<a href="https://www.sticksnboulders.co.uk/today"');
    expect(() => appScreenshot({ name: "app-today", href: "javascript:alert(1)" })).toThrow();
    expect(() => appScreenshot({ name: "app-today", href: 'https://x.test/"onmouseover="x' })).toThrow();
  });

  it("throws for a name the manifest does not list", () => {
    expect(() => appScreenshot({ name: "app-nope" })).toThrow(/not in public\/email\/app\/manifest.json/);
    expect(() => appScreenshot({ name: "../secret" })).toThrow();
  });

  it("is an optional slot: nothing at all with ctx.appImages off, and never any plain text", () => {
    const block = appScreenshot({ name: "app-today" });
    expect(block.html(env(LIGHT, { ...TEST_CTX, appImages: false }))).toBe("");
    expect(block.text).toBe("");
  });

  it("sets the picture off with the palette's border slot, which the dark stylesheet re-colours", () => {
    const light = appScreenshot({ name: "app-today" }).html(env(LIGHT));
    const dark = appScreenshot({ name: "app-today" }).html(env(DARK));
    expect(light).toContain(`class="k-border"`);
    expect(light).toContain(`border:1px solid ${LIGHT.border}`);
    expect(dark).toContain(`border:1px solid ${DARK.border}`);
    // Dark-only templates have the dark colour inline; the caption uses the muted slot.
    expect(dark).toContain(`color:${DARK.muted}`);
    expect(dark).toContain('class="k-muted"');
  });

  it("sits in the layout without touching the plain-text part", () => {
    const withPic = renderEmail({ subject: "S", preheader: "P", scheme: "adaptive", ctx: TEST_CTX, blocks: [appScreenshot({ name: "app-today" })] });
    const without = renderEmail({ subject: "S", preheader: "P", scheme: "adaptive", ctx: { ...TEST_CTX, appImages: false }, blocks: [appScreenshot({ name: "app-today" })] });
    expect(withPic.text).toBe(without.text);
    expect(withPic.html).toContain("/email/app/app-today.png");
    expect(without.html).not.toContain("/email/app/");
  });
});
