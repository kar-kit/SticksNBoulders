import { describe, expect, it } from "vitest";
import { escapeHtml } from "../escape";
import { HOSTILE, TEST_CTX, urlsIn, visibleText } from "../kit/testing";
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
      expect(text, s.id).toContain(`Tonnage, kg: ${formatKgTotal(d.tonnageKg)}`);
      expect(text, s.id).toContain("Open your week:");
      expect(text, s.id).toContain("Manage notifications:");
      expect(visibleText(html), s.id).toContain("Open your week");
    }
  });
});

describe("weekly summary: the strong week", () => {
  const { text, html } = render(strong);

  it("shows the planned count, the change, the records and the heaviest sets", () => {
    expect(text).toContain("Sessions: 4 (of 4 planned)");
    expect(text).toContain("Tonnage, kg: 24,350 (+12% on last week)");
    expect(text).toContain("PR: Squat, 180 kg x 3 (Heaviest yet)");
    expect(text).toContain("PR: Deadlift, 205 kg x 3 (Estimated max 226.5 kg)");
    expect(text).toContain("Squat: 180 kg (x 3)");
    expect(text).toContain("Bench: 112.5 kg (x 2)");
    expect(text).toContain("Mon 5.4t, Tue 0, Wed 7.2t, Thu 0, Fri 8.7t, Sat 3.1t, Sun 0");
    expect(text).toContain("You did all 4 planned sessions this week. 3 personal records in there.");
  });

  it("links the button to the app, the same for everyone", () => {
    const hrefs = urlsIn(html).filter((u) => u.startsWith(TEST_CTX.appUrl));
    expect(hrefs).toContain(`${TEST_CTX.appUrl}/log`);
    expect(hrefs).toContain(`${TEST_CTX.appUrl}/me`);
    for (const u of urlsIn(html)) expect(u).not.toMatch(/[?#]/);
  });

  it("has the manage-notifications footer and no promotion", () => {
    expect(visibleText(html)).toContain("Manage notifications");
    expect(visibleText(html)).not.toMatch(/upgrade|offer|discount|invite a friend|refer|subscribe|premium|% off|free trial|new feature/i);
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
    expect(text).toContain("Squat: 120 kg (x 5)");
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
    expect(text).toContain("Your week, Sam");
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
    expect(render(strong).subject).toBe("Your week, Sam");
    expect(t.preheader(strong)).toBe("Sam, your sessions, sets, tonnage and any records from the week.");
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
