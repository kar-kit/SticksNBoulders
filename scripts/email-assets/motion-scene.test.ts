import { describe, expect, it } from "vitest";
import { BAND_HEIGHT, BAND_WIDTH, MOTION_LOOPS, MOTION_NAMES, motionFrames, motionSceneHtml, motionSceneSvg } from "./motion-scene";
import { MOTION_META } from "./motion-assets";

describe("the motion scenes", () => {
  it("has a scene and an alt text for every band", () => {
    expect(Object.keys(MOTION_META).sort()).toEqual([...MOTION_NAMES].sort());
    for (const name of MOTION_NAMES) expect(MOTION_META[name].alt.length).toBeGreaterThan(10);
  });

  it.each(MOTION_NAMES)("%s: draws at every progress without a bad number, at the band's size", (name) => {
    for (let i = 0; i <= 20; i++) {
      const svg = motionSceneSvg(name, i / 20);
      expect(svg).not.toMatch(/NaN|undefined|Infinity/);
      expect(svg).toContain(`width="${BAND_WIDTH}" height="${BAND_HEIGHT}"`);
    }
    expect(motionSceneHtml(name, 1)).toContain("<svg");
  });

  it.each(MOTION_NAMES)("%s: carries no text, so no figure and nothing that can disagree with the live words beside it", (name) => {
    for (let i = 0; i <= 10; i++) {
      const svg = motionSceneSvg(name, i / 10);
      expect(svg).not.toMatch(/<text\b|<tspan\b|font-family|<image\b/);
    }
  });

  it.each(MOTION_NAMES)("%s: is a pure function of progress, the finished scene is built up (not an empty first beat) and moves along the way", (name) => {
    expect(motionSceneSvg(name, 0.5)).toBe(motionSceneSvg(name, 0.5));
    expect(motionSceneSvg(name, 1)).not.toBe(motionSceneSvg(name, 0.15));
    // Frame 0 is the finished scene: it has to be a real composition, not a backdrop with a few shapes.
    const shapes = (motionSceneSvg(name, 1).match(/<(rect|circle|polygon|path|polyline)\b/g) ?? []).length;
    expect(shapes).toBeGreaterThanOrEqual(14);
  });

  it("starts and ends on the finished scene, holds both, and loops a finite number of times", () => {
    const frames = motionFrames();
    expect(frames[0]).toEqual({ progress: 1, delayCs: 150 });
    expect(frames[frames.length - 1].progress).toBe(1);
    expect(frames[frames.length - 1].delayCs).toBeGreaterThanOrEqual(150);
    for (const f of frames.slice(1, -1)) expect(f.progress).toBeLessThan(1);
    expect(frames.length).toBeLessThanOrEqual(40);
    expect(MOTION_LOOPS).toBeGreaterThan(0);
    expect(MOTION_LOOPS).toBeLessThanOrEqual(3);
  });
});
