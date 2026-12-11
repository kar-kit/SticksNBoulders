import { describe, expect, it } from "vitest";
import { escapeHtml } from "../escape";
import { estimateOneRepMax } from "@/lib/strength/e1rm";
import { HOSTILE, MANAGE_CLAIM, PROMOTIONAL, TEST_CTX, urlsIn, visibleText } from "../kit/testing";
import { formatChange, formatKgTotal, formatLoad, formatTonnes, weekRange, weeklySummaryTemplate, type WeeklySummaryData } from "./weekly-summary";

const t = weeklySummaryTemplate;
const sample = (id: string): WeeklySummaryData => t.samples.find((s) => s.id === id)!.data as WeeklySummaryData;
const strong = sample("strong-week");
const render = (data: WeeklySummaryData) => t.render(data, TEST_CTX);
const tags = (html: string) => [...html.matchAll(/<\/?([a-z0-9]+)\b/gi)].map((m) => m[1].toLowerCase());

describe("weekly summary: samples", () => {
  it("has the three samples and no zero-session one", () => {
    expect(t.samples.map((s) => s.id)).toEqual(["strong-week", "light-week", "first-week"]);
    for (const s of t.samples) expect((s.data as WeeklySummaryData).sessions).toBeGreaterThan(0);
  });

  it("states the zero-session rule in its note", () => {
    expect(t.note).toMatch(/zero sessions sends nothing/);
  });

  it.each(t.samples.map((s) => [s.id, s.data as WeeklySummaryData] as const))("%s: the per-day values sum to the total, and the week is Monday to Sunday", (_id, d) => {
    expect(d.dayTonnageKg).toHaveLength(7);
    const sum = d.dayTonnageKg.reduce((a, b) => a + b, 0);
    expect(Math.round(sum * 10) / 10).toBe(d.tonnageKg);
    const days = (Date.parse(`${d.weekEnd}T00:00:00Z`) - Date.parse(`${d.weekStart}T00:00:00Z`)) / 86_400_000;
    expect(days).toBe(6);
    expect(new Date(`${d.weekStart}T00:00:00Z`).getUTCDay()).toBe(1);
    expect(d.prs.length).toBeLessThanOrEqual(5);
  });

  it("every sample renders in the plain text with its own numbers", () => {
    for (const s of t.samples) {
      const d = s.data as WeeklySummaryData;
      const { text, html } = render(d);
      expect(text, s.id).toContain(`Sessions: ${d.sessions}`);
      expect(text, s.id).toContain(`Sets: ${d.sets}`);
      expect(text, s.id).toContain(`Tonnage: ${formatKgTotal(d.tonnageKg)}`);
      expect(text, s.id).toContain("Open your week:");
      expect(visibleText(html), s.id).toContain("Open your week");
    }
  });
});

// Wendy Wrong 3: the sample showed "Estimated max 226.5 kg" for 205 x 3, a figure the app's helper cannot
// produce. The RPE a sample implies is listed here, and the test below calls the real helper for it.
const SAMPLE_E1RM_RPE: Readonly<Record<string, number>> = { "strong-week/Deadlift": 8.5 };

describe("weekly summary: every sample estimated max is what the app's own helper produces", () => {
  const e1rmPrs = t.samples.flatMap((s) => (s.data as WeeklySummaryData).prs.filter((p) => p.kind === "e1rm").map((p) => ({ id: s.id, pr: p })));

  it("has at least one estimated-max record to check, so the test is not empty", () => {
    expect(e1rmPrs.length).toBeGreaterThan(0);
  });

  it.each(e1rmPrs.map((x) => [`${x.id}/${x.pr.lift}`, x.pr] as const))("%s: e1rmKg equals estimateOneRepMax at the sample's RPE", (key, pr) => {
    const rpe = SAMPLE_E1RM_RPE[key];
    expect(rpe, `${key} needs its implied RPE in SAMPLE_E1RM_RPE`).toBeTypeOf("number");
    expect(pr.e1rmKg).toBe(estimateOneRepMax({ loadKg: pr.loadKg, reps: pr.reps, rpe, isWarmup: false }));
  });

  it("the strong-week deadlift is 227.1 kg at RPE 8.5 (and the 226.5 the council found cannot be produced)", () => {
    expect(estimateOneRepMax({ loadKg: 205, reps: 3, rpe: 8.5 })).toBe(227.1);
    const produced = [6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10].map((rpe) => estimateOneRepMax({ loadKg: 205, reps: 3, rpe }));
    expect(produced).not.toContain(226.5);
  });
});

