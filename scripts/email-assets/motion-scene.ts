/**
 * The animated header band for each kit email, drawn as SVG at a given progress.
 *
 * Same pipeline and look as hero-scene.ts (the early-access hero): brand tokens as
 * hex, plain SVG so a headless browser can render it frame by frame, and
 * build-motion.mts stitches the frames into public/email/motion/<name>.gif.
 *
 * Rules every scene follows (docs/email-kit.md, "Motion"):
 *   - No text at all. Nothing in a band can state a figure, a name or a result,
 *     so nothing can contradict the live words under it. Shapes stand in for data.
 *   - Generic: the same picture for every recipient of that template.
 *   - Progress 1 is the finished scene, and frame 0 of the GIF is progress 1.
 *     Outlook for Windows shows only frame 0, so the still a reader sees is a
 *     complete, good-looking design, not an empty first beat.
 *   - A band is a function of progress and nothing else: no clock, no randomness.
 *
 * Pure: no I/O. The build script owns the browser.
 */
import { PLATE_STEPS, loadedSide } from "./barbell";
import { TOKENS } from "./hero-scene";

/** CSS pixels. The email displays the band at exactly this width, inside the card's 36px padding. */
export const BAND_WIDTH = 528;
export const BAND_HEIGHT = 176;

export const MOTION_NAMES = [
  "athlete-welcome",
  "coach-athlete-joined",
  "program-updated",
  "weekly-summary",
  "workout-completed",
  "clips-ready",
  "coach-commented",
  "athlete-replied",
] as const;
export type MotionName = (typeof MOTION_NAMES)[number];

export interface MotionFrame {
  /** 0 to 1. 1 is the finished scene. */
  progress: number;
  /** In hundredths of a second, the unit GIF uses. */
  delayCs: number;
}

/** How many extra times the GIF repeats after its first play, then it rests on the last frame. */
export const MOTION_LOOPS = 2;

/**
 * Frame 0 is the finished scene (held 1.5 s: Outlook for Windows shows only it, and it
 * starts the loop for everyone else). Then the scene builds from nothing in `steps` frames
 * and lands on the finished scene again, held 2.5 s. The first and last frames are the
 * same picture, so the join is seamless and the GIF rests on the strong frame.
 */
export function motionFrames(steps = 26): MotionFrame[] {
  const frames: MotionFrame[] = [{ progress: 1, delayCs: 150 }];
  for (let i = 0; i < steps; i++) frames.push({ progress: (i / steps) * 0.985, delayCs: 6 });
  frames.push({ progress: 1, delayCs: 250 });
  return frames;
}

// --- Small helpers ---------------------------------------------------------

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
/** Progress of `p` through the window [a, b], clamped to 0 to 1. */
const seg = (p: number, a: number, b: number) => clamp((p - a) / (b - a));
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
/** Overshoots 1 then settles: for a pop. */
const easeBack = (t: number) => {
  const c1 = 1.9;
  const c3 = c1 + 1;
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
};
const n = (v: number) => (Math.round(v * 10) / 10).toString();

const C = {
  ...TOKENS,
  steel: "#8c8b91",
  steelLight: "#c3c2c7",
  steelDark: "#55545a",
  copperLight: "#d9a878",
  copperDark: "#8a5a2b",
  track: "#34323a",
  ghost: "#44424b",
};

const rect = (x: number, y: number, w: number, h: number, fill: string, rx = 0, extra = "") =>
  `<rect x="${n(x)}" y="${n(y)}" width="${n(Math.max(0, w))}" height="${n(Math.max(0, h))}" rx="${n(rx)}" fill="${fill}"${extra}/>`;
const circle = (cx: number, cy: number, r: number, fill: string, extra = "") =>
  `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(Math.max(0, r))}" fill="${fill}"${extra}/>`;
const group = (inner: string, transform: string, opacity = 1) => `<g transform="${transform}"${opacity < 1 ? ` opacity="${opacity.toFixed(2)}"` : ""}>${inner}</g>`;

/** The backdrop every band shares: the hero's dark ground and corner facets. */
function backdrop(): string {
  const w = BAND_WIDTH;
  const h = BAND_HEIGHT;
  return [
    rect(0, 0, w, h, C.background),
    `<polygon points="0,0 200,0 0,90" fill="#211f26"/>`,
    `<polygon points="${w},0 360,0 ${w},118" fill="#211f26"/>`,
    `<polygon points="${w},${h} 300,${h} ${w},140" fill="#1a191f"/>`,
    `<polygon points="0,${h} 0,150 120,${h}" fill="#1a191f"/>`,
  ].join("");
}

