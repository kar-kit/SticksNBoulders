import { describe, expect, it } from "vitest";
import { HOSTILE, TEST_CTX, urlsIn, visibleText } from "../kit/testing";
import { workoutCompletedTemplate, type WorkoutCompletedData } from "./workout-completed";

const sample = (id: string) => workoutCompletedTemplate.samples.find((s) => s.id === id)!.data as WorkoutCompletedData;
const render = (data: WorkoutCompletedData) => workoutCompletedTemplate.render(data, TEST_CTX);
const tags = (html: string) => (html.match(/<\/?[a-z][a-z0-9]*/gi) ?? []).join(" ");
const BIG = sample("big-session");

describe("workout completed", () => {
  it("states its facts in the text part", () => {
    const { text, subject } = render(BIG);
    expect(subject).toBe("Sam finished a session");
    expect(text).toContain("Sam finished a session");
    expect(text).toContain("Finished 9 Dec 2026, 18:57 UK time.");
    expect(text).toContain("Time: 1 h 18 min");
    expect(text).toContain("Sets: 24");
    expect(text).toContain("Tonnage: 9,460 kg");
    expect(text).toContain("PR: Squat, 180 kg x 1 (Estimated max)");
    expect(text).toContain("PR: Bench press, 112.5 kg x 4 (Rep record)");
    expect(text).toContain("PR: Romanian deadlift, 140 kg x 6 (Heaviest yet)");
    expect(text).toContain("Sam attached 3 clips to this session.");
    expect(text).toMatch(/Open athlete page:\s+https:\/\/www\.sticksnboulders\.co\.uk\/coach\/athletes\/fixture-athlete-1\n/);
  });

  it("links to the athlete's page with the same plain address for every coach: no query, no fragment, no token", () => {
    const hrefs = [...new Set(urlsIn(render(BIG).html).filter((u) => u.includes("/coach/")))]; // the button and the picture share one address
    expect(hrefs).toEqual(["https://www.sticksnboulders.co.uk/coach/athletes/fixture-athlete-1"]);
  });

  it("falls back to the roster rather than build a link from an id that is not an id", () => {
    const hrefs = [...new Set(urlsIn(render({ ...BIG, athleteId: `${HOSTILE}/../x` }).html).filter((u) => u.includes("/coach/")))];
    expect(hrefs).toEqual(["https://www.sticksnboulders.co.uk/coach/roster"]);
  });

  it("keeps hostile names inert and the structure the same as for harmless ones", () => {
    const harmless = render(BIG);
    const hostile = render({ ...BIG, athleteName: HOSTILE, prs: BIG.prs.map((p) => ({ ...p, lift: HOSTILE, result: HOSTILE })) });
    expect(tags(hostile.html)).toBe(tags(harmless.html));
    expect(hostile.html).not.toMatch(/<script|<img src=x|onerror=alert\(2\)>/i);
    expect(hostile.subject).not.toMatch(/[\r\n<>]/);
    expect(hostile.subject).not.toContain("Bcc");
  });

  it("puts only fixed words and a first name in the subject and preheader, never a record", () => {
    for (const s of workoutCompletedTemplate.samples) {
      const d = s.data as WorkoutCompletedData;
      const mail = render(d);
      const pre = workoutCompletedTemplate.preheader(d);
      for (const line of [mail.subject, pre]) {
        expect(line, s.id).not.toMatch(/\d/);
        expect(line, s.id).not.toMatch(/kg|PR\b|record|clip/i);
      }
    }
    expect(workoutCompletedTemplate.preheader(BIG)).toBe("Sam has finished a session. Sets, tonnage and time inside.");
    expect(render(sample("first-session")).subject).toBe("Jordan finished their first session");
  });

  it("never mentions clips when clipCount is null: page, text, subject, preheader, footer", () => {
    for (const d of [sample("clips-withheld"), sample("first-session"), { ...BIG, clipCount: null }, { ...BIG, clipCount: null, athleteName: HOSTILE }]) {
      const mail = render(d);
      expect(mail.html).not.toMatch(/clip|video|footage/i);
      expect(mail.text).not.toMatch(/clip|video|footage/i);
      expect(mail.subject).not.toMatch(/clip|video/i);
      expect(workoutCompletedTemplate.preheader(d)).not.toMatch(/clip|video/i);
    }
  });

  it("says nothing about clips for zero either: an absence is not news", () => {
    const mail = render(sample("ordinary"));
    expect(sample("ordinary").clipCount).toBe(0);
    expect(mail.html + mail.text).not.toMatch(/clip/i);
  });

  it("names the clip count when consent is held and there are clips, singular and plural", () => {
    expect(render({ ...BIG, clipCount: 1 }).text).toContain("Sam attached 1 clip to this session.");
    expect(visibleText(render(BIG).html)).toContain("Sam attached 3 clips to this session.");
  });

  it("shows at most five records, and none for a first session", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ lift: `Lift ${i + 1}`, result: `${100 + i} kg x 1`, kind: "weight" as const }));
    const five = render({ ...BIG, prs: many });
    expect(five.text.match(/^PR: /gm)).toHaveLength(5);
    expect(five.text).toContain("5 new personal records in this session.");
    expect(five.text).not.toContain("Lift 6");
    const first = render({ ...sample("first-session"), prs: many });
    expect(first.text).not.toContain("PR:");
    expect(first.text).toContain("This is their first session in the app.");
  });

  it("leaves the record section out when there are none, and says 'record' for one", () => {
    expect(render(sample("ordinary")).text).not.toMatch(/personal record|PR:/);
    expect(render(sample("clips-withheld")).text).toContain("1 new personal record in this session.");
  });

  it("formats durations and weights, and survives numbers that are not", () => {
    expect(render({ ...BIG, durationMin: 45 }).text).toContain("Time: 45 min");
    expect(render({ ...BIG, durationMin: 120 }).text).toContain("Time: 2 h\n");
    expect(render({ ...BIG, durationMin: Number.NaN, tonnageKg: -5, setCount: Number.POSITIVE_INFINITY }).text).toContain("Time: 0 min");
    expect(render({ ...BIG, tonnageKg: 12345.6 }).text).toContain("Tonnage: 12,346 kg");
  });

  it("falls back for an empty name", () => {
    const mail = render({ ...BIG, athleteName: "  " });
    expect(mail.subject).toBe("An athlete finished a session");
    expect(mail.text).toContain("An athlete finished a session");
  });

  it("has no field for a note or free text", () => {
    // @ts-expect-error the input type carries names and numbers only
    const withNotes: WorkoutCompletedData = { ...BIG, notes: "Felt rough, knee twinge" };
    const mail = render(withNotes);
    expect(mail.html + mail.text).not.toContain("knee");
    expect(Object.keys(BIG).sort()).toEqual(["athleteId", "athleteName", "clipCount", "durationMin", "finishedAt", "firstSession", "prs", "setCount", "tonnageKg"]);
  });

  // Mackey 3: sessions.name is typed by the athlete and is not gated, so a name like "Rehab, knee flare up"
  // would reach a third-party log. The input has no field for it, and a stray one is never rendered.
  it("has no session name anywhere: not in the input type, the headline, the text, the subject or the preheader", () => {
    // @ts-expect-error sessionName is not part of the input
    const stray: WorkoutCompletedData = { ...BIG, sessionName: "Rehab, knee flare up" };
    const mail = render(stray);
    for (const where of [mail.html, mail.text, mail.subject, workoutCompletedTemplate.preheader(stray)]) expect(where).not.toMatch(/rehab|knee|squat day/i);
    for (const s of workoutCompletedTemplate.samples) expect(Object.keys(s.data as object)).not.toContain("sessionName");
    expect(visibleText(mail.html)).toContain("Sam finished a session");
    expect(mail.text).toContain("Finished 9 Dec 2026, 18:57 UK time.");
  });

  it("carries no pixel, script or per-recipient address", () => {
    for (const s of workoutCompletedTemplate.samples) {
      const { html } = render(s.data as WorkoutCompletedData);
      expect(html).not.toMatch(/<script|width="1"|height="1"|\btrack/i);
      for (const url of urlsIn(html)) expect(url).not.toMatch(/[?#]/);
    }
  });
});

