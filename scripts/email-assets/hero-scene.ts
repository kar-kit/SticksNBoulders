/**
 * The auto-reply email's hero, as one scene drawn at a given progress.
 *
 * The same story as the public page's motion graphic (components/marketing/
 * hero-progression.tsx): an e1RM line climbing a twelve-week block to a
 * personal record while a boulder grows at its tip. Same palette, same
 * typefaces, same illustrative numbers. Drawn here as plain SVG so a headless
 * browser can render it frame by frame and `build-hero.mts` can stitch the
 * frames into public/email/hero.gif.
 *
 * Why a picture at all: Gmail and Outlook strip CSS animation, and an email
 * cannot load the site's fonts everywhere. An animated GIF is the one motion
 * format every major client accepts, and rendering the lettering inside it
 * means Archivo and IBM Plex Mono show up exactly, in every client, with no
 * web font. Outlook for Windows shows only the first frame, so frame 0 is the
 * FINISHED scene (progress 1), not an empty chart: that is what most of its
 * readers will ever see.
 *
 * Pure: a function of progress, no I/O. The build script owns the browser.
 */

export const SCENE_WIDTH = 600;
export const SCENE_HEIGHT = 260;

/** Brand tokens, copied from app/globals.css. Hex because an image has no custom properties. */
export const TOKENS = {
  background: "#1d1c22",
  surface: "#26252c",
  border: "#3a3840",
  foreground: "#f2f1ef",
  muted2: "#96969b",
  accentLine: "#a77449",
  accentFill: "#bc8c5e",
  pr: "#e8b84a",
  onPr: "#1d1c22",
} as const;

/** Weekly e1RM in kg, as on the public page. Illustrative, not a real athlete. */
const E1RM = [204, 207, 209, 212, 211, 215, 219, 221, 224, 226, 229, 233];
const STAGE_WEEKS = [1, 4, 8, 12];
const CHART = { x0: 30, x1: 500, yBottom: 222, yTop: 120, lo: 200, hi: 235 };

type Point = [number, number];

const POINTS: Point[] = E1RM.map((value, i) => [
  CHART.x0 + (i * (CHART.x1 - CHART.x0)) / (E1RM.length - 1),
  CHART.yBottom - ((value - CHART.lo) * (CHART.yBottom - CHART.yTop)) / (CHART.hi - CHART.lo),
]);

const SEGMENT_LENGTHS = POINTS.slice(1).map(([x, y], i) => Math.hypot(x - POINTS[i][0], y - POINTS[i][1]));
const TOTAL_LENGTH = SEGMENT_LENGTHS.reduce((a, b) => a + b, 0);

/** The drawn part of the line at `progress` (0 to 1), its tip, and how far along the weeks it is. */
export function lineAt(progress: number): { d: string; tip: Point; week: number } {
  const target = Math.min(1, Math.max(0, progress)) * TOTAL_LENGTH;
  let drawn = 0;
  const path: Point[] = [POINTS[0]];
  let week = 0;
  for (let i = 0; i < SEGMENT_LENGTHS.length; i++) {
    const length = SEGMENT_LENGTHS[i];
    if (drawn + length <= target + 1e-9) {
      path.push(POINTS[i + 1]);
      drawn += length;
      week = i + 1;
      continue;
    }
    const t = (target - drawn) / length;
    const [ax, ay] = POINTS[i];
    const [bx, by] = POINTS[i + 1];
    path.push([ax + (bx - ax) * t, ay + (by - ay) * t]);
    week = i + t;
    break;
  }
  const d = path.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  return { d, tip: path[path.length - 1], week };
}

/** The e1RM the counter shows at a (fractional) week index. */
export function valueAtWeek(week: number): number {
  const i = Math.min(E1RM.length - 2, Math.floor(week));
  const t = Math.min(1, week - i);
  return Math.round(E1RM[i] + (E1RM[i + 1] - E1RM[i]) * t);
}

/**
 * The frame plan. Frame 0 is the finished scene and holds for 1.2 s: it is the
 * still that Outlook for Windows shows, and the beginning of the loop for every
 * client that animates. Then the line redraws from nothing in 22 steps of 70 ms
 * and lands back on the finished scene, which holds again before the loop
 * restarts (that last frame is identical to frame 0, so the join is seamless).
 */
export interface Frame {
  progress: number;
  /** In hundredths of a second, the unit GIF uses. */
  delayCs: number;
}

export function heroFrames(steps = 22): Frame[] {
  const ease = (t: number) => 1 - (1 - t) ** 3;
  const frames: Frame[] = [{ progress: 1, delayCs: 120 }];
  for (let i = 0; i < steps; i++) frames.push({ progress: ease(i / steps) * 0.985, delayCs: 7 });
  frames.push({ progress: 1, delayCs: 120 });
  return frames;
}

const f = (n: number) => n.toFixed(1);

