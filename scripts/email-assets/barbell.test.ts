import { describe, expect, it } from "vitest";
import { PLATE_STEPS, loadedSide } from "./barbell";
import { BAND_WIDTH, motionFrames, motionSceneSvg } from "./motion-scene";

describe("a loaded barbell", () => {
  it("steps the plates down in size going outwards: heights strictly fall, widths never grow", () => {
    for (let i = 1; i < PLATE_STEPS.length; i++) {
      expect(PLATE_STEPS[i].h).toBeLessThan(PLATE_STEPS[i - 1].h);
      expect(PLATE_STEPS[i].w).toBeLessThanOrEqual(PLATE_STEPS[i - 1].w);
    }
  });

  it.each([-1, 1] as const)("side %i: the largest plate is against the shoulder, each next one is smaller and further out, the collar is outermost", (dir) => {
    const shoulder = 300;
    const load = loadedSide({ shoulder, dir, cy: 100, plateWidth: 26, maxHeight: 150, gap: 2.5, collarWidth: 8 });
    const out = (r: { x: number; width: number }) => (dir === 1 ? r.x - shoulder : shoulder - (r.x + r.width)); // distance of a rectangle's inner edge from the shoulder
    expect(out(load.plates[0])).toBe(0);
    for (let i = 1; i < load.plates.length; i++) {
      expect(load.plates[i].height, `plate ${i} smaller than ${i - 1}`).toBeLessThan(load.plates[i - 1].height);
      expect(out(load.plates[i]), `plate ${i} further out than ${i - 1}`).toBeGreaterThan(out(load.plates[i - 1]) + load.plates[i - 1].width - 1e-9);
    }
    const last = load.plates[load.plates.length - 1];
    expect(out(load.collar), "collar outside the outermost plate").toBeGreaterThanOrEqual(out(last) + last.width);
    // Centred on the bar.
    for (const r of load.plates) expect(r.y + r.height / 2).toBeCloseTo(100);
  });

  it("is mirrored: the two sides are reflections of each other", () => {
    const left = loadedSide({ shoulder: 100, dir: -1, cy: 0, plateWidth: 20, maxHeight: 100 });
    const right = loadedSide({ shoulder: 400, dir: 1, cy: 0, plateWidth: 20, maxHeight: 100 });
    const mirror = (x: number, width: number) => 500 - (x + width); // reflect about x = 250
    left.plates.forEach((l, i) => {
      expect(right.plates[i].x).toBeCloseTo(mirror(l.x, l.width));
      expect(right.plates[i].height).toBe(l.height);
    });
  });
});

describe("the athlete-welcome barbell, in every frame", () => {
  interface Plate {
    k: number;
    side: string;
    x: number;
    height: number;
    slide: number;
    opacity: number;
  }
  const platesIn = (svg: string): Plate[] =>
    [...svg.matchAll(/<g data-plate="(\d+)" data-side="(left|right)" transform="translate\(([-\d.]+) 0\)"(?: opacity="([\d.]+)")?>(<rect x="([-\d.]+)" y="[-\d.]+" width="[-\d.]+" height="([-\d.]+)")/g)].map((m) => ({
      k: Number(m[1]),
      side: m[2],
      slide: Number(m[3]),
      opacity: m[4] === undefined ? 1 : Number(m[4]),
      x: Number(m[6]),
      height: Number(m[7]),
    }));

  it("the finished frame has the biggest plate nearest the centre and each next one smaller, further out, on both sides", () => {
    const plates = platesIn(motionSceneSvg("athlete-welcome", 1));
    expect(plates).toHaveLength(PLATE_STEPS.length * 2);
    const centre = BAND_WIDTH / 2;
    for (const side of ["left", "right"]) {
      const row = plates.filter((p) => p.side === side).sort((a, b) => a.k - b.k);
      expect(row.map((p) => p.slide)).toEqual(row.map(() => 0)); // all in place
      for (let i = 1; i < row.length; i++) {
        expect(row[i].height, `${side} plate ${i}`).toBeLessThan(row[i - 1].height);
        expect(Math.abs(row[i].x - centre), `${side} plate ${i} further out`).toBeGreaterThan(Math.abs(row[i - 1].x - centre));
      }
    }
  });

  it("loads biggest first in every frame: a plate is never further on than one that goes inside it, and the collars come last", () => {
    for (const { progress } of motionFrames()) {
      const svg = motionSceneSvg("athlete-welcome", progress);
      const plates = platesIn(svg);
      for (const side of ["left", "right"]) {
        const row = plates.filter((p) => p.side === side).sort((a, b) => a.k - b.k);
        for (let i = 1; i < row.length; i++) {
          // The slide shrinks as a plate arrives: an outer plate has travelled no further than the one inside it.
          expect(Math.abs(row[i].slide), `p=${progress.toFixed(2)} ${side} plate ${i}`).toBeGreaterThanOrEqual(Math.abs(row[i - 1].slide) - 1e-9);
        }
      }
      // A collar shows only when the whole stack is on.
      const collars = [...svg.matchAll(/data-collar="(left|right)"/g)];
      const collarHeights = [...svg.matchAll(/<rect [^>]*height="([\d.]+)"[^>]* data-collar/g)].map((m) => Number(m[1]));
      if (collarHeights.some((h) => h > 0.5)) expect(plates.every((p) => p.slide === 0), `p=${progress.toFixed(2)} collar before the stack`).toBe(true);
      expect(collars.length).toBe(2);
    }
  });
});