describe("workout completed: the app picture", () => {
  const CAPTION = "Example from the app, with invented data.";
  const sample = (id: string) => workoutCompletedTemplate.samples.find((s) => s.id === id)!.data as WorkoutCompletedData;
  const imgs = (html: string) => html.match(/<img\b[^>]*>/gi) ?? [];

  it("shows the PR card under the record list, only when the email lists records", () => {
    const big = render(sample("big-session"));
    const found = imgs(big.html);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`src="${TEST_CTX.assetDir}/app/app-pr-celebration.png"`);
    expect(found[0]).toContain('alt="A personal record card in gold: the lift, the weight and the set it came from."');
    const text = visibleText(big.html);
    expect(text.indexOf("Romanian deadlift")).toBeLessThan(text.indexOf(CAPTION));
    expect(text).toContain(CAPTION);
    for (const id of ["ordinary", "clips-withheld", "first-session"]) {
      const d = sample(id);
      const mail = render(d);
      // clips-withheld has one record, so it has the picture; ordinary and first session have none.
      expect(imgs(mail.html).length, id).toBe(d.prs.length > 0 && !d.firstSession ? 1 : 0);
    }
  });

  it("links the picture to the athlete page, like the button, and carries no token", () => {
    const html = render(sample("big-session")).html;
    const page = `${TEST_CTX.appUrl}/coach/athletes/fixture-athlete-1`;
    expect(urlsIn(html).filter((u) => u === page).length).toBeGreaterThanOrEqual(2);
    for (const u of urlsIn(html)) expect(u).not.toMatch(/[?#]/);
  });

  it("is whole without it: same plain text, same words, and it never says anything about clips differently", () => {
    for (const s of workoutCompletedTemplate.samples) {
      const full = workoutCompletedTemplate.render(s.data, TEST_CTX);
      const bare = workoutCompletedTemplate.render(s.data, { ...TEST_CTX, appImages: false });
      expect(imgs(bare.html), s.id).toHaveLength(0);
      expect(bare.text, s.id).toBe(full.text);
      expect(full.text).not.toContain(CAPTION);
      expect(visibleText(full.html).replace(CAPTION, "").replace(/\s+/g, " ")).toBe(visibleText(bare.html).replace(/\s+/g, " "));
    }
  });
});
