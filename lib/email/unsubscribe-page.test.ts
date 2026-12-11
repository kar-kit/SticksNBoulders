import { PREF_KINDS, TARGET_PHRASE, type PrefTarget } from "./prefs";
import { confirmPage, donePage, invalidPage, unavailablePage } from "./unsubscribe-page";

const TARGETS: PrefTarget[] = [...PREF_KINDS, "all"];
const everyPage = () => [
  ...TARGETS.flatMap((t) => [confirmPage(t, "/unsubscribe?t=abc.def"), donePage(t, false), donePage(t, true)]),
  invalidPage(),
  unavailablePage(),
];
const visible = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/&[a-z]+;/g, " ");

describe("the unsubscribe pages", () => {
  it("name every target in plain words", () => {
    for (const t of TARGETS) {
      expect(TARGET_PHRASE[t], t).toBeTruthy();
      expect(confirmPage(t, "/x")).toContain(TARGET_PHRASE[t].replace(/'/g, "&#39;"));
    }
  });

  it("run no script, load nothing remote, set nothing, and ask search engines to stay away", () => {
    for (const page of everyPage()) {
      expect(page).not.toMatch(/<script|<img|<link|<iframe|@import|url\(|https?:\/\//i);
      expect(page).toContain('name="robots" content="noindex, nofollow"');
      expect(page).toContain('name="referrer" content="no-referrer"');
      expect(page).toContain('lang="en-GB"');
    }
  });

  it("only the confirm page has a form, it posts, and it keeps the token in the action", () => {
    const confirm = confirmPage("comment", "/unsubscribe?t=abc.def");
    expect(confirm).toContain('<form method="post" action="/unsubscribe?t=abc.def">');
    expect(confirm.match(/<form/g)).toHaveLength(1);
    for (const page of [donePage("comment", false), donePage("comment", true), invalidPage(), unavailablePage()]) expect(page).not.toContain("<form");
  });

  it("escape what they are given, so a hostile action cannot break out of the attribute", () => {
    const page = confirmPage("all", '/u?t="><script>alert(1)</script>');
    expect(page).not.toContain("<script>alert");
    expect(page).toContain("&quot;&gt;&lt;script&gt;");
  });

  it("say what happened and send the person to the app, in the product's voice: British, no dashes", () => {
    expect(visible(donePage("weekly_summary", false))).toContain("You will not get the weekly summary email any more.");
    expect(visible(donePage("weekly_summary", true))).toContain("already switched off");
    expect(visible(invalidPage())).toContain("Nothing has been changed");
    expect(visible(unavailablePage())).toContain("Nothing has been changed");
    for (const page of everyPage()) {
      expect(visible(page)).toContain("Manage all your email settings in the app");
      expect(page).toContain('href="/me/email"');
      expect(page).not.toMatch(/[–—]/);
      expect(visible(page)).not.toMatch(/\b(color|favorite|center)\b/i);
    }
  });
});