// --- The eight scenes ------------------------------------------------------

/** A plate of the barbell: a rounded slab with a lighter facet on its upper half. */
function plate(x: number, w: number, h: number, base: string, light: string): string {
  const y = BAND_HEIGHT / 2 - h / 2;
  return [
    rect(x, y, w, h, base, 3),
    `<polygon points="${n(x + 1)},${n(y + 3)} ${n(x + w - 1)},${n(y + 3)} ${n(x + w - 1)},${n(y + h * 0.45)} ${n(x + 1)},${n(y + h * 0.7)}" fill="${light}" opacity="0.55"/>`,
  ].join("");
}

/** Colours of the plates, inside to outside: the same order as PLATE_STEPS in barbell.ts. */
const PLATE_COLOURS = [
  { base: C.accentLine, light: C.copperLight },
  { base: C.steel, light: C.steelLight },
  { base: C.accentFill, light: C.copperLight },
  { base: C.steelDark, light: C.steelLight },
];

/** Where the sleeve's shoulder is on each side: the inside plate sits against it. */
const SHOULDER_INSET = 178;

/**
 * athlete-welcome: plates slide onto both ends of a barbell, biggest first. The largest sits on the
 * inside, against the sleeve's shoulder, and each next one is smaller and goes on outside it, then
 * the collars lock on the outside of the stack (barbell.ts has the rule; the scene test holds it).
 * The data-plate and data-side attributes are only there so that test can read the order back.
 */
function barbell(p: number): string {
  const cy = BAND_HEIGHT / 2;
  const W = BAND_WIDTH;
  const parts: string[] = [];
  const sleeveStart = 62;
  // Bar and sleeves.
  parts.push(rect(12, cy - 4, W - 24, 8, C.steelDark, 4));
  parts.push(rect(12, cy - 4, W - 24, 3, C.steelLight, 1.5, ' opacity="0.7"'));
  parts.push(rect(sleeveStart, cy - 7, SHOULDER_INSET - sleeveStart + 6, 14, C.steel, 3));
  parts.push(rect(W - SHOULDER_INSET - 6, cy - 7, SHOULDER_INSET - sleeveStart + 6, 14, C.steel, 3));
  parts.push(rect(W / 2 - 44, cy - 6, 88, 12, C.steelLight, 3, ' opacity="0.8"'));
  const sides = [
    { dir: -1 as const, name: "left", shoulder: SHOULDER_INSET },
    { dir: 1 as const, name: "right", shoulder: W - SHOULDER_INSET },
  ].map((s) => ({ ...s, load: loadedSide({ shoulder: s.shoulder, dir: s.dir, cy, plateWidth: 26, maxHeight: 150, gap: 2.5, collarWidth: 8 }) }));
  // Plate 0, the largest and innermost, goes on first; each later plate is smaller and goes on outside it.
  PLATE_STEPS.forEach((_, k) => {
    const t = easeOut(seg(p, 0.04 + k * 0.17, 0.3 + k * 0.17));
    const slide = (1 - t) * 190;
    for (const side of sides) {
      const r = side.load.plates[k];
      const colour = PLATE_COLOURS[k];
      const inner = plate(r.x, r.width, r.height, colour.base, colour.light);
      parts.push(`<g data-plate="${k}" data-side="${side.name}" transform="translate(${n(side.dir * slide)} 0)"${t < 0.999 ? ` opacity="${clamp(t * 3).toFixed(2)}"` : ""}>${inner}</g>`);
    }
  });
  // The collars lock on last, outside the outermost plate.
  const lock = easeBack(seg(p, 0.86, 0.98));
  for (const side of sides) {
    const c = side.load.collar;
    parts.push(rect(c.x, cy - (c.height / 2) * lock, c.width, c.height * lock, C.pr, 3, ` data-collar="${side.name}"`));
  }
  return parts.join("");
}

/** A roster row: avatar, a name bar, a sub bar and a status chip. All shapes. */
function rosterRow(x: number, y: number, w: number, accent: boolean): string {
  return [
    rect(x, y, w, 40, C.surface, 8, ` stroke="${accent ? C.accentFill : C.border}" stroke-width="${accent ? 2 : 1}"`),
    circle(x + 24, y + 20, 12, accent ? C.accentFill : C.ghost),
    rect(x + 46, y + 12, 128, 7, accent ? C.foreground : C.muted2, 3.5, accent ? "" : ' opacity="0.7"'),
    rect(x + 46, y + 25, 76, 5, C.track, 2.5),
    accent ? "" : rect(x + w - 70, y + 14, 50, 12, C.track, 6),
  ].join("");
}

