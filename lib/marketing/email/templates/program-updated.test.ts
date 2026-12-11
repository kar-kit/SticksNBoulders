import { describe, expect, expectTypeOf, it } from "vitest";
import { TEST_CTX, HOSTILE, MANAGE_CLAIM, urlsIn, visibleText, withoutLogo } from "../kit/testing";
import { programUpdatedTemplate as template, type ProgramUpdatedData } from "./program-updated";

const SAMPLE = (id: string) => template.samples.find((s) => s.id === id)!.data as ProgramUpdatedData;
const render = (data: ProgramUpdatedData) => template.render(data, TEST_CTX);
const flat = (text: string) => text.replace(/\s+/g, " ");
const tags = (html: string) => [...html.matchAll(/<\/?([a-z0-9]+)/gi)].map((m) => m[1].toLowerCase());

const HARMLESS: ProgramUpdatedData = { ...SAMPLE("block-published") };
const HOSTILE_DATA: ProgramUpdatedData = {
  ...HARMLESS,
  coachName: HOSTILE,
  athleteName: HOSTILE,
  programName: HOSTILE,
  dayNames: [HOSTILE, `${HOSTILE} two`, HOSTILE, HOSTILE],
};

describe("program-updated: the input", () => {
  it("has no free-text field: names, a count, a week, a date, a flag and day names only", () => {
    expectTypeOf<keyof ProgramUpdatedData>().toEqualTypeOf<
      "coachName" | "athleteName" | "programName" | "change" | "weekNumber" | "trainingDays" | "firstDay" | "startsToday" | "dayNames"
    >();
    // The three kinds are the whole of what a change can say.
    expectTypeOf<ProgramUpdatedData["change"]>().toEqualTypeOf<"block-published" | "week-published" | "week-edited">();
  });

  it("offers the three changes as samples, in the order the brief names them", () => {
    expect(template.samples.slice(0, 3).map((s) => (s.data as ProgramUpdatedData).change)).toEqual(["block-published", "week-published", "week-edited"]);
    expect(template.audience).toBe("athlete");
  });
});

