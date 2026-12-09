import { SCENE_HEIGHT, SCENE_WIDTH, heroFrames, heroSceneHtml, lineAt, valueAtWeek } from "./hero-scene";

const URLS = { archivoUrl: "file:///a.woff2", plexMonoUrl: "file:///p.woff2", markUrl: "file:///m.png" };

describe("hero frame plan", () => {
  it("starts on the finished scene, because Outlook for Windows shows only the first frame", () => {
    const frames = heroFrames();
    expect(frames[0].progress).toBe(1);
    expect(frames.at(-1)?.progress).toBe(1);
  });

  it("redraws from nothing in between, in rising steps, so the loop replays the climb", () => {
    const middle = heroFrames().slice(1, -1).map((f) => f.progress);
    expect(middle[0]).toBe(0);
    for (let i = 1; i < middle.length; i++) expect(middle[i]).toBeGreaterThan(middle[i - 1]);
    expect(middle.at(-1)).toBeLessThan(1);
  });

  it("holds the finished scene for over a second at each end and moves briskly between", () => {
    const frames = heroFrames();
    expect(frames[0].delayCs).toBeGreaterThanOrEqual(100);
    expect(frames.at(-1)?.delayCs).toBeGreaterThanOrEqual(100);
    for (const f of frames.slice(1, -1)) expect(f.delayCs).toBeLessThanOrEqual(10);
    // Whole loop under five seconds: long enough to read, short enough not to nag.
    expect(frames.reduce((s, f) => s + f.delayCs, 0)).toBeLessThan(500);
  });
});

describe("hero line", () => {
  it("draws nothing at zero and the whole line at one", () => {
    expect(lineAt(0).tip[0]).toBeCloseTo(30, 5);
    expect(lineAt(0).week).toBe(0);
    expect(lineAt(1).tip[0]).toBeCloseTo(500, 5);
    expect(lineAt(1).week).toBe(11);
  });

  it("counts the e1RM up to its personal record", () => {
    expect(valueAtWeek(0)).toBe(204);
    expect(valueAtWeek(11)).toBe(233);
    let last = 0;
    for (let w = 0; w <= 11; w += 0.5) {
      const v = valueAtWeek(w);
      expect(v).toBeGreaterThanOrEqual(w === 5 ? 211 : last - 1);
      last = v;
    }
  });
});

describe("hero scene", () => {
  it("is exactly the size the email's img tag declares", () => {
    const html = heroSceneHtml({ progress: 1, ...URLS });
    expect(html).toContain(`width="${SCENE_WIDTH}" height="${SCENE_HEIGHT}"`);
    expect(SCENE_WIDTH / SCENE_HEIGHT).toBeCloseTo(600 / 260, 5);
  });

  it("finished frame shows the record, the PR chip and the brand lettering", () => {
    const html = heroSceneHtml({ progress: 1, ...URLS });
    expect(html).toContain(">233<");
    expect(html).toContain(">PR<");
    expect(html).toContain("Sticks N Boulders");
    expect(html).toContain("FOUNDING COACH ACCESS");
    expect(html).toContain("font-family:'Archivo'");
    expect(html).toContain("#bc8c5e");
    expect(html).toContain("#1d1c22");
  });

  it("an unfinished frame has no PR chip yet, and is deterministic", () => {
    const a = heroSceneHtml({ progress: 0.4, ...URLS });
    expect(a).not.toContain(">PR<");
    expect(a).toBe(heroSceneHtml({ progress: 0.4, ...URLS }));
  });

  it("fetches nothing but the three files it is given", () => {
    const html = heroSceneHtml({ progress: 0.5, ...URLS });
    const urls = [...html.matchAll(/(?:url\('|xlink:href=")([^'"]+)/g)].map((m) => m[1]);
    expect(urls.sort()).toEqual(["file:///a.woff2", "file:///m.png", "file:///p.woff2"]);
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
  });
});
