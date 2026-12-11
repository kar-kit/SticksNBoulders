import { describe, expect, it } from "vitest";
import {
  button,
  clip,
  clipCard,
  commentBubble,
  divider,
  headline,
  image,
  linkParagraph,
  paragraph,
  prBadges,
  resolveImage,
  signoff,
  spacer,
  statTiles,
  steps,
  strongParagraph,
  summaryCard,
  weekChart,
} from "./blocks";
import { firstName, safeAssetPath, safeUrl, subjectLine, ukDate, ukTime } from "./format";
import { MANAGE_NOTIFICATIONS_LIVE, MANAGE_PATH, controllerLine, renderEmail } from "./layout";
import { ACCENT_FILL, CLASS, DARK, LIGHT, ON_ACCENT } from "./theme";
import { HOSTILE, MANAGE_CLAIM, TEST_CTX, urlsIn, visibleText, withoutLogo } from "./testing";
import { defineBlockEmail } from "./define";
import { defineEmail, type Block, type Palette } from "./types";
import { LEGAL } from "../../config";
import { kitGalleryTemplate } from "../templates/kit-gallery";

const ENV = { p: LIGHT, ctx: TEST_CTX };
const tags = (html: string, name: string) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "g"))].map((m) => m[0]);

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const ratio = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("palettes", () => {
  for (const [name, p] of [["light", LIGHT], ["dark", DARK]] as const) {
    it(`${name}: text, muted, accent text and success clear 4.5:1 on the card and on a tile`, () => {
      for (const on of [p.bg, p.surface]) {
        expect(ratio(p.text, on), `text on ${on}`).toBeGreaterThan(7);
        expect(ratio(p.muted, on), `muted on ${on}`).toBeGreaterThan(4.5);
        expect(ratio(p.accentText, on), `accent on ${on}`).toBeGreaterThan(4.5);
        expect(ratio(p.success, on), `success on ${on}`).toBeGreaterThan(4.5);
      }
    });
  }

  it("the button and badge fill is readable in both schemes", () => {
    expect(ratio(ON_ACCENT, ACCENT_FILL)).toBeGreaterThan(4.5);
    expect(ratio(ACCENT_FILL, DARK.bg)).toBeGreaterThan(3);
  });

  it("every colour is a six-digit hex", () => {
    for (const p of [LIGHT, DARK]) for (const v of Object.values(p)) expect(v).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("format helpers", () => {
  it("firstName takes the first word, one line, bounded, with a fallback", () => {
    expect(firstName("Sam Example", "there")).toBe("Sam");
    expect(firstName("  Sam\r\nBcc: x@y.z ", "there")).toBe("Sam");
    expect(firstName("", "A new athlete")).toBe("A new athlete");
    expect(firstName(null, "there")).toBe("there");
    expect(firstName("<>", "there")).toBe("there");
    expect([...firstName("x".repeat(200), "there")]).toHaveLength(40);
  });

  it("subjectLine is one line, without angle brackets or control characters, at most 100 characters", () => {
    expect(subjectLine("Hello\r\nBcc: a@b.c")).toBe("Hello Bcc: a@b.c");
    expect(subjectLine("<b>Hi</b>\u0000")).toBe("bHi/b");
    expect([...subjectLine("w".repeat(300))].length).toBeLessThanOrEqual(100);
    expect(subjectLine("w".repeat(300)).endsWith("...")).toBe(true);
  });

  it("safeUrl allows https and mailto only, and nothing that could leave an attribute", () => {
    expect(safeUrl("https://www.sticksnboulders.co.uk/coach/roster")).toContain("/coach/roster");
    expect(safeUrl("mailto:hello@example.com?subject=Hi%20there")).toContain("mailto:");
    for (const bad of ["javascript:alert(1)", "http://www.sticksnboulders.co.uk", "data:text/html,x", "https://u:p@example.com/", "https://example.com/a b", 'https://example.com/"x', "/relative", "//example.com/x", "https://example.com/<x>"]) {
      expect(() => safeUrl(bad), bad).toThrow();
    }
  });

  it("safeAssetPath refuses traversal and odd characters", () => {
    expect(safeAssetPath("fixtures/poster.jpg")).toBe("fixtures/poster.jpg");
    for (const bad of ["../x", "a/../b", "/abs", "a//b", "a b", 'a"b', ""]) expect(() => safeAssetPath(bad), bad).toThrow();
  });

  it("ukTime and ukDate read ISO instants in UK time and cope with garbage", () => {
    expect(ukTime("2026-12-09T18:42:00.000Z")).toBe("9 Dec 2026, 18:42 UK time");
    expect(ukTime("2026-07-01T12:00:00Z")).toBe("1 Jul 2026, 13:00 UK time");
    expect(ukDate("2026-07-01T23:30:00Z")).toBe("2 Jul 2026");
    expect(ukTime("nope")).toBe("Unknown time");
    expect(ukDate("nope")).toBe("Unknown date");
  });

  it("clip cuts at a word and adds three full stops, and leaves short text alone", () => {
    expect(clip("short", 10)).toBe("short");
    const cut = clip("one two three four five six seven", 18);
    expect(cut.endsWith("...")).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(21);
    expect(cut).not.toMatch(/\s\.\.\.$/);
  });

  it("resolveImage joins an asset to the asset directory and validates an address", () => {
    expect(resolveImage({ asset: "fixtures/poster.jpg" }, TEST_CTX)).toBe(`${TEST_CTX.assetDir}/fixtures/poster.jpg`);
    expect(resolveImage({ url: "https://www.sticksnboulders.co.uk/p.jpg" }, TEST_CTX)).toBe("https://www.sticksnboulders.co.uk/p.jpg");
    expect(() => resolveImage({ asset: "../secret" }, TEST_CTX)).toThrow();
    expect(() => resolveImage({ url: "javascript:alert(1)" }, TEST_CTX)).toThrow();
  });
});

describe("blocks", () => {
  const rows = (b: Block) => b.html(ENV);

  it("each block is one table row and has a plain-text twin", () => {
    const all: Block[] = [
      headline("Hello"),
      paragraph("Body"),
      signoff("Joey", "Role"),
      divider(),
      spacer(12),
      button({ label: "Go", href: "https://www.sticksnboulders.co.uk/today" }),
      statTiles([{ label: "A", value: "1" }, { label: "B", value: "2" }]),
      prBadges([{ lift: "Squat", result: "180 kg" }]),
      summaryCard([{ label: "L", value: "V" }]),
      steps([{ title: "One", body: "Do it" }]),
      clipCard({ title: "T", href: "https://www.sticksnboulders.co.uk/coach/review" }),
      commentBubble({ author: "A", text: "hi" }),
      weekChart({ days: [{ label: "Mon", value: 1 }, { label: "Tue", value: 2 }] }),
      image({ src: { asset: "hero.gif" }, alt: "A hero", width: 600, height: 260 }),
    ];
    for (const b of all) {
      const html = rows(b);
      expect(html).toMatch(/^<tr>/);
      expect(html).toMatch(/<\/tr>$/);
      expect(b.text).not.toMatch(/<[a-z/][^>]*>/i);
    }
    expect(all.filter((b) => b.text === "").map((b) => b.text)).toHaveLength(2); // divider, spacer
  });

  it("escapes what a person typed in every block that takes text: the markup is the same as for a harmless value", () => {
    const make = (v: string): Block[] => [
      headline(v),
      paragraph(v),
      paragraph(v, "muted"),
      signoff(v, v),
      statTiles([{ label: v, value: v, note: v }]),
      prBadges([{ lift: v, result: v, note: v }]),
      summaryCard([{ label: v, value: v }]),
      steps([{ title: v, body: v }]),
      clipCard({ title: v, meta: v, href: "https://www.sticksnboulders.co.uk/coach/review" }),
      commentBubble({ author: v, when: v, text: v }),
      weekChart({ title: v, days: [{ label: v, value: 1, display: v }, { label: "Tue", value: 2 }] }),
      image({ src: { asset: "hero.gif" }, alt: v, width: 600, height: 260 }),
      button({ label: v, href: "https://www.sticksnboulders.co.uk/today" }),
    ];
    // A line break in a value becomes a <br>, which is the point of escapeLines; any other new tag would be an injection.
    const tagsOf = (html: string) => [...html.matchAll(/<(?!br>)[a-z!/][^>]*>/gi)].map((m) => m[0].replace(/(aria-label|alt)="[^"]*"/g, "$1=\"\"").replace(/Play clip: [^"]*/, "Play clip"));
    const hostile = make(HOSTILE);
    const benign = make("Sam");
    hostile.forEach((b, i) => {
      const html = b.html(ENV);
      // Same tags, same attributes: nothing the person typed became markup or ended an attribute.
      expect(tagsOf(html), `block ${i}`).toEqual(tagsOf(benign[i].html(ENV)));
      expect(html).not.toContain("<script");
      expect(html).toContain("&lt;script&gt;");
    });
  });

  it("button needs a safe address, and its text twin shows the address", () => {
    expect(() => button({ label: "x", href: "javascript:alert(1)" })).toThrow();
    const b = button({ label: "Open the roster", href: "https://www.sticksnboulders.co.uk/coach/roster" });
    expect(b.text).toBe("Open the roster: https://www.sticksnboulders.co.uk/coach/roster");
    expect(rows(b)).toMatch(/<td bgcolor="#bc8c5e"[^>]*>\s*<a href="https:\/\/www\.sticksnboulders\.co\.uk\/coach\/roster"/);
    const long = button({ label: "Open it", href: `https://www.sticksnboulders.co.uk/${"a".repeat(80)}` });
    expect(long.text.split("\n")).toHaveLength(2);
  });

  it("statTiles takes one to four tiles, stacks four on a phone and keeps three side by side", () => {
    expect(() => statTiles([])).toThrow();
    expect(() => statTiles(Array.from({ length: 5 }, () => ({ label: "a", value: "b" })))).toThrow();
    const four = rows(statTiles(Array.from({ length: 4 }, (_, i) => ({ label: `L${i}`, value: "1" }))));
    expect(four.match(/class="k-stack"/g)).toHaveLength(4);
    const three = rows(statTiles(Array.from({ length: 3 }, (_, i) => ({ label: `L${i}`, value: "1" }))));
    expect(three).not.toContain("k-stack");
    expect(statTiles([{ label: "Sessions", value: "4", note: "of 4" }]).text).toBe("Sessions: 4 (of 4)");
  });

  it("prBadges, summaryCard and steps refuse an empty list, and write one text line per item", () => {
    expect(() => prBadges([])).toThrow();
    expect(() => summaryCard([])).toThrow();
    expect(() => steps([])).toThrow();
    expect(prBadges([{ lift: "Squat", result: "180 kg", note: "e1RM 195 kg" }]).text).toBe("PR: Squat, 180 kg (e1RM 195 kg)");
    expect(summaryCard([{ label: "Code", value: "Gym" }]).text).toBe("Code: Gym");
    expect(steps([{ title: "A", body: "b" }, { title: "C" }]).text).toBe("1. A\n   b\n2. C");
  });

  it("clipCard puts the poster behind a play badge, and still has a badge and a title without one", () => {
    const withPoster = rows(clipCard({ title: "Squat", href: "https://www.sticksnboulders.co.uk/coach/review", poster: { asset: "fixtures/poster.jpg" } }));
    expect(withPoster).toContain(`background="${TEST_CTX.assetDir}/fixtures/poster.jpg"`);
    expect(withPoster).toContain(`background-image:url(${TEST_CTX.assetDir}/fixtures/poster.jpg)`);
    expect(withPoster).toContain("&#9658;");
    expect(withPoster).toContain('aria-label="Play clip: Squat"');
    expect(withPoster).not.toContain("<img");
    const bare = rows(clipCard({ title: "Squat", href: "https://www.sticksnboulders.co.uk/coach/review" }));
    expect(bare).not.toContain("background-image");
    expect(bare).toContain("&#9658;");
    expect(bare).toContain("Squat");
  });

  it("commentBubble clips a long comment, keeps line breaks and quotes the text part", () => {
    const long = commentBubble({ author: "Rae", text: "word ".repeat(300), maxLength: 100 });
    expect(long.text.length).toBeLessThan(200);
    expect(long.text).toMatch(/\.\.\.$/);
    const two = commentBubble({ author: "Rae", when: "9 Dec", text: "line one\r\nline two" });
    expect(two.text).toBe("Rae, 9 Dec:\n> line one\n> line two");
    expect(rows(two)).toContain("line one<br>line two");
  });

  it("weekChart draws bars in proportion with a floor for a small value and a stub for zero, or uses a picture", () => {
    const chart = rows(weekChart({ days: [{ label: "Mon", value: 100 }, { label: "Tue", value: 50 }, { label: "Wed", value: 0 }, { label: "Thu", value: 1 }] }));
    const heights = [...chart.matchAll(/<td height="(\d+)"/g)].map((m) => Number(m[1]));
    expect(heights).toEqual([80, 40, 3, 4]);
    expect(chart).toContain('role="img"');
    expect(chart).toContain('aria-label="Mon 100, Tue 50, Wed 0, Thu 1"');
    const allZero = rows(weekChart({ days: [{ label: "A", value: 0 }, { label: "B", value: 0 }] }));
    expect([...allZero.matchAll(/<td height="(\d+)"/g)].map((m) => m[1])).toEqual(["3", "3"]);
    const picture = rows(weekChart({ days: [{ label: "A", value: 1 }, { label: "B", value: 2 }], image: { src: { asset: "chart.png" }, width: 528, height: 160 } }));
    expect(picture).toContain(`src="${TEST_CTX.assetDir}/chart.png"`);
    expect(picture).toContain('alt="A 1, B 2"');
    expect(picture).not.toContain("<td height=");
    expect(weekChart({ title: "Volume", days: [{ label: "A", value: 1 }, { label: "B", value: 2 }] }).text).toBe("Volume\nA 1, B 2");
    expect(() => weekChart({ days: [{ label: "A", value: 1 }] })).toThrow();
    expect(() => weekChart({ days: Array.from({ length: 8 }, () => ({ label: "x", value: 1 })) })).toThrow();
  });

  it("linkParagraph puts one escaped link in a sentence and spells a mailto out in the text part", () => {
    const mail = linkParagraph({ before: "Write to ", label: "hello@example.com", href: "mailto:hello@example.com?subject=Hi", after: " any time." });
    expect(mail.text).toBe("Write to hello@example.com any time.");
    expect(rows(mail)).toContain('<a href="mailto:hello@example.com?subject=Hi" class="k-accent"');
    expect(linkParagraph({ before: "See ", label: "the roster", href: "https://www.sticksnboulders.co.uk/coach/roster" }).text).toBe("See the roster (https://www.sticksnboulders.co.uk/coach/roster)");
    expect(() => linkParagraph({ before: "", label: "x", href: "javascript:alert(1)" })).toThrow();
    const hostile = linkParagraph({ before: HOSTILE, label: HOSTILE, href: "https://www.sticksnboulders.co.uk/", after: HOSTILE });
    expect(rows(hostile)).not.toContain("<script");
  });

  it("strongParagraph bolds one run, escapes all three parts, and leaves the text part as plain words", () => {
    const mail = strongParagraph({ before: "You are linked to ", strong: "<b>x</b>&\"", after: ", so they can see." });
    expect(mail.text).toBe('You are linked to <b>x</b>&", so they can see.');
    const html = rows(mail);
    expect(html).toContain('You are linked to <strong style="font-weight:700;">&lt;b&gt;x&lt;/b&gt;&amp;&quot;</strong>, so they can see.');
    expect(html).not.toContain("<b>x</b>");
    expect(html.match(/<strong\b/g)).toHaveLength(1);
    const hostile = strongParagraph({ before: HOSTILE, strong: HOSTILE, after: HOSTILE });
    expect(rows(hostile)).not.toContain("<script");
    expect(rows(hostile)).not.toContain("<img");
  });

  it("image requires alt text in the markup and refuses an unsafe source", () => {
    expect(rows(image({ src: { asset: "hero.gif" }, alt: "", width: 600, height: 260 }))).toContain('alt=""');
    expect(() => image({ src: { url: "http://example.com/a.png" }, alt: "x", width: 1, height: 1 }).html(ENV)).toThrow();
  });
});

describe("every block colours itself through a palette class", () => {
  // The inline light colour must sit on an element that carries the class the dark stylesheet re-colours.
  const byColour: Array<[string, RegExp, string[]]> = [
    ["text", new RegExp(`(?<![-\\w])color:${LIGHT.text}`), [CLASS.text]],
    ["muted", new RegExp(`(?<![-\\w])color:${LIGHT.muted}`), [CLASS.muted]],
    ["accent text", new RegExp(`(?<![-\\w])color:${LIGHT.accentText}`), [CLASS.accentText]],
    ["success", new RegExp(`(?<![-\\w])color:${LIGHT.success}`), [CLASS.success]],
    ["card background", new RegExp(`background-color:${LIGHT.bg}`), [CLASS.bg]],
    ["tile background", new RegExp(`background-color:${LIGHT.surface}`), [CLASS.surface, CLASS.page]],
    ["bar", new RegExp(`background-color:${LIGHT.bar}`), [CLASS.bar]],
    ["border", new RegExp(`border(?:-top|-bottom)?:1px solid ${LIGHT.border}`), [CLASS.border]],
  ];

  it("in the gallery, which uses every block", () => {
    const mail = kitGalleryTemplate.render(kitGalleryTemplate.samples[0].data, TEST_CTX);
    const body = mail.html.slice(mail.html.indexOf("<body"));
    const offenders: string[] = [];
    for (const tag of body.matchAll(/<(?:table|td|th|div|p|h1|a|span)\b[^>]*style="[^"]*"[^>]*>/g)) {
      // The brand-fill pieces (button, badge, step number) are the same in both schemes and carry no class by design.
      if (tag[0].includes(ACCENT_FILL)) continue;
      // An anchor with no class inside a brand-fill cell (the button, the play badge) is dark on the accent in both schemes.
      if (tag[0].startsWith("<a ") && !tag[0].includes("class=") && tag[0].includes(`color:${ON_ACCENT}`)) continue;
      for (const [what, pattern, classes] of byColour) {
        if (!pattern.test(tag[0])) continue;
        const cls = /class="([^"]*)"/.exec(tag[0])?.[1].split(" ") ?? [];
        if (!classes.some((c) => cls.includes(c))) offenders.push(`${what}: ${tag[0].slice(0, 120)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("layout", () => {
  const body: Block[] = [headline("Hello"), paragraph("Body text"), button({ label: "Open", href: `${TEST_CTX.appUrl}/today` })];
  const base = { subject: "A subject", preheader: "The inbox line", ctx: TEST_CTX, blocks: body } as const;
  const adaptive = renderEmail({ ...base, scheme: "adaptive", reason: "You joined." });
  const dark = renderEmail({ ...base, scheme: "dark" });

  it("sets the subject, title, language, role and a hidden preheader", () => {
    expect(adaptive.subject).toBe("A subject");
    expect(adaptive.html).toContain("<title>A subject</title>");
    expect(adaptive.html).toContain('<html lang="en-GB"');
    expect(adaptive.html).toContain('role="article"');
    expect(adaptive.html).toMatch(/display:none[^>]*>The inbox line(&zwnj;&nbsp;)+<\/div>/);
  });

  it("is table layout with a ghost table for Outlook and a fluid 600px column", () => {
    expect(adaptive.html).toMatch(/<!--\[if mso\]><table role="presentation" width="600"/);
    expect(adaptive.html).toMatch(/max-width:600px/);
    expect(adaptive.html).not.toMatch(/display:\s*(flex|grid)|position:\s*(absolute|fixed)|float:/i);
    expect(adaptive.html).toMatch(/<!--\[if mso\]>[^]*font-family: Arial/);
  });

  it("adaptive: light inline, told it supports both, with dark overrides by class and for Outlook.com", () => {
    expect(adaptive.html).toContain('<meta name="color-scheme" content="light dark">');
    expect(adaptive.html).toContain("@media (prefers-color-scheme: dark) {");
    expect(adaptive.html).toContain(`.${CLASS.bg} { background-color: ${DARK.bg} !important; }`);
    expect(adaptive.html).toContain(`.${CLASS.text} { color: ${DARK.text} !important; }`);
    expect(adaptive.html).toContain(`[data-ogsc] .${CLASS.text} { color: ${DARK.text} !important; }`);
    expect(adaptive.html).toContain(`[data-ogsb] .${CLASS.bg} { background-color: ${DARK.bg} !important; }`);
    expect(adaptive.html).toContain(`bgcolor="${LIGHT.bg}"`);
    expect(adaptive.html).toContain(`background-color:${LIGHT.page}`);
  });

  it("dark: dark inline, told not to be re-coloured, and no scheme switching at all", () => {
    expect(dark.html).toContain('<meta name="color-scheme" content="dark only">');
    expect(dark.html).toContain(`bgcolor="${DARK.bg}"`);
    expect(dark.html).not.toContain("prefers-color-scheme");
    expect(dark.html).not.toContain("data-ogsc");
  });

  it("keeps web fonts and nothing animated in a block Outlook never reads, and can leave them out", () => {
    const enhancement = adaptive.html.slice(adaptive.html.indexOf("<!--[if !mso]><!-->"), adaptive.html.indexOf("<!--<![endif]-->"));
    expect(enhancement).toContain(`url(${TEST_CTX.assetDir}/fonts/archivo-var.woff2)`);
    expect(adaptive.html.replace(enhancement, "")).not.toMatch(/@font-face|@keyframes|animation:/);
    expect(renderEmail({ ...base, scheme: "adaptive", webFonts: false }).html).not.toContain("@font-face");
  });

  it("footer: the reason and the controller details from the legal constant", () => {
    expect(adaptive.html).toContain("You joined.");
    expect(controllerLine()).toContain(LEGAL.entityName as string);
    expect(controllerLine()).toContain(LEGAL.address as string);
    expect(adaptive.html).toContain("Joey Pang, a sole trader trading as Sticks N Boulders");
    expect(adaptive.text.replace(/\s+/g, " ")).toContain("71-75 Shelton Street");
  });

  // The manage line promises a control (design E1 to E3) that is not built. These two tests are the
  // gate: the first fails if the claim renders while the kit switch is off, the second documents what
  // turning the switch on does, so whoever flips it sees the exact change and inverts the first test.
  it("manage line GUARD: the kit switch is off, so no manage claim renders in the html, the text or the reason", () => {
    expect(MANAGE_NOTIFICATIONS_LIVE).toBe(false);
    for (const scheme of ["adaptive", "dark"] as const) {
      for (const manage of [undefined, true, false]) {
        const mail = renderEmail({ ...base, scheme, reason: "You joined.", manage });
        for (const where of [visibleText(mail.html), mail.text.replace(/\s+/g, " ")]) {
          expect(where).not.toMatch(MANAGE_CLAIM);
        }
        expect(mail.html).not.toContain(`${TEST_CTX.appUrl}${MANAGE_PATH}`);
        expect(mail.text).not.toContain(`${TEST_CTX.appUrl}${MANAGE_PATH}`);
      }
    }
    expect(adaptive.text).toContain("\n--\nYou joined.\nJoey Pang");
  });

  it("manage line WIRING GATE: turning the switch on (needs the preferences page first) renders the link, and a template can still opt out", () => {
    const on = renderEmail({ ...base, scheme: "adaptive", reason: "You joined.", manageLive: true });
    expect(on.html).toContain("You can change which notifications you get in the app.");
    expect(on.html).toContain(`href="${TEST_CTX.appUrl}${MANAGE_PATH}"`);
    expect(on.html).toContain("Manage notifications");
    expect(on.text).toContain(`Manage notifications: ${TEST_CTX.appUrl}${MANAGE_PATH}`);
    expect(on.text).toContain("\n--\nYou joined.\nManage notifications:");
    const optedOut = renderEmail({ ...base, scheme: "adaptive", manage: false, manageLive: true });
    expect(optedOut.html).not.toContain("Manage notifications");
    expect(optedOut.text).not.toContain("Manage notifications");
  });

  it("plain text: blocks first, then a rule and the footer; no markup; wrapped for a terminal", () => {
    expect(adaptive.text.startsWith("Sticks N Boulders\n\nHello\n\nBody text\n\nOpen: ")).toBe(true);
    expect(adaptive.text).toContain("\n--\nYou joined.\n");
    expect(adaptive.text).not.toMatch(/<[a-z/][^>]*>/i);
    for (const line of adaptive.text.split("\n")) expect(line.length).toBeLessThanOrEqual(72);
  });

  it("makes a hostile subject one safe line, and escapes the subject and preheader in the page", () => {
    const hostile = renderEmail({ ...base, subject: HOSTILE, preheader: HOSTILE, scheme: "adaptive" });
    expect(hostile.subject).not.toMatch(/[\r\n<>]/);
    expect(hostile.html).not.toContain("<script");
    expect(hostile.html).not.toMatch(/<img src=x/);
    expect(hostile.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    // The same tags as a harmless subject and preheader: nothing became markup.
    const plainTags = (html: string) => [...html.matchAll(/<[a-z!/][^>]*>/gi)].map((m) => m[0].replace(/aria-label="[^"]*"/, "aria-label=\"\""));
    const harmless = renderEmail({ ...base, subject: "Sam", preheader: "Sam", scheme: "adaptive" });
    expect(plainTags(hostile.html)).toEqual(plainTags(harmless.html));
  });

  it("carries no script, form, remote stylesheet, tracking pixel or off-site address", () => {
    for (const mail of [adaptive, dark]) {
      expect(mail.html).not.toMatch(/<script|<iframe|<form|<link\b|@import|<video|<object|<embed/i);
      expect(mail.html).not.toMatch(/width="1"|height="1"|1x1|\btrack/i);
      const external = urlsIn(mail.html).filter((u) => /^(https?:)?\/\//.test(u) && !u.startsWith(TEST_CTX.assetDir) && !u.startsWith(TEST_CTX.appUrl));
      expect(external).toEqual([]);
      expect(withoutLogo(mail.html)).not.toMatch(/<img\b/); // the header logo is the one picture the layout adds itself
    }
  });

  it("every paragraph and heading carries its own font, so a client that drops <style> keeps the design", () => {
    for (const mail of [adaptive, dark]) {
      const part = mail.html.slice(mail.html.indexOf("<body"));
      for (const tag of [...tags(part, "p"), ...tags(part, "h1")]) expect(tag).toMatch(/font-family:/);
    }
  });

  it("visible text has the words of the blocks and nothing else surprising", () => {
    expect(visibleText(adaptive.html)).toContain("Hello Body text Open");
  });
});

describe("definitions", () => {
  const sample = [{ id: "default", label: "Default", data: {} }] as const;
  const spec = { title: "T", audience: "athlete", sentTo: "x", note: "n", samples: sample, subject: () => "S", preheader: () => "P", blocks: () => [headline("H")] } as const;

  it("refuses an id or sample id that would not be a safe URL segment, or a repeat", () => {
    expect(() => defineBlockEmail({ ...spec, id: "Bad_Id" })).toThrow();
    expect(() => defineBlockEmail({ ...spec, id: "../x" })).toThrow();
    expect(() => defineBlockEmail({ ...spec, id: "ok", samples: [{ id: "A", label: "x", data: {} }] })).toThrow();
    expect(() => defineBlockEmail({ ...spec, id: "ok", samples: [{ id: "a", label: "x", data: {} }, { id: "a", label: "y", data: {} }] })).toThrow();
    expect(() => defineEmail({ id: "ok", title: "T", audience: "athlete", sentTo: "x", note: "n", schemes: [], preheader: () => "", samples: sample, render: () => ({ subject: "", html: "", text: "" }) })).toThrow();
  });

  it("defineBlockEmail picks the scheme from the schemes it declares and renders blocks through the layout", () => {
    const both = defineBlockEmail({ ...spec, id: "both" });
    const darkOnly = defineBlockEmail({ ...spec, id: "dark-only", schemes: ["dark"] });
    expect(both.schemes).toEqual(["light", "dark"]);
    expect(both.render({}, TEST_CTX).html).toContain("prefers-color-scheme");
    expect(darkOnly.render({}, TEST_CTX).html).not.toContain("prefers-color-scheme");
    expect(both.render({}, TEST_CTX).subject).toBe("S");
  });
});

describe("palette type", () => {
  it("light and dark fill every slot", () => {
    const keys = Object.keys(LIGHT).sort();
    expect(Object.keys(DARK).sort()).toEqual(keys);
    const p: Palette = LIGHT;
    expect(p.bg).toBe("#ffffff");
  });
});