/** coach-athlete-joined: a new row slides into the top of a roster. */
function roster(p: number): string {
  const x = 24;
  const w = 480;
  const slot = easeOut(seg(p, 0.02, 0.5));
  const parts: string[] = [];
  parts.push(rosterRow(x, 72, w, false), rosterRow(x, 122, w, false));
  // A dashed slot waits, then the row fills it.
  parts.push(rect(x, 22, w, 40, "none", 8, ` stroke="${C.border}" stroke-width="1.5" stroke-dasharray="6 5" opacity="${n(1 - slot)}"`));
  parts.push(group(rosterRow(x, 22, w, true), `translate(${n((1 - slot) * 560)} 0)`));
  // A tick pops on the new row.
  const pop = easeBack(seg(p, 0.55, 0.78));
  parts.push(
    group(
      `${circle(0, 0, 13, C.accentFill)}<polyline points="-6,0 -1.8,4.6 6.4,-4.6" fill="none" stroke="${C.background}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`,
      `translate(${n(x + w - 36)} 42) scale(${n(Math.max(0.001, pop))})`,
    ),
  );
  return parts.join("");
}

/** program-updated: week tiles fill in a wave. Which tiles stay empty is a fixed pattern, not anyone's programme. */
function weekTiles(p: number): string {
  const cols = 12;
  const rows = 3;
  const size = 28;
  const gap = 8;
  const left = (BAND_WIDTH - (cols * size + (cols - 1) * gap)) / 2;
  const top = (BAND_HEIGHT - (rows * size + (rows - 1) * gap)) / 2;
  const fills = [C.accentFill, C.accentLine, C.copperLight];
  const parts: string[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = left + c * (size + gap);
      const y = top + r * (size + gap);
      const rest = (c * 7 + r * 5) % 4 === 0;
      parts.push(rect(x, y, size, size, "none", 6, ` stroke="${C.border}" stroke-width="1.5"`));
      if (rest) continue;
      const t = easeBack(seg(p, 0.04 + (c + r * 2) * 0.028, 0.26 + (c + r * 2) * 0.028));
      const s = Math.max(0.001, t);
      const cx = x + size / 2;
      const cy = y + size / 2;
      parts.push(group(rect(-size / 2, -size / 2, size, size, fills[(c + r) % 3], 6), `translate(${n(cx)} ${n(cy)}) scale(${n(s)})`));
    }
  }
  return parts.join("");
}

/** weekly-summary: seven bars grow from a baseline. The heights are decoration: no axis, no label, no number. */
function bars(p: number): string {
  const heights = [58, 88, 70, 104, 78, 116, 64];
  const bw = 34;
  const gap = 16;
  const left = (BAND_WIDTH - (heights.length * bw + (heights.length - 1) * gap)) / 2;
  const base = 142;
  const parts: string[] = [];
  for (const y of [base - 40, base - 80, base - 120]) parts.push(rect(left - 10, y, heights.length * (bw + gap) - gap + 20, 1, C.border, 0, ' opacity="0.6"'));
  heights.forEach((h, i) => {
    const t = easeOut(seg(p, 0.04 + i * 0.07, 0.4 + i * 0.07));
    const bh = h * t;
    const x = left + i * (bw + gap);
    parts.push(rect(x, base - bh, bw, bh, C.accentFill, 5));
    parts.push(rect(x, base - bh, bw, Math.min(bh, 7), C.copperLight, 5, ' opacity="0.55"'));
    parts.push(circle(x + bw / 2, base + 14, 3, C.ghost));
  });
  parts.push(rect(left - 10, base, heights.length * (bw + gap) - gap + 20, 2, C.border, 1));
  return parts.join("");
}

/** A ring that fills clockwise from the top. t is 0 to 1. */
function ring(cx: number, cy: number, r: number, t: number, colour: string): string {
  const c = 2 * Math.PI * r;
  const track = `<circle cx="${n(cx)}" cy="${n(cy)}" r="${r}" fill="none" stroke="${C.track}" stroke-width="7"/>`;
  if (t <= 0.001) return track;
  const arc = `<circle cx="${n(cx)}" cy="${n(cy)}" r="${r}" fill="none" stroke="${colour}" stroke-width="7" stroke-linecap="round" stroke-dasharray="${n(c * t)} ${n(c)}" transform="rotate(-90 ${n(cx)} ${n(cy)})"/>`;
  return track + arc;
}

