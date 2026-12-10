import { describe, expect, it } from "vitest";
import { HOSTILE, TEST_CTX, urlsIn } from "../kit/testing";
import { clipsReadyTemplate, type ClipsReadyData } from "./clips-ready";

const sample = (id: string) => clipsReadyTemplate.samples.find((s) => s.id === id)!.data as ClipsReadyData;
const render = (data: ClipsReadyData) => clipsReadyTemplate.render(data, TEST_CTX);
const tags = (html: string) => (html.match(/<\/?[a-z][a-z0-9]*/gi) ?? []).join(" ");
const FOUR = sample("four-clips");
const OVERFLOW = sample("overflow");
const entry = (i: number) => ({ exercise: `Lift ${i}`, setLabel: `Set ${i}, ${100 + i} kg x 1` });

describe("clips ready to review", () => {
  it("states its facts in the text part", () => {
    const one = render(sample("one-clip"));
    expect(one.subject).toBe("Sam has clips to review");
    expect(one.text).toContain("Sam sent a clip from Squat day");
    expect(one.text).toContain("Session finished 9 Dec 2026.");
    expect(one.text).toContain("Back squat\nSet 3, 180 kg x 1");
    expect(one.text).toContain("Review clips: https://www.sticksnboulders.co.uk/coach/review");
    const four = render(FOUR);
    expect(four.text).toContain("Alex sent 4 clips from Bench and accessories");
    expect(four.text).toContain("Bench press: Set 4, 112.5 kg x 3");
    expect(four.text).toContain("Cable row: Set 3, 60 kg x 12");
    expect(four.text).not.toContain("more");
  });

  it("collapses the rest to 'and N more' when there are more clips than entries", () => {
    const mail = render(OVERFLOW);
    expect(mail.text).toContain("Jordan sent 12 clips from Squat day");
    expect(mail.text).toContain("Leg press: Set 2, 260 kg x 10");
    expect(mail.text).toContain("and 4 more");
    expect(mail.html).toContain("and 4 more");
  });

  it("shows at most eight entries even when handed more, and counts the rest", () => {
    const mail = render({ ...OVERFLOW, clipCount: 11, clips: Array.from({ length: 11 }, (_, i) => entry(i + 1)) });
    expect(mail.text).toContain("Lift 8:");
    expect(mail.text).not.toContain("Lift 9");
    expect(mail.text).toContain("and 3 more");
    // A count below the entries is a caller slip: the entries win, and nothing is hidden or invented.
    const short = render({ ...FOUR, clipCount: 2 });
    expect(short.text).toContain("sent 4 clips");
    expect(short.text).not.toContain("more");
  });

  it("is one email for one batch: one poster, one review link, whatever the count", () => {
    for (const d of [sample("one-clip"), FOUR, OVERFLOW]) {
      const { html } = render(d);
      expect(html.match(/<a href="https:\/\/www\.sticksnboulders\.co\.uk\/coach\/review"/g)?.length).toBeGreaterThanOrEqual(2);
      expect(urlsIn(html).filter((u) => u.includes("/coach/") && u !== "https://www.sticksnboulders.co.uk/coach/review")).toEqual([]);
      expect(html.match(/app-clip-poster\.png/g)).toHaveLength(2); // `background` attribute and the style's url()
    }
  });

  it("uses the generic poster from the shared asset directory, the same address for everyone", () => {
    const urls = urlsIn(render(FOUR).html).filter((u) => u.includes("poster"));
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(u).toBe("https://www.sticksnboulders.co.uk/email/app/app-clip-poster.png");
  });

  it("keeps hostile names inert and the structure the same as for harmless ones", () => {
    const hostile = render({
      ...FOUR,
      athleteName: HOSTILE,
      sessionName: HOSTILE,
      clips: FOUR.clips.map((c) => ({ exercise: HOSTILE, setLabel: HOSTILE })),
    });
    expect(tags(hostile.html)).toBe(tags(render(FOUR).html));
    expect(hostile.html).not.toMatch(/<script|<img src=x|onerror=alert\(2\)>/i);
    expect(hostile.subject).not.toMatch(/[\r\n<>]/);
    expect(hostile.subject).not.toContain("Bcc");
  });

  it("puts only fixed words and a first name in the subject and preheader", () => {
    for (const s of clipsReadyTemplate.samples) {
      const d = s.data as ClipsReadyData;
      for (const line of [render(d).subject, clipsReadyTemplate.preheader(d)]) {
        expect(line, s.id).not.toContain(d.sessionName);
        expect(line, s.id).not.toMatch(/\d/);
        for (const c of d.clips) expect(line, s.id).not.toContain(c.exercise);
      }
    }
    expect(clipsReadyTemplate.preheader(FOUR)).toBe("Alex has clips from a recent session waiting in your review queue.");
  });

  it("refuses an empty batch: nothing should be sent for it", () => {
    expect(() => render({ ...FOUR, clipCount: 0, clips: [] })).toThrow(/at least one clip/);
    expect(() => render({ ...FOUR, clips: [] })).toThrow(/at least one clip/);
  });

  it("falls back for an empty name and session name", () => {
    const mail = render({ ...FOUR, athleteName: "", sessionName: "   " });
    expect(mail.subject).toBe("An athlete has clips to review");
    expect(mail.text).toContain("An athlete sent 4 clips from a session");
  });

  it("has no field for a note or free text", () => {
    // @ts-expect-error the input type carries names and numbers only
    const withNotes: ClipsReadyData = { ...FOUR, notes: "Felt rough, knee twinge" };
    expect(render(withNotes).html).not.toContain("knee");
    expect(Object.keys(FOUR).sort()).toEqual(["athleteName", "clipCount", "clips", "finishedAt", "sessionName"]);
  });

  it("carries no pixel, script or per-recipient address", () => {
    for (const s of clipsReadyTemplate.samples) {
      const { html } = render(s.data as ClipsReadyData);
      expect(html).not.toMatch(/<script|width="1"|height="1"|\btrack/i);
      for (const url of urlsIn(html)) expect(url).not.toMatch(/[?#]/);
    }
  });
});
