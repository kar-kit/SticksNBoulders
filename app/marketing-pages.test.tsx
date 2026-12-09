// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AboutPage from "./about/page";
import ContactPage from "./contact/page";
import PricingPage from "./pricing/page";
import PrivacyPage, { metadata as privacyMeta } from "./privacy/page";
import TermsPage, { metadata as termsMeta } from "./terms/page";
import robots from "./robots";
import sitemap from "./sitemap";
import { notFound } from "next/navigation";
import SignInPage from "./sign-in/page";
import MePage from "./(athlete)/me/page";
import { LegalLinks } from "@/components/legal/legal-links";
import { MarketingPage } from "@/components/marketing/marketing-page";
import { COACH_SEES, linkConsentSentence } from "@/lib/coach/link";
import { LEGAL_REVIEWED, REVIEWED, REVIEWED_AS_OF, TESTIMONIAL, VAT_NOTE } from "@/lib/marketing/config";
import { FAQS } from "@/lib/marketing/faq";
import { BACKUP_WINDOW_LONG, BACKUP_WINDOW_SHORT } from "@/lib/legal/backup-window";

/**
 * The public pages make promises on the product's behalf, so this test holds the
 * ones the 2026-11-27 data audit said must not be made: a backup, a full
 * export, encryption at rest, instant deletion. If one of these phrases comes
 * back, the product has to have changed first.
 */

vi.stubEnv("NEXT_PUBLIC_PUBLIC_SITE", "on");

// Only notFound is replaced, so a test can see the 404 being asked for.
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({ state: { status: "signed-out" }, recordMode: vi.fn() }),
}));

afterEach(cleanup);

const PAGES = {
  home: () => <MarketingPage />,
  about: () => <AboutPage />,
  pricing: () => <PricingPage />,
  contact: () => <ContactPage />,
  terms: () => <TermsPage />,
  privacy: () => <PrivacyPage />,
} as const;

const NOT_PROMISED = [
  /everything exports to csv/i,
  /your data is backed up/i,
  /\bwe (back up|backup)\b/i,
  /\bdaily backups?\b/i,
  /encrypted at rest/i,
  /delete your account (and|&) (all )?your data/i,
  /\bunder-?18s? (are )?(welcome|supported)\b/i,
  /trusted by|thousands of coaches|\b#1\b/i,
  /locked for life/i, // the Terms say: while the subscription runs without a break
  /founding places are limited/i, // no number of places is decided
  /—/, // house style: no em dashes in page copy
];

describe("every public page", () => {
  for (const [name, page] of Object.entries(PAGES)) {
    it(`${name} has one h1 and keeps to the promises the product can keep`, () => {
      const { container } = render(page());
      expect(container.querySelectorAll("h1")).toHaveLength(1);
      const text = container.textContent ?? "";
      for (const banned of NOT_PROMISED) expect(text, String(banned)).not.toMatch(banned);
    });
  }
});

/** The sentences of a page that talk about backups or snapshots. */
const backupSentences = (text: string): string[] => text.split(/(?<=[.!?])\s+/).filter((x) => /backup|snapshot/i.test(x));