/** workout-completed: three tiles whose rings fill, then a gold badge pops. No figures, and no "PR" claim: a session need not have one. */
function statTiles(p: number): string {
  const tw = 150;
  const gap = 17;
  const left = (BAND_WIDTH - (3 * tw + 2 * gap)) / 2;
  const top = 24;
  const th = 92;
  const parts: string[] = [];
  for (let i = 0; i < 3; i++) {
    const x = left + i * (tw + gap);
    const lift = easeOut(seg(p, i * 0.08, 0.2 + i * 0.08));
    const t = easeInOut(seg(p, 0.12 + i * 0.1, 0.62 + i * 0.1));
    const inner = [
      rect(x, top, tw, th, C.surface, 10, ` stroke="${C.border}" stroke-width="1"`),
      rect(x + 16, top + 16, 52, 6, C.muted2, 3, ' opacity="0.7"'),
      rect(x + 16, top + 30, 34, 5, C.track, 2.5),
      ring(x + tw - 44, top + th / 2 + 8, 22, t, C.accentFill),
    ].join("");
    parts.push(group(inner, `translate(0 ${n((1 - lift) * 14)})`, lift));
  }
  const pop = easeBack(seg(p, 0.74, 0.94));
  const badge = [
    circle(0, 0, 22, C.pr),
    circle(0, 0, 22, "none", ` stroke="${C.copperLight}" stroke-width="2" opacity="0.6"`),
    `<polyline points="-9,0 -3,6.5 10,-7" fill="none" stroke="${C.onPr}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`,
  ].join("");
  parts.push(group(badge, `translate(${BAND_WIDTH / 2} 128) scale(${n(Math.max(0.001, pop))})`));
  return parts.join("");
}

/** clips-ready: a clip card with a play button that pulses. */
function playPulse(p: number): string {
  const cx = BAND_WIDTH / 2;
  const cy = BAND_HEIGHT / 2;
  const parts: string[] = [];
  // Two cards behind: more than one clip.
  parts.push(rect(cx - 86, cy - 62, 200, 116, C.surface, 12, ` stroke="${C.border}" stroke-width="1" opacity="0.6"`));
  parts.push(rect(cx - 96, cy - 52, 200, 116, C.surface, 12, ` stroke="${C.border}" stroke-width="1" opacity="0.85"`));
  // The front card: an abstract bar on a rack, no footage of anyone.
  parts.push(rect(cx - 100, cy - 56, 200, 112, "#2e2c35", 12, ` stroke="${C.border}" stroke-width="1"`));
  parts.push(rect(cx - 78, cy - 2, 156, 4, C.steelDark, 2));
  parts.push(rect(cx - 74, cy - 14, 8, 28, C.accentLine, 2), rect(cx + 66, cy - 14, 8, 28, C.accentLine, 2));
  parts.push(rect(cx - 84, cy + 34, 4, 22, C.border, 1), rect(cx + 80, cy + 34, 4, 22, C.border, 1));
  // Pulse rings: two beats over the build, none at rest.
  if (p < 0.999) {
    for (let k = 0; k < 2; k++) {
      const t = seg(p, 0.04 + k * 0.46, 0.5 + k * 0.46);
      if (t <= 0 || t >= 1) continue;
      parts.push(circle(cx, cy, 24 + 30 * easeOut(t), "none", ` stroke="${C.accentFill}" stroke-width="3" opacity="${(0.55 * (1 - t)).toFixed(2)}"`));
    }
  }
  const beat = p >= 0.999 ? 1 : 1 + 0.08 * Math.sin(seg(p, 0.04, 0.96) * Math.PI * 4) ** 2;
  parts.push(group(`${circle(0, 0, 26, C.accentFill)}<polygon points="-8,-12 -8,12 13,0" fill="${C.background}"/>`, `translate(${n(cx)} ${n(cy)}) scale(${n(beat)})`));
  return group(parts.join(""), `translate(${cx} ${cy}) scale(1.22) translate(${-cx} ${-cy})`);
}

/** A speech bubble with a tail at its bottom-left (side "left") or bottom-right ("right"). */
function bubble(x: number, y: number, w: number, h: number, fill: string, stroke: string, side: "left" | "right"): string {
  const r = 14;
  const tail = side === "left" ? `M${n(x)} ${n(y + h - 6)} L${n(x - 8)} ${n(y + h)} L${n(x + 8)} ${n(y + h)} Z` : `M${n(x + w)} ${n(y + h - 6)} L${n(x + w + 8)} ${n(y + h)} L${n(x + w - 8)} ${n(y + h)} Z`;
  return `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="1"/><path d="${tail}" fill="${fill}"/>`;
}