describe("weekly summary: the samples are three different athletes", () => {
  it("none shares a name, so a prior-week comparison in one never contradicts another", () => {
    const names = t.samples.map((s) => (s.data as WeeklySummaryData).athleteName);
    expect(new Set(names).size).toBe(names.length);
    expect(names.join(" ")).not.toMatch(/Sam Example|Rory Example/);
  });
});

describe("weekly summary: the strong week", () => {
  const { text, html } = render(strong);

  it("shows the planned count, the change, the records and the heaviest sets", () => {
    expect(text).toContain("Sessions: 4 (of 4 planned)");
    expect(text).toContain("Tonnage: 24,350 (+12% on last week)");
    expect(text).toContain("PR: Squat, 180 kg x 3 (Heaviest yet)");
    expect(text).toContain("PR: Deadlift, 205 kg x 3 (Estimated max 227.1 kg)");
    expect(text).toContain("Squat: 180 kg x 3");
    expect(text).toContain("Bench: 112.5 kg x 2");
    expect(text).toContain("Mon 5.4t, Tue 0, Wed 7.2t, Thu 0, Fri 8.7t, Sat 3.1t, Sun 0");
    expect(text).toContain("You did all 4 planned sessions this week. 3 personal records in there.");
  });

  it("links the button to the app, the same for everyone", () => {
    const hrefs = urlsIn(html).filter((u) => u.startsWith(TEST_CTX.appUrl));
    expect(hrefs).toContain(`${TEST_CTX.appUrl}/log`);
    expect(hrefs).not.toContain(`${TEST_CTX.appUrl}/me`);
    for (const u of urlsIn(html)) expect(u).not.toMatch(/[?#]/);
  });

  it("promises no way to switch it off or manage it (none exists yet), and carries no promotion", () => {
    expect(visibleText(html)).not.toMatch(MANAGE_CLAIM);
    expect(text.replace(/\s+/g, " ")).toContain("You are getting this because you logged training this week. It comes on Sunday evenings.");
    expect(visibleText(html)).not.toMatch(PROMOTIONAL);
    expect(visibleText(html)).not.toMatch(/% off/i);
  });

  it("draws the heaviest day in the accent and carries the chart title", () => {
    expect(html).toContain("Tonnage by day");
    expect(html.match(/#c8956a|bgcolor="#[0-9a-f]{6}"/gi)?.length).toBeGreaterThan(0);
  });
});

describe("weekly summary: light and first weeks", () => {
  it("light week: no comparison, no records section, only the lift that was trained, and no guilt", () => {
    const d = sample("light-week");
    const { text, html } = render(d);
    expect(text).toContain("Sessions: 1 (of 3 planned)");
    expect(text).not.toMatch(/last week/);
    expect(text).not.toContain("PR:");
    expect(text).not.toContain("Personal records");
    expect(text).toContain("Squat: 120 kg x 5");
    expect(text).not.toContain("Bench:");
    expect(text).not.toContain("Deadlift:");
    expect(text).toContain("You did 1 of 3 planned sessions this week.");
    expect(visibleText(html)).not.toMatch(/only|just|missed|behind|should|slack|lazy|don't give up|keep it up|try harder|disappoint/i);
  });

  it("first week: says so, shows no comparison even if one is passed, and has no planned count", () => {
    const d = { ...sample("first-week"), changePct: 40 };
    const { text } = render(d);
    expect(text).toContain("That was your first week on Sticks N Boulders.");
    expect(text).not.toContain("on last week");
    expect(text).toContain("Sessions: 2\n");
    expect(text).not.toContain("planned");
    expect(text).not.toContain("Next up");
  });

  it("names the next session, and clips a long or multi-line session name", () => {
    expect(render(strong).text).toContain("Next up: Monday, Squat and accessories.");
    const long = render({ ...strong, next: { day: "Friday", name: `${"A".repeat(100)}\nBcc: x` } }).text;
    expect(long).not.toContain("Bcc");
    expect(long.replace(/\s+/g, " ")).toMatch(/Next up: Friday, A{60}\./);
    expect(render({ ...strong, next: { day: "Friday", name: "  " } }).text).toContain("Next up: Friday.");
  });
});

describe("the percentage", () => {
  it("formats +12%, -8% and 0%, with a plain hyphen", () => {
    expect(formatChange(12)).toBe("+12%");
    expect(formatChange(-8)).toBe("-8%");
    expect(formatChange(12.4)).toBe("+12%");
    expect(formatChange(-7.6)).toBe("-8%");
    expect(formatChange(0)).toBe("0%");
    expect(formatChange(0.3)).toBe("0%");
    expect(formatChange(-0.4)).toBe("0%");
    expect(formatChange(-8)).not.toMatch(/[–—−]/);
  });

  it("hides it for null and for anything that is not a number", () => {
    expect(formatChange(null)).toBeNull();
    expect(formatChange(undefined)).toBeNull();
    expect(formatChange(Number.NaN)).toBeNull();
    expect(formatChange(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("appears in the email as +12% and -8%, and not at all for null", () => {
    expect(render({ ...strong, changePct: 12 }).text).toContain("(+12% on last week)");
    expect(render({ ...strong, changePct: -8 }).text).toContain("(-8% on last week)");
    expect(render({ ...strong, changePct: null }).text).not.toMatch(/on last week|%/);
    const down = render({ ...strong, changePct: -8 });
    expect(visibleText(down.html)).toContain("-8% on last week");
    expect(down.subject).not.toMatch(/%/);
  });
});

describe("the chart", () => {
  const zero = { ...strong, tonnageKg: 0, dayTonnageKg: [0, 0, 0, 0, 0, 0, 0] as const };

  it("handles a week where every day is zero: no NaN, no highlight, a flat 3px stub per day", () => {
    const { html, text } = render(zero);
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
    expect(html).not.toContain("height:NaN");
    expect(text).toContain("Mon 0, Tue 0, Wed 0, Thu 0, Fri 0, Sat 0, Sun 0");
    expect(html.match(/height="3"/g)?.length).toBe(7);
  });

  it("scales the other days against the heaviest, and a rest day stays a stub", () => {
    const { html } = render(strong);
    expect(html.match(/height="3"/g)?.length).toBe(3);
  });

  it("formats tonnes and totals", () => {
    expect(formatTonnes(0)).toBe("0");
    expect(formatTonnes(640)).toBe("0.6t");
    expect(formatTonnes(8650)).toBe("8.7t");
    expect(formatTonnes(12400)).toBe("12.4t");
    expect(formatKgTotal(24350)).toBe("24,350");
    expect(formatKgTotal(999.6)).toBe("1,000");
    expect(formatKgTotal(-5)).toBe("0");
    expect(formatLoad(142.5)).toBe("142.5 kg");
    expect(formatLoad(180)).toBe("180 kg");
    expect(formatLoad(142.88)).toBe("142.9 kg");
  });
});

describe("the date range", () => {
  it("reads inside a month, across months and across a year", () => {
    expect(weekRange("2026-12-07", "2026-12-13")).toBe("7 to 13 Dec 2026");
    expect(weekRange("2026-11-30", "2026-12-06")).toBe("30 Nov to 6 Dec 2026");
    expect(weekRange("2026-12-28", "2027-01-03")).toBe("28 Dec 2026 to 3 Jan 2027");
  });

  it("is null for a date it cannot read, and the email still renders without it", () => {
    expect(weekRange("last week", "2026-12-13")).toBeNull();
    expect(weekRange("2026-13-01", "2026-12-13")).toBeNull();
    const { text } = render({ ...strong, weekStart: "nonsense" });
    expect(text).toContain("Your week, Priya");
  });
});

describe("subject and preheader", () => {
  it("are fixed words and the first name, and carry no figure", () => {
    for (const s of t.samples) {
      const d = s.data as WeeklySummaryData;
      const mail = render(d);
      const pre = t.preheader(d);
      for (const where of [mail.subject, pre]) {
        expect(where).not.toMatch(/\d/);
        expect(where).not.toMatch(/kg|tonne|PR\b|%|squat|bench|deadlift/i);
      }
    }
    expect(render(strong).subject).toBe("Your week, Priya");
    expect(t.preheader(strong)).toBe("Priya, your sessions, sets, tonnage and any records from the week.");
  });

  it("do not change with the week's numbers, comments, or session name", () => {
    const quiet = render({ ...strong, sessions: 1, tonnageKg: 1, prs: [], changePct: -40, next: { day: "Sunday", name: "Rest and a sore knee" } });
    expect(quiet.subject).toBe(render(strong).subject);
    expect(t.preheader({ ...strong, sessions: 1 })).toBe(t.preheader(strong));
  });

  it("drop the greeting when there is no name, rather than say 'there'", () => {
    const d = { ...strong, athleteName: "   " };
    expect(render(d).subject).toBe("Your week");
    expect(t.preheader(d)).toBe("Your sessions, sets, tonnage and any records from the week.");
    expect(render(d).text).toMatch(/^Your week\n/);
  });
});

describe("hostile text", () => {
  const harmless: WeeklySummaryData = { ...strong, athleteName: "Sam", prs: strong.prs.map((p) => ({ ...p, lift: "Squat" })), next: { day: "Monday", name: "Squat" } };
  const hostile: WeeklySummaryData = {
    ...strong,
    athleteName: `${HOSTILE} Sam`,
    prs: strong.prs.map((p) => ({ ...p, lift: HOSTILE })),
    next: { day: "Monday", name: HOSTILE },
  };

  it("keeps the same tags as a harmless name, lift and session name", () => {
    const a = render(harmless);
    const b = render(hostile);
    expect(tags(b.html)).toEqual(tags(a.html));
    expect(b.html).not.toMatch(/<script|<img src=x|onerror=alert\(2\)>/i);
    expect(b.html).not.toContain(HOSTILE);
  });

  it("keeps the subject on one line with no markup, and the header clean", () => {
    const mail = render(hostile);
    expect(mail.subject).not.toMatch(/[\r\n<>]/);
    expect(mail.subject.startsWith("Your week, ")).toBe(true);
    expect(t.preheader(hostile)).not.toMatch(/[\r\n<>]/);
    expect(mail.html).toContain(`<title>${escapeHtml(mail.subject)}</title>`);
  });

  it("keeps the plain text free of markup", () => {
    expect(render(hostile).text).not.toMatch(/<[a-z/][^>]*>/i);
  });
});

describe("no tracking and no stray fields", () => {
  it("has no pixel, script, form or per-person address in any sample", () => {
    for (const s of t.samples) {
      const { html } = render(s.data as WeeklySummaryData);
      expect(html).not.toMatch(/<script|<form|<iframe|width="1"|height="1"|\btrack/i);
      for (const u of urlsIn(html)) {
        if (u.startsWith("mailto:")) continue;
        expect(u).not.toMatch(/[?&](token|uid|user|email|id)=/i);
      }
    }
  });

  it("has no field for a body, notes, bodyweight, comments or clips", () => {
    for (const s of t.samples) {
      const keys = Object.keys(s.data as object);
      expect(keys.filter((k) => /note|body|comment|clip|weight|message|text/i.test(k))).toEqual([]);
    }
  });

  it("cuts a sixth record", () => {
    const six = { ...strong, prs: Array.from({ length: 6 }, (_, i) => ({ lift: `Lift ${i + 1}`, loadKg: 100, reps: 5, kind: "weight" as const })) };
    const { text } = render(six);
    expect(text.match(/^PR: /gm)).toHaveLength(5);
    expect(text).not.toContain("Lift 6");
    expect(text).toContain("5 personal records in there.");
  });

  it("renders in both schemes: adaptive, with a dark override", () => {
    expect(t.schemes).toEqual(["light", "dark"]);
    expect(render(strong).html).toContain("@media (prefers-color-scheme: dark)");
  });
});

describe("weekly summary: the app picture", () => {
  const caption = "Example from the app, with invented data.";

  it("is the This week card, small, captioned as an example, after the recipient's own numbers and before the button", () => {
    for (const s of t.samples) {
      const full = t.render(s.data, TEST_CTX);
      const imgs = full.html.match(/<img\b[^>]*>/gi) ?? [];
      expect(imgs, s.id).toHaveLength(1);
      expect(imgs[0]).toContain(`src="${TEST_CTX.assetDir}/app/app-week-card.png"`);
      expect(imgs[0]).toContain('alt="The This week card: sessions, sets and tonnage so far."');
      expect(imgs[0]).toContain('width="390" height="104"');
      const text = visibleText(full.html);
      expect(text, s.id).toContain(caption);
      expect(text.indexOf("Sessions"), s.id).toBeLessThan(text.indexOf(caption));
      expect(text.indexOf(caption), s.id).toBeLessThan(text.indexOf("Open your week"));
    }
  });

  it("is whole without it: same plain text and same words, and no promotional phrasing from the caption", () => {
    for (const s of t.samples) {
      const full = t.render(s.data, TEST_CTX);
      const bare = t.render(s.data, { ...TEST_CTX, appImages: false });
      expect(bare.html, s.id).not.toMatch(/<img\b/i);
      expect(bare.text, s.id).toBe(full.text);
      expect(full.text).not.toContain(caption);
      expect(visibleText(full.html).replace(/\s+/g, " ")).toBe(`${visibleText(bare.html).replace("Open your week", `${caption} Open your week`)}`.replace(/\s+/g, " "));
      expect(visibleText(full.html), s.id).not.toMatch(PROMOTIONAL);
    }
  });
});