describe("the legal pages", () => {
  it("print their open gaps and the draft notice until a solicitor has reviewed them", () => {
    if (LEGAL_REVIEWED) return;
    for (const page of [PAGES.terms, PAGES.privacy]) {
      const { container, unmount } = render(page());
      expect(container.textContent).toMatch(/Draft\. Not yet reviewed by a solicitor/);
      expect(container.textContent).toMatch(/\[To confirm:/);
      unmount();
    }
    expect(termsMeta.robots).toEqual({ index: false, follow: false });
    expect(privacyMeta.robots).toEqual({ index: false, follow: false });
  });

  it("cannot be marked reviewed while any Gap remains in either page", () => {
    // Flipping LEGAL_REVIEWED drops the draft banner and the noindex. A page
    // with a "[To confirm: ...]" left in it is not reviewed, whatever the flag says.
    let gaps = 0;
    for (const page of [PAGES.terms, PAGES.privacy]) {
      const { container, unmount } = render(page());
      gaps += (container.textContent ?? "").match(/\[To confirm:/g)?.length ?? 0;
      unmount();
    }
    if (LEGAL_REVIEWED) expect(gaps, "LEGAL_REVIEWED is true but Gaps remain").toBe(0);
    else expect(gaps).toBeGreaterThan(0);
  });

  it("list exactly what the link confirmation tells an athlete their coach will see", () => {
    expect(linkConsentSentence("Ruairi")).toContain(COACH_SEES);
    const { container } = render(PAGES.privacy());
    expect((container.textContent ?? "").replace(/\s+/g, " ")).toContain(COACH_SEES);
    expect(container.textContent).not.toMatch(/this is the full list/i);
  });

  it("no longer print the sentences the 2026-11-29 council found wrong", () => {
    // Backups are deleted on a schedule, the coach sees sex too, and the admin-key log is live.
    const WRONG = [/overwritten as they rotate/i, /used only to work out DOTS/i, /the access log ships before alpha/i];
    for (const page of [PAGES.terms, PAGES.privacy]) {
      const { container, unmount } = render(page());
      const text = (container.textContent ?? "").replace(/\s+/g, " ");
      for (const wrong of WRONG) expect(text, String(wrong)).not.toMatch(wrong);
      unmount();
    }
  });

  it("state the backup windows and what survives erasure", () => {
    const { container } = render(PAGES.privacy());
    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    // The window comes from lib/legal/backup-window.ts and no figure is hard-coded (round 3, item 8).
    expect(text).toContain(BACKUP_WINDOW_LONG);
    expect(text).toMatch(/A second copy of it is kept on another virtual disk of the same physical server/);
    expect(backupSentences(text).filter((x) => /30 days|14 days|thirty days|two weeks|2 weeks/i.test(x))).toEqual([]);
    // The Gap about longer host-level backups is a statement now: four protected archives, all older than the first account.
    expect(text).not.toMatch(/whether any host-level backup/);
    expect(text).toMatch(/four whole-server archives, taken in January 2025, May 2025, 20 September 2026 and 25 September 2026/);
    // Round 8 (Wendy L23, L24; Joey 2026-12-09): no "earliest account" date, a fifth copy named with an open end date.
    expect(text).not.toMatch(/earliest account|7 October 2026/);
    expect(text).toMatch(/A fifth copy, of our database and its settings, was taken on 14 September 2026 before a software upgrade and has no end date yet/);
    expect(text).toMatch(/\[To confirm: the date this fifth copy will be deleted \(Joey to set\)\]/);
    expect(text).toMatch(/All five were taken before the first real account was created\. Any earlier account was a test account of mine, with no other person.s data\./);
    // 2026-12-03 (Mr. Mackey): never "offsite" or a second machine, and no encryption claim for the backups.
    expect(text).not.toMatch(/offsite|off-site|second machine|encrypted backups?/i);
    expect(text).toMatch(/no promise that a backup of your data exists/);
    expect(text).toMatch(/within one month of your request/);
    expect(text).toMatch(/shown to your linked coach/);
  });

  it("says the AI coding tool can reach live data through the admin key, and claims no standing database connection (round 7, Joey 2026-12-09: .vscode/mcp.json removed)", () => {
    const { container } = render(PAGES.privacy());
    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toMatch(/Claude Code from Anthropic, under an Enterprise plan with training on our data switched off/);
    expect(text).toMatch(/including live data it can reach through the admin key\. Each use of the admin key is logged\./);
    expect(text).not.toMatch(/database connection/i);
  });

  it("describe the health hold as built: hidden from the coach, held 90 days after a withdrawal only, in backups and the export, notes on not-training days and replies covered, the days marked as not training not", () => {
    const { container } = render(PAGES.privacy());
    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    expect(text).not.toMatch(/only records the withdrawal|does not yet stop using the data/i);
    expect(text).toMatch(/We hold them, away from your coach, for 90 days after you took your consent back, and then delete them from the live service/);
    // Only a withdrawal starts the clock. Never-agreed data: a stated plan, not yet built (round 5, Joey 2026-12-09).
    expect(text).toMatch(/The 90 days start only when you take your consent back/);
    expect(text).toMatch(/stay hidden from your coach\. We do not delete them automatically yet\. If you never agree, or do not agree to a new version, we plan to delete what is hidden 12 months after we first hid it, and we will email you 30 days before/);
    expect(text).toMatch(/that deletion is not built yet: it ships after go-live and before the first hidden data turns 12 months old \(October 2027\)/);
    expect(text).not.toMatch(/not deleted by us on any timetable/);
    expect(text).toMatch(/Backups of your account taken before the deletion still hold the data until they expire/);
    expect(text).toMatch(/included if you ask us for a copy of your data/);
    // Joey, 8 Dec 2026: sick-day notes and replies are covered; the call-in and a coach's comments are not.
    expect(text).not.toMatch(/Sick-day notes and comments on clips are not covered/);
    expect(text).not.toMatch(/sick-day notes and comments on clips do not/);
    expect(text).toMatch(/your notes on sets, sessions and days you mark as not training, your replies on clips/);
    expect(text).toMatch(/The fact that you marked days as not training, with their dates, and your coach's own comments are not covered/);
    expect(text).toMatch(/Delete what's held now/);
    // Round-2 finding 6: say what the app really does. The athlete still sees their
    // own weigh-ins and replies; only the coach loses them.
    expect(text).toMatch(/your coach cannot read any of it/);
    expect(text).toMatch(/You can still see your own weigh-ins and replies in the app/);
    expect(text).not.toMatch(/the app does not show them to you/);
  });

  it("print the controller's postal address in full, as Joey gave it on 2026-12-09 (street, Covent Garden, postcode), with London as the postal town", () => {
    const { container } = render(PAGES.privacy());
    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("71-75 Shelton Street, Covent Garden, London WC2H 9JQ");
  });

  it("build the backup window from the one constant, say it for backups of an account, and claim no 30 or 14 days", () => {
    for (const page of [PAGES.privacy, PAGES.terms]) {
      const { container, unmount } = render(page());
      const text = (container.textContent ?? "").replace(/\s+/g, " ");
      expect(text).toContain(BACKUP_WINDOW_LONG);
      expect(text).toContain(`backups of your account ${BACKUP_WINDOW_SHORT}`);
      // Other figures on the pages (a complaint's 30 days, the audit log's two weeks) are not backup claims.
      expect(backupSentences(text).filter((x) => /30 days|14 days|thirty days|two weeks|2 weeks/i.test(x))).toEqual([]);
      // Never an unqualified promise about every backup.
      expect(text).not.toMatch(/all (of )?(our )?backups|leaves our backups/i);
      unmount();
    }
  });

  it("do not promise billing, a cap or a backup that does not exist", () => {
    const { container } = render(PAGES.terms());
    const text = container.textContent ?? "";
    expect(text).toMatch(/Billing is not switched on yet/);
    expect(text).toMatch(/do not promise the service will be uninterrupted/);
  });

  it("state no price, founding-price lock or athlete cap: no figure is public until the public launch (Joey, 2026-12-09)", () => {
    for (const page of [PAGES.terms, PAGES.privacy]) {
      const { container, unmount } = render(page());
      const text = (container.textContent ?? "").replace(/\s+/g, " ");
      // The Terms' liability cap (£100 if nothing was paid) is a contract term, not a price, so only the old price figures are forbidden.
      expect(text).not.toMatch(/£\s?(29|39)\b|\b(29|39)\s?(pounds|GBP)|£\s?\d+\s?(a|per|\/)\s?month/i);
      expect(text).not.toMatch(/\bup to \d+ athletes|\b\d+ athletes per coach/i);
      expect(text).not.toMatch(/price stays at|for as long as their subscription runs/i);
      unmount();
    }
    const { container } = render(PAGES.terms());
    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toMatch(/coaches will pay one price per coach\. We will tell you the date and the price in writing before the first charge/);
  });
});

describe("the animated screenshots", () => {
  it("are decoration: every overlay layer is hidden from assistive tech", () => {
    const { container } = render(PAGES.home());
    const layers = [...container.querySelectorAll(".lv-layer")];
    expect(layers.length).toBeGreaterThanOrEqual(6);
    for (const layer of layers) expect(layer.getAttribute("aria-hidden")).toBe("true");
  });

  it("only move when the visitor allows it, and show nothing extra otherwise", () => {
    const { container } = render(PAGES.home());
    const css = [...container.querySelectorAll("style")].map((s) => s.textContent ?? "").find((t) => t.includes(".lv-layer")) ?? "";
    const gate = css.indexOf("@media (prefers-reduced-motion: no-preference)");
    expect(gate).toBeGreaterThan(-1);
    // Layers start hidden, and every keyframe sits behind the gate.
    expect(css.slice(0, gate)).toMatch(/\.lv-layer\{display:none/);
    expect(css.slice(0, gate)).not.toMatch(/@keyframes/);
    expect(css.slice(0, gate)).not.toMatch(/animation:/);
  });
});

describe("the hero's proof clips", () => {
  it("are three silent real clips with the coach's comment, and promise nothing the app does not do", () => {
    const { container } = render(PAGES.home());
    const videos = [...container.querySelectorAll("video")];
    expect(videos).toHaveLength(3);
    for (const v of videos) {
      expect(v.muted).toBe(true);
      expect(v.hasAttribute("poster")).toBe(true);
      expect(v.hasAttribute("controls")).toBe(false);
    }
    // A pause control exists for anything that autoplays, and the first
    // comment is in the server markup so the no-script page still has proof.
    expect(container.querySelector('button[aria-label="Play the clips"]')).not.toBeNull();
    expect(container.textContent).toContain("Moved slow but very good");
    expect(container.textContent).toContain("Ruairi Mullan coaches");
    // The comment count is a snapshot, so the page prints the date it was taken.
    expect(container.textContent).toContain(`As of ${REVIEWED_AS_OF}, Ruairi has reviewed ${REVIEWED} of Joey`);
  });
});

const flat = (container: HTMLElement) => (container.textContent ?? "").replace(/\s+/g, " ");

describe("no public price or athlete cap (Joey, 2026-12-09: pricing is hidden until the public launch)", () => {
  // The only pound figure allowed is the Terms' own liability cap, and only on the Terms: it is a contract term, not a price.
  const TERMS_LIABILITY_CAP = /£100 if they paid nothing/g;
  const POUND_AMOUNT = /£\s?[1-9]\d*/;
  const ATHLETE_CAP_CLAIM = /\bup to \d+ athletes|\b\d+[- ]athletes? (per coach|cap|limit|figure)|\bathlete cap\b|\bsize of squad the price is set for/i;
  const PRICE_LOCK = /price stays at|for as long as you (stay|remain) subscribed|founding price/i;

  for (const name of Object.keys(PAGES) as (keyof typeof PAGES)[]) {
    it(`the ${name} page states no pound amount, athlete cap or founding-price lock`, () => {
      const { container } = render(PAGES[name]());
      let text = flat(container);
      if (name === "terms") text = text.replace(TERMS_LIABILITY_CAP, "");
      expect(text).not.toMatch(POUND_AMOUNT);
      expect(text).not.toMatch(ATHLETE_CAP_CLAIM);
      expect(text).not.toMatch(PRICE_LOCK);
    });
  }

  it("the pricing page and the FAQ say one price per coach, told in writing before the first charge, with no figure", () => {
    const { container } = render(PAGES.pricing());
    const text = flat(container);
    expect(text).toMatch(/we will tell you the date and the price, in writing, before the first charge/i);
    expect(text).toMatch(/you can leave before then at no cost/i);
    expect(text).not.toMatch(/video is included in the price/i);
    expect(FAQS.map((f) => f.a).join(" ")).not.toMatch(POUND_AMOUNT);
    expect(FAQS.map((f) => f.a).join(" ")).not.toMatch(ATHLETE_CAP_CLAIM);
  });

  it("the marketing config exports no price or cap", async () => {
    const config = await import("@/lib/marketing/config");
    for (const [key, value] of Object.entries(config)) {
      expect(key).not.toMatch(/PRICE|CAP\b|ATHLETE_CAP/i);
      if (typeof value === "string") {
        expect(value).not.toMatch(POUND_AMOUNT);
        expect(value).not.toMatch(ATHLETE_CAP_CLAIM);
      }
    }
  });
});

describe("the VAT statement", () => {
  it("is one plain sentence with no dashes", () => {
    expect(VAT_NOTE).toBe("No VAT is added: I am not VAT registered.");
    expect(VAT_NOTE).not.toMatch(/[\u2013\u2014]/);
  });

  it("renders beside the price on the pricing page, the cards, the billing note and the FAQ", () => {
    const { container } = render(PAGES.pricing());
    const text = flat(container);
    expect(text.split(VAT_NOTE).length - 1).toBeGreaterThanOrEqual(3);
    expect(text).toContain(`Do my athletes pay?`);
    expect(FAQS[0].a).toContain(VAT_NOTE);
  });

  it("renders on the home page in the hero price strip and the pricing cards", () => {
    const { container } = render(PAGES.home());
    expect(flat(container).split(VAT_NOTE).length - 1).toBeGreaterThanOrEqual(3);
  });

  it("renders on the About page, which also quotes the price", () => {
    const { container } = render(PAGES.about());
    expect(flat(container)).toContain(VAT_NOTE);
  });
});

describe("the coach's testimonial", () => {
  it("keeps Ruairi's exact words, typo included, and names who he is", () => {
    expect(TESTIMONIAL.quote).toBe(
      "SnB has really helped me monitor progress, it turns a program that would of taken like 30 mins into a 5 minute job. I don't have to chase you up anymore and wait for a response too.",
    );
    expect(TESTIMONIAL.attribution).toBe("Ruairi Mullan, powerlifting coach and beta tester");
  });

  for (const name of ["home", "about"] as const) {
    it(`appears once on the ${name} page, in quotation marks, with its attribution`, () => {
      const { container } = render(PAGES[name]());
      const text = flat(container);
      expect(text.split(TESTIMONIAL.quote).length - 1).toBe(1);
      expect(text).toContain(`\u201c${TESTIMONIAL.quote}\u201d`);
      const caption = container.querySelector("blockquote + figcaption");
      expect(caption?.textContent).toContain(TESTIMONIAL.attribution);
      expect(caption?.textContent).toContain(TESTIMONIAL.connection);
    });
  }

  it("is not on the pricing or contact pages", () => {
    for (const page of [PAGES.pricing, PAGES.contact]) {
      const { container } = render(page());
      expect(flat(container)).not.toContain(TESTIMONIAL.quote);
      cleanup();
    }
  });
});

describe("structured data and crawling", () => {
  it("the pricing page's FAQ schema carries exactly the visible questions", () => {
    const { container } = render(PAGES.pricing());
    const ld = [...container.querySelectorAll('script[type="application/ld+json"]')]
      .map((s) => JSON.parse(s.textContent ?? "{}"))
      .find((d) => d["@type"] === "FAQPage");
    expect(ld.mainEntity.map((q: { name: string }) => q.name)).toEqual(FAQS.map((f) => f.q));
    const summaries = [...container.querySelectorAll("details > summary")].map((s) => s.textContent?.trim());
    expect(summaries).toEqual(FAQS.map((f) => f.q));
  });

  it("keeps the app and the API out of crawlers and unreviewed legal pages out of the sitemap", () => {
    const rule = robots().rules;
    const disallow = (Array.isArray(rule) ? rule[0] : rule).disallow as string[];
    expect(disallow).toContain("/api/");
    const urls = sitemap().map((s) => new URL(s.url).pathname);
    expect(urls).toContain("/pricing");
    if (!LEGAL_REVIEWED) expect(urls).not.toContain("/terms");
  });
});

describe("which flags serve the legal pages", () => {
  const set = (publicSite: string, legal: string) => {
    vi.stubEnv("NEXT_PUBLIC_PUBLIC_SITE", publicSite);
    vi.stubEnv("NEXT_PUBLIC_LEGAL_PAGES", legal);
    vi.mocked(notFound).mockClear();
  };
  afterEach(() => set("on", ""));

  it("with both flags unset, /terms and /privacy call notFound", () => {
    set("", "");
    expect(() => TermsPage()).toThrow("NEXT_NOT_FOUND");
    expect(() => PrivacyPage()).toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalledTimes(2);
    expect(sitemap()).toEqual([]);
  });

  it("with only the legal flag on, they render in a shell that links nowhere that 404s", () => {
    set("", "on");
    const allowed = /^(\/|\/terms|\/privacy|\/sign-in|#[a-z-]+|mailto:.+)$/;
    for (const page of [PAGES.terms, PAGES.privacy]) {
      const { container, unmount } = render(page());
      expect(container.querySelectorAll("h1")).toHaveLength(1);
      expect(container.textContent).toMatch(/Draft\. Not yet reviewed by a solicitor/);
      const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "");
      expect(hrefs).toEqual(expect.arrayContaining(["/", "/terms", "/privacy"]));
      for (const href of hrefs) expect(href, href).toMatch(allowed);
      expect(container.textContent).not.toMatch(/Request access/);
      unmount();
    }
    expect(notFound).not.toHaveBeenCalled();
    // Unreviewed, so still out of the sitemap, and noindex either way.
    expect(sitemap()).toEqual([]);
    expect(termsMeta.robots).toEqual({ index: false, follow: false });
  });

  it("with the public site on, they keep the full marketing header and footer", () => {
    set("on", "");
    const { container } = render(PAGES.terms());
    const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/pricing");
    expect(notFound).not.toHaveBeenCalled();
  });

  it("leave sign-in and Me exactly as they were with both flags unset", () => {
    set("", "");
    // The precached pages: <main> keeps its single child and Me is the bare panel.
    const signIn = SignInPage();
    expect(Array.isArray(signIn.props.children)).toBe(false);
    expect(signIn.props.children.type).not.toBe(LegalLinks);
    const me = MePage();
    expect(me.props).toEqual({});
    expect(LegalLinks({})).toBeNull();
  });

  it("add Terms and Privacy links to sign-in and Me when the legal flag is on", () => {
    set("", "on");
    const { container } = render(<LegalLinks />);
    expect([...container.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/terms", "/privacy"]);
    const me = MePage();
    expect(me.props.children[1].type).toBe(LegalLinks);
  });
});