/** Three typing dots that bounce in turn. `t` is 0 to 1 over the typing phase. */
function typingDots(cx: number, cy: number, t: number, colour: string): string {
  return [-12, 0, 12]
    .map((dx, i) => {
      const lift = Math.max(0, Math.sin((t * 3 - i * 0.18) * Math.PI * 2)) * 4;
      return circle(cx + dx, cy - lift, 3.2, colour);
    })
    .join("");
}

/** Placeholder text lines, revealed left to right one after another. */
function textLines(x: number, y: number, widths: number[], reveal: number, colour: string): string {
  return widths
    .map((w, i) => {
      const t = easeOut(seg(reveal, i / widths.length, (i + 1.2) / (widths.length + 0.2)));
      return rect(x, y + i * 16, w * t, 6, colour, 3);
    })
    .join("");
}

/** coach-commented: the coach's bubble types, grows, and fills with lines. */
function coachTyping(p: number): string {
  const parts: string[] = [];
  const bottom = 134;
  const left = 84;
  const grow = easeInOut(seg(p, 0.36, 0.56));
  const w = 76 + (320 - 76) * grow;
  const h = 40 + (92 - 40) * grow;
  parts.push(circle(48, bottom - 16, 18, C.accentFill), circle(48, bottom - 16, 18, "none", ` stroke="${C.copperLight}" stroke-width="1.5" opacity="0.5"`));
  parts.push(circle(48, bottom - 22, 6, C.background, ' opacity="0.55"'), rect(38, bottom - 12, 20, 9, C.background, 4.5, ' opacity="0.55"'));
  parts.push(bubble(left, bottom - h, w, h, C.surface, C.border, "left"));
  const typing = 1 - seg(p, 0.34, 0.42);
  if (typing > 0.01) parts.push(`<g opacity="${typing.toFixed(2)}">${typingDots(left + w / 2, bottom - h / 2, seg(p, 0, 0.4), C.muted2)}</g>`);
  parts.push(textLines(left + 22, bottom - h + 22, [250, 214, 132], seg(p, 0.5, 0.96), C.foreground));
  return group(parts.join(""), "translate(52 0)");
}

/** athlete-replied: the coach's message stands; the athlete's reply types underneath and fills in. */
function replyTyping(p: number): string {
  const parts: string[] = [];
  // The coach's earlier message, already there.
  parts.push(circle(48, 44, 16, C.accentFill, ' opacity="0.9"'));
  parts.push(bubble(80, 18, 236, 50, C.surface, C.border, "left"));
  parts.push(rect(100, 33, 170, 6, C.muted2, 3, ' opacity="0.7"'), rect(100, 47, 112, 6, C.muted2, 3, ' opacity="0.7"'));
  // The athlete's reply.
  const right = 448;
  const bottom = 158;
  const grow = easeInOut(seg(p, 0.36, 0.56));
  const w = 76 + (290 - 76) * grow;
  const h = 40 + (70 - 40) * grow;
  parts.push(circle(490, bottom - 14, 16, C.ghost), circle(490, bottom - 19, 5.5, C.background, ' opacity="0.55"'), rect(480, bottom - 10, 20, 8, C.background, 4, ' opacity="0.55"'));
  parts.push(bubble(right - w, bottom - h, w, h, "#3a2e24", C.accentLine, "right"));
  const typing = 1 - seg(p, 0.34, 0.42);
  if (typing > 0.01) parts.push(`<g opacity="${typing.toFixed(2)}">${typingDots(right - w / 2, bottom - h / 2, seg(p, 0, 0.4), C.copperLight)}</g>`);
  parts.push(textLines(right - w + 22, bottom - h + 20, [220, 150], seg(p, 0.5, 0.96), C.foreground));
  return parts.join("");
}

const SCENES: Record<MotionName, (p: number) => string> = {
  "athlete-welcome": barbell,
  "coach-athlete-joined": roster,
  "program-updated": weekTiles,
  "weekly-summary": bars,
  "workout-completed": statTiles,
  "clips-ready": playPulse,
  "coach-commented": coachTyping,
  "athlete-replied": replyTyping,
};

/** One band as an SVG string, at `progress` (0 to 1, 1 finished). */
export function motionSceneSvg(name: MotionName, progress: number): string {
  const p = clamp(progress);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${BAND_WIDTH}" height="${BAND_HEIGHT}" viewBox="0 0 ${BAND_WIDTH} ${BAND_HEIGHT}">${backdrop()}${SCENES[name](p)}</svg>`;
}

/** The band as a page sized exactly BAND_WIDTH x BAND_HEIGHT, for the headless browser. */
export function motionSceneHtml(name: MotionName, progress: number): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:${C.background}}svg{display:block}</style></head><body>${motionSceneSvg(name, progress)}</body></html>`;
}