describe("program-updated: names are inert", () => {
  const harmless = render(HARMLESS);
  const hostile = render(HOSTILE_DATA);

  it("has the same tags for a hostile coach, athlete, program and day name as for harmless ones", () => {
    expect(tags(hostile.html)).toEqual(tags(harmless.html));
    expect(hostile.html).not.toMatch(/<script|<img\b[^>]*onerror/i);
    expect(hostile.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(hostile.html).not.toContain(HOSTILE);
  });

  it("keeps a hostile value out of the subject and preheader as one safe line", () => {
    for (const line of [hostile.subject, template.preheader(HOSTILE_DATA)]) {
      expect(line).not.toMatch(/[\r\n<>]/);
      expect([...line].length).toBeLessThanOrEqual(100);
    }
    expect(hostile.subject).not.toMatch(/bcc:/i);
  });

  it("keeps a hostile name to plain text in the text part and out of the subject header", () => {
    // The text part is a body, so a wrapped line that starts "Bcc:" is not a header. What matters: no carriage return, and the subject stays clean.
    expect(hostile.text).not.toContain("\r");
    expect(hostile.subject).not.toMatch(/bcc:/i);
  });

  it("falls back to plain words when a name is empty", () => {
    const bare = render({ ...HARMLESS, coachName: " ", athleteName: "", programName: "" });
    expect(bare.subject).toBe("Your coach published your new program");
    expect(flat(visibleText(bare.html))).toContain("Hi there, Your coach has published");
    expect(bare.text).toContain("Program: Your program");
    expect(flat(bare.text)).toContain("The program comes from your coach.");
  });
});

describe("program-updated: subject and preheader are fixed words, a first name, a week and a date", () => {
  it("states the exact subject for each change", () => {
    expect(render(SAMPLE("block-published")).subject).toBe("Rae published your new program");
    expect(render(SAMPLE("week-published")).subject).toBe("Rae published Week 3");
    expect(render(SAMPLE("week-edited")).subject).toBe("Rae updated Week 2");
  });

  it("states the exact preheader for each change", () => {
    expect(template.preheader(SAMPLE("block-published"))).toBe("Sam, your new program is ready. First session Monday 14 Dec.");
    expect(template.preheader(SAMPLE("week-published"))).toBe("Sam, Week 3 is ready. First session Thursday 10 Dec.");
    expect(template.preheader(SAMPLE("week-edited"))).toBe("Sam, have a look before your next session.");
  });

  it("never carries the program name or a day name in the subject or preheader", () => {
    for (const s of template.samples) {
      const data = s.data as ProgramUpdatedData;
      const lines = [render(data).subject, template.preheader(data)];
      for (const line of lines) {
        expect(line).not.toContain(data.programName.split(" ")[0] + " " + data.programName.split(" ")[1]);
        for (const day of data.dayNames ?? []) expect(line).not.toContain(day);
      }
    }
  });

  it("does not open the body with the program name, which a client may use as its preview", () => {
    for (const s of template.samples) {
      const data = s.data as ProgramUpdatedData;
      expect(render(data).text.split("Program:")[0]).not.toContain(data.programName);
    }
  });

  it("copes with a week or date it cannot read", () => {
    const odd = { ...SAMPLE("week-published"), weekNumber: 0, firstDay: "not a date", trainingDays: 99 };
    const mail = render(odd);
    expect(mail.subject).toBe("Rae published a new week");
    expect(template.preheader(odd)).toBe("Sam, your new week is ready in the app.");
    expect(mail.text).not.toContain("First session");
    expect(mail.text).not.toContain("NaN");
  });
});

describe("program-updated: what it says", () => {
  it("says a new block is live, with its first week and first session", () => {
    const mail = render(SAMPLE("block-published"));
    expect(mail.text).toContain("Your new program is live");
    expect(mail.text).toContain("Program: Winter Strength Block");
    expect(mail.text).toContain("First week: Week 1, 4 training days");
    expect(mail.text).toContain("First session: Monday 14 Dec");
  });

  it("says a new week is live", () => {
    const mail = render(SAMPLE("week-published"));
    expect(mail.text).toContain("Week 3 is live");
    expect(mail.text).toContain("Week: Week 3, 3 training days");
  });

  it("says an edit in words, without claiming to know what changed", () => {
    const mail = render(SAMPLE("week-edited"));
    expect(mail.text).toContain("Week 2 has changed");
    expect(flat(mail.text)).toContain("which was already live");
    expect(flat(mail.text)).toContain("cannot list what changed");
    expect(mail.text).toContain("First day changed: Tuesday 15 Dec");
  });

  it("lists at most six day names, trimmed, and none when there are none", () => {
    const long = render(SAMPLE("long-names"));
    expect(long.text).toContain("6. Bench volume");
    expect(long.text).not.toContain("7.");
    expect(long.text).not.toContain("seventh day");
    expect(render(SAMPLE("week-edited")).text).not.toMatch(/^1\. /m);
    expect(render({ ...HARMLESS, dayNames: ["  ", ""] }).text).not.toMatch(/^1\. /m);
  });

  it("names the coach once as the source, and falls back without a name", () => {
    expect(flat(render(SAMPLE("week-edited")).text)).toContain("The program comes from your coach, Rae.");
  });

  it("states the reason and promises no notification control (none exists yet: the kit switch is off)", () => {
    const mail = render(HARMLESS);
    expect(flat(mail.text)).toContain("because your coach publishes and updates your program");
    expect(flat(mail.text)).not.toMatch(MANAGE_CLAIM);
    expect(urlsIn(mail.html)).not.toContain(`${TEST_CTX.appUrl}/me`);
  });
});

describe("program-updated: one button, no tokens, no tracking", () => {
  const buttons = (html: string) => [...new Set(urlsIn(withoutLogo(html)))].filter((u) => u.startsWith(TEST_CTX.appUrl) && !u.startsWith(TEST_CTX.assetDir) && !u.endsWith("/me"));

  it("sends Open today when the first day is today, and See your week otherwise", () => {
    const today = render(SAMPLE("week-published"));
    expect(buttons(today.html)).toEqual([`${TEST_CTX.appUrl}/today`]);
    expect(today.text).toContain(`Open today: ${TEST_CTX.appUrl}/today`);
    for (const id of ["block-published", "week-edited"]) {
      const mail = render(SAMPLE(id));
      expect(buttons(mail.html), id).toEqual([`${TEST_CTX.appUrl}/today/program`]);
      expect(mail.text).toContain("See your week:");
    }
  });

  it("builds every address from the app origin, with no query, fragment or per-person part", () => {
    for (const s of template.samples) {
      for (const url of urlsIn(withoutLogo(render(s.data as ProgramUpdatedData).html))) {
        if (!url.startsWith(TEST_CTX.appUrl) || url.startsWith(TEST_CTX.assetDir)) continue;
        expect(url, url).toMatch(/^https:\/\/www\.sticksnboulders\.co\.uk\/(today|today\/program|me)$/);
      }
    }
  });

  it("has one optional picture slot: My program from the media set, captioned as an example, and nothing else loads but the fonts", () => {
    const caption = "Example from the app, with invented data.";
    for (const s of template.samples) {
      const data = s.data as ProgramUpdatedData;
      const full = render(data);
      const imgs = withoutLogo(full.html).match(/<img\b[^>]*>/gi) ?? [];
      expect(imgs, s.id).toHaveLength(1);
      expect(imgs[0]).toContain(`src="${TEST_CTX.assetDir}/app/app-my-program.png"`);
      expect(imgs[0]).toContain('alt="My program in Sticks N Boulders: the block laid out by week, with the current week open to show each day."');
      expect(visibleText(full.html)).toContain(caption);
      expect(full.text).not.toContain(caption);
      const bare = template.render(data, { ...TEST_CTX, appImages: false });
      expect(withoutLogo(bare.html)).not.toMatch(/<img\b/i);
      expect(bare.text).toBe(full.text);
      expect(flat(visibleText(bare.html))).toBe(flat(visibleText(full.html).replace(caption, "")));
    }
  });
});

describe("program-updated: every sample renders in both schemes", () => {
  it("declares light and dark and renders every sample", () => {
    expect(template.schemes).toEqual(["light", "dark"]);
    for (const s of template.samples) {
      const mail = render(s.data as ProgramUpdatedData);
      expect(mail.html).toContain("@media (prefers-color-scheme: dark)");
      expect(mail.text.length).toBeGreaterThan(100);
      for (const line of mail.text.split("\n")) expect(line.length, `${s.id}: ${line}`).toBeLessThanOrEqual(72);
    }
  });
});