/** A low-poly boulder: a hexagon cut into three facets, light to dark, centred on (cx, cy). */
function boulder(cx: number, cy: number, r: number): string {
  const hex = Array.from({ length: 6 }, (_, k) => {
    const a = (Math.PI / 3) * k - Math.PI / 2;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as Point;
  });
  const tri = (a: Point, b: Point, fill: string) =>
    `<polygon points="${f(cx)},${f(cy)} ${f(a[0])},${f(a[1])} ${f(b[0])},${f(b[1])}" fill="${fill}"/>`;
  return [
    tri(hex[0], hex[1], "#d7d6da"),
    tri(hex[1], hex[2], "#a5a4a9"),
    tri(hex[2], hex[3], "#6b6a70"),
    tri(hex[3], hex[4], "#55545a"),
    tri(hex[4], hex[5], "#8c8b91"),
    tri(hex[5], hex[0], "#c3c2c7"),
  ].join("");
}

export interface SceneOptions {
  progress: number;
  /** Absolute file:// or https:// URLs of the two typefaces and the mark. Local files when building the GIF. */
  archivoUrl: string;
  plexMonoUrl: string;
  markUrl: string;
}

/** The whole scene as an HTML document, sized exactly SCENE_WIDTH x SCENE_HEIGHT. */
export function heroSceneHtml({ progress, archivoUrl, plexMonoUrl, markUrl }: SceneOptions): string {
  const { d, tip, week } = lineAt(progress);
  const finished = progress >= 0.999;
  const value = finished ? E1RM[E1RM.length - 1] : valueAtWeek(week);
  const radius = 6 + 13 * Math.min(1, progress);

  const stageDots = STAGE_WEEKS.map((w, k) => {
    const [x, y] = POINTS[w - 1];
    const reached = week >= w - 1 - 1e-6;
    if (!reached) return "";
    const last = k === STAGE_WEEKS.length - 1;
    return `<circle cx="${f(x)}" cy="${f(y)}" r="${last ? 5 : 4}" fill="${last ? TOKENS.pr : TOKENS.background}" stroke="${last ? TOKENS.pr : TOKENS.accentFill}" stroke-width="2"/>`;
  }).join("");

  const pr = finished
    ? `<g><rect x="${f(tip[0] - 46)}" y="${f(tip[1] - 40)}" width="34" height="18" rx="3" fill="${TOKENS.pr}"/>
       <text x="${f(tip[0] - 29)}" y="${f(tip[1] - 27.5)}" text-anchor="middle" font-family="'Plex Mono', monospace" font-weight="500" font-size="10" letter-spacing="1" fill="${TOKENS.onPr}">PR</text></g>`
    : "";

  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
@font-face{font-family:'Archivo';src:url('${archivoUrl}') format('woff2');font-weight:400 700}
@font-face{font-family:'Plex Mono';src:url('${plexMonoUrl}') format('woff2');font-weight:500}
html,body{margin:0;padding:0;background:${TOKENS.background}}
svg{display:block}
</style></head><body>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${SCENE_WIDTH}" height="${SCENE_HEIGHT}" viewBox="0 0 ${SCENE_WIDTH} ${SCENE_HEIGHT}">
  <rect width="${SCENE_WIDTH}" height="${SCENE_HEIGHT}" fill="${TOKENS.background}"/>
  <polygon points="0,0 230,0 0,110" fill="#211f26"/>
  <polygon points="${SCENE_WIDTH},0 410,0 ${SCENE_WIDTH},140" fill="#211f26"/>
  <polygon points="${SCENE_WIDTH},${SCENE_HEIGHT} 340,${SCENE_HEIGHT} ${SCENE_WIDTH},176" fill="#1a191f"/>
  <polygon points="0,${SCENE_HEIGHT} 0,196 140,${SCENE_HEIGHT}" fill="#1a191f"/>

  <image x="28" y="22" width="40" height="38" xlink:href="${markUrl}"/>
  <text x="80" y="49" font-family="'Archivo', sans-serif" font-weight="600" font-size="20" letter-spacing="0.2" fill="${TOKENS.foreground}">Sticks N Boulders</text>
  <text x="572" y="46" text-anchor="end" font-family="'Plex Mono', monospace" font-weight="500" font-size="9.5" letter-spacing="1.2" fill="${TOKENS.muted2}">FOUNDING COACH ACCESS</text>

  <text x="30" y="86" font-family="'Plex Mono', monospace" font-weight="500" font-size="9.5" letter-spacing="1.2" fill="${TOKENS.muted2}">EST. 1RM, WEEK ${String(Math.max(1, Math.min(12, Math.round(week) + 1))).padStart(2, "0")}</text>
  <text x="30" y="118" font-family="'Archivo', sans-serif" font-weight="700" font-size="34" letter-spacing="-0.5" fill="${finished ? TOKENS.pr : TOKENS.foreground}">${value}<tspan font-size="16" font-weight="500" fill="${TOKENS.muted2}" dx="4">kg</tspan></text>

  <line x1="${CHART.x0}" y1="${CHART.yBottom + 14}" x2="572" y2="${CHART.yBottom + 14}" stroke="${TOKENS.border}" stroke-width="1"/>
  <path d="${d}" fill="none" stroke="${TOKENS.accentFill}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
  ${stageDots}
  <g>${boulder(tip[0] + radius * 0.85 + 3, tip[1] + 3, radius)}</g>
  ${pr}
</svg>
</body></html>`;
}
