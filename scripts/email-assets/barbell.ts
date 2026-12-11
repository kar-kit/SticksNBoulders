/**
 * How a loaded barbell is drawn, in one place, so every barbell in the email assets
 * agrees and can be tested.
 *
 * A correctly loaded bar has its LARGEST plate on the inside, against the sleeve's
 * shoulder, and the plates step DOWN in size going outwards to the end of the bar
 * (think 25, 20, 15, 10), mirrored on both sides, with the collar outermost, holding
 * the stack on. Loading goes the same way: the biggest plate goes on first.
 *
 * Used by: the athlete-welcome band (motion-scene.ts), the clip poster frame
 * (capture-app.mts) and the dashboard's poster fixture (build-fixture-poster.mts).
 * Pure: numbers in, rectangles out.
 */

/** One plate's size as a fraction of the largest. Listed inside to outside. */
export interface PlateStep {
  w: number;
  h: number;
}

/** Biggest first. Heights strictly decrease and widths never grow going outwards (barbell.test.ts holds it). */
export const PLATE_STEPS: readonly PlateStep[] = [
  { w: 1, h: 1 },
  { w: 0.72, h: 0.8 },
  { w: 0.58, h: 0.6 },
  { w: 0.46, h: 0.42 },
];

export interface LoadedSideOptions {
  /** x of the sleeve's shoulder: where the inside plate sits against the bar's thick part. */
  shoulder: number;
  /** -1 for the left side of the picture (plates stack towards smaller x), 1 for the right. */
  dir: 1 | -1;
  /** y of the bar's centre line. */
  cy: number;
  /** Width of the largest plate. */
  plateWidth: number;
  /** Height of the largest plate. */
  maxHeight: number;
  steps?: readonly PlateStep[];
  /** Space between plates. */
  gap?: number;
  collarWidth?: number;
  /** Collar height. Defaults to a fifth of the largest plate. */
  collarHeight?: number;
}

export interface PlateRect {
  /** 0 is the inside plate (the largest, loaded first); higher is further out. */
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LoadedSide {
  /** Inside to outside. */
  plates: PlateRect[];
  /** The collar, outside the last plate. */
  collar: { x: number; y: number; width: number; height: number };
  /** x of the outer edge of the collar: how far out the load reaches. */
  reach: number;
}

export function loadedSide(options: LoadedSideOptions): LoadedSide {
  const { shoulder, dir, cy, plateWidth, maxHeight } = options;
  const steps = options.steps ?? PLATE_STEPS;
  const gap = options.gap ?? 2;
  const collarWidth = options.collarWidth ?? Math.max(4, plateWidth * 0.3);
  const collarHeight = options.collarHeight ?? maxHeight * 0.2;
  // `edge` is the outer edge of what is loaded so far, as a distance out from the shoulder.
  let edge = 0;
  const plates = steps.map((step, index): PlateRect => {
    const width = plateWidth * step.w;
    const height = maxHeight * step.h;
    const inner = edge;
    edge += width + gap;
    const x = dir === 1 ? shoulder + inner : shoulder - inner - width;
    return { index, x, y: cy - height / 2, width, height };
  });
  const collarInner = edge;
  const collarX = dir === 1 ? shoulder + collarInner : shoulder - collarInner - collarWidth;
  return {
    plates,
    collar: { x: collarX, y: cy - collarHeight / 2, width: collarWidth, height: collarHeight },
    reach: dir === 1 ? shoulder + collarInner + collarWidth : shoulder - collarInner - collarWidth,
  };
}
