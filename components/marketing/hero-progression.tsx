/**
 * The hero's motion graphic: sticks into boulders, which is the name and the
 * product. A bar (the stick) takes a boulder on each side that grows over
 * twelve weeks while an e1RM line climbs to a personal record.
 *
 * Pure SVG and CSS, no JavaScript and no asset to download. The loop is
 * generated from the constants below so the line, the boulder and the counter
 * cannot drift apart when a number changes.
 *
 * The base styles ARE the finished frame. The animation only exists inside
 * `prefers-reduced-motion: no-preference`, so someone who asks for less motion
 * gets the end state as a still, not a half-drawn chart.
 *
 * The numbers are illustrative, not a real athlete: a plausible 12-week block
 * with a dip in week 5, because a straight line would not read as training.
 */

const CYCLE_S = 14;

/** Weekly e1RM in kg. The dip at week 5 is deliberate. */
const E1RM = [204, 207, 209, 212, 211, 215, 219, 221, 224, 226, 229, 233];
/** Top set shown on the bar at each stage, with the week it belongs to. */
const STAGES = [
  { week: 1, load: 150, scale: 0.42 },
  { week: 4, load: 165, scale: 0.55 },
  { week: 8, load: 180, scale: 0.68 },
  { week: 12, load: 195, scale: 0.8 },
] as const;
/** Where each stage lands in the loop, as a fraction of it. */
const LAND = [0.07, 0.31, 0.57, 0.83] as const;
const FADE_OUT = 0.955;

const CHART = { x0: 40, x1: 520, yBottom: 398, yTop: 288, lo: 200, hi: 235 };

const pointFor = (week: number, value: number): [number, number] => [
  CHART.x0 + ((week - 1) * (CHART.x1 - CHART.x0)) / (E1RM.length - 1),
  CHART.yBottom - ((value - CHART.lo) * (CHART.yBottom - CHART.yTop)) / (CHART.hi - CHART.lo),
];

const POINTS = E1RM.map((value, i) => pointFor(i + 1, value));

/** Cumulative length at each weekly vertex, as a fraction of the whole line. */
const CUMULATIVE = (() => {
  const lengths = [0];
  for (let i = 1; i < POINTS.length; i++) {
    const [ax, ay] = POINTS[i - 1];
    const [bx, by] = POINTS[i];
    lengths.push(lengths[i - 1] + Math.hypot(bx - ax, by - ay));
  }
  const total = lengths[lengths.length - 1];
  return lengths.map((l) => l / total);
})();

const LINE_D = POINTS.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");

/** The loop time at which a given week has been drawn: linear between stages. */
function timeOfWeek(week: number): number {
  for (let s = 1; s < STAGES.length; s++) {
    const a = STAGES[s - 1];
    const b = STAGES[s];
    if (week <= b.week) {
      const t = (week - a.week) / (b.week - a.week);
      return LAND[s - 1] + t * (LAND[s] - LAND[s - 1]);
    }
  }
  return LAND[LAND.length - 1];
}

const pct = (f: number) => `${(f * 100).toFixed(2)}%`;
const BOUNCE = "cubic-bezier(0.34,1.56,0.64,1)";
const EASE = "cubic-bezier(0.2,0,0,1)";

function buildCss(): string {
  const life = `
@keyframes hp-life{0%{opacity:0}2.5%{opacity:1}${pct(FADE_OUT)}{opacity:1}100%{opacity:0}}`;

  // Boulders: scale up on each landing, hold between.
  const rock: string[] = [`0%{transform:scale(.2);opacity:0}`, `${pct(LAND[0] - 0.04)}{transform:scale(.2);opacity:0;animation-timing-function:${BOUNCE}}`];
  STAGES.forEach((s, i) => {
    rock.push(`${pct(LAND[i])}{transform:scale(${s.scale});opacity:1}`);
    if (i < STAGES.length - 1) {
      rock.push(`${pct(LAND[i + 1] - 0.04)}{transform:scale(${s.scale});animation-timing-function:${BOUNCE}}`);
    }
  });
  rock.push(`100%{transform:scale(${STAGES[STAGES.length - 1].scale});opacity:1}`);

  // The bar dips as each boulder arrives and settles back.
  const bar: string[] = [`0%{transform:translateY(0)}`];
  LAND.forEach((t) => {
    bar.push(`${pct(t - 0.012)}{transform:translateY(0);animation-timing-function:${EASE}}`);
    bar.push(`${pct(t + 0.012)}{transform:translateY(3px);animation-timing-function:${EASE}}`);
    bar.push(`${pct(t + 0.05)}{transform:translateY(0)}`);
  });
  bar.push(`100%{transform:translateY(0)}`);

  // The line draws itself week by week.
  const draw: string[] = [`0%{stroke-dashoffset:1}`];
  E1RM.forEach((_, i) => {
    draw.push(`${pct(timeOfWeek(i + 1))}{stroke-dashoffset:${(1 - CUMULATIVE[i]).toFixed(4)}}`);
  });
  draw.push(`100%{stroke-dashoffset:0}`);

  // Counter and week label swap at each landing.
  const swaps = STAGES.map((_, i) => {
    const from = LAND[i] - 0.01;
    const to = i === STAGES.length - 1 ? FADE_OUT : LAND[i + 1] - 0.01;
    return `@keyframes hp-s${i}{0%,${pct(Math.max(0, from - 0.012))}{opacity:0}${pct(from + 0.012)},${pct(to)}{opacity:1}${pct(to + 0.012)},100%{opacity:0}}`;
  }).join("");

  // Each stage dot appears as the line reaches it; the last is the PR.
  const dots = STAGES.map((s, i) => {
    const t = timeOfWeek(s.week);
    return `@keyframes hp-d${i}{0%,${pct(t - 0.012)}{opacity:0;transform:scale(.2)}${pct(t + 0.012)},100%{opacity:1;transform:scale(1)}}`;
  }).join("");

  const tLast = LAND[LAND.length - 1];
  const pulse = `@keyframes hp-pulse{0%{opacity:0;transform:scale(.6)}${pct(tLast)}{opacity:0;transform:scale(.6)}${pct(tLast + 0.02)}{opacity:.7;transform:scale(1)}${pct(tLast + 0.09)}{opacity:0;transform:scale(2.4)}100%{opacity:0;transform:scale(2.4)}}`;
  const pr = `@keyframes hp-pr{0%,${pct(tLast + 0.015)}{opacity:0;transform:translateY(4px)}${pct(tLast + 0.045)},100%{opacity:1;transform:translateY(0)}}`;

  return `
@media (prefers-reduced-motion: no-preference){
${life}
@keyframes hp-rock{${rock.join("")}}
@keyframes hp-bar{${bar.join("")}}
@keyframes hp-draw{${draw.join("")}}
${swaps}${dots}${pulse}${pr}
.hp-life{animation:hp-life ${CYCLE_S}s linear infinite}
.hp-rock{animation:hp-rock ${CYCLE_S}s linear infinite}
.hp-bar{animation:hp-bar ${CYCLE_S}s linear infinite}
.hp-line{animation:hp-draw ${CYCLE_S}s linear infinite}
${STAGES.map((_, i) => `.hp-s${i}{animation:hp-s${i} ${CYCLE_S}s linear infinite}`).join("")}
${STAGES.map((_, i) => `.hp-d${i}{animation:hp-d${i} ${CYCLE_S}s ${BOUNCE} infinite;transform-box:fill-box;transform-origin:center}`).join("")}
.hp-pulse{animation:hp-pulse ${CYCLE_S}s linear infinite;transform-box:fill-box;transform-origin:center}
.hp-pr{animation:hp-pr ${CYCLE_S}s linear infinite}
}
.hp-line{stroke-dasharray:1;stroke-dashoffset:0}
.hp-s0,.hp-s1,.hp-s2{opacity:0}
.hp-pulse{opacity:0}
`;
}

/** An irregular boulder, centred on 0,0, about 150 wide at full size. */
function Boulder() {
  return (
    <g className="hp-rock">
      <path
        d="M-72 -30 L-44 -66 L8 -78 L56 -56 L78 -8 L66 40 L30 72 L-26 76 L-66 48 Z"
        fill="var(--border)"
        stroke="var(--muted)"
        strokeOpacity="0.55"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path d="M-44 -66 L8 -78 L56 -56 L10 -20 L-30 -24 Z" fill="var(--muted-2)" fillOpacity="0.38" />
      <path d="M66 40 L30 72 L-26 76 L-10 20 L30 10 Z" fill="var(--background)" fillOpacity="0.45" />
      <path d="M-72 -30 L-44 -66 L-30 -24 L-66 48 Z" fill="var(--muted-2)" fillOpacity="0.14" />
    </g>
  );
}

export function HeroProgression() {
  const last = STAGES.length - 1;
  const [px, py] = POINTS[POINTS.length - 1];
  const gridY = [CHART.yBottom, (CHART.yBottom + CHART.yTop) / 2, CHART.yTop];

  return (
    <figure
      className="m-0 w-full"
      role="img"
      aria-label="Animation: a barbell takes a boulder on each side that grows over twelve weeks, while the lifter's estimated one-rep max line climbs to a personal record."
    >
      <style dangerouslySetInnerHTML={{ __html: buildCss() }} />
      <svg viewBox="0 0 560 440" className="block h-auto w-full" aria-hidden="true">
        <g className="hp-life">
          {/* Counter. The last stage is the visible one when motion is off. */}
          {STAGES.map((s, i) => (
            <g key={s.week} className={`hp-s${i}`}>
              <text x="40" y="30" fill="var(--muted)" fontFamily="var(--font-mono)" fontSize="12" letterSpacing="1.6">
                {`BLOCK ${i + 1} · TOP SET`}
              </text>
              <text
                x="40"
                y="66"
                fill="var(--foreground)"
                fontFamily="var(--font-sans)"
                fontWeight="600"
                fontSize="34"
                letterSpacing="-0.5"
              >
                {s.load}
                <tspan fill="var(--muted)" fontSize="16" fontWeight="500" dx="6">
                  kg
                </tspan>
              </text>
            </g>
          ))}

          {/* Barbell. The stick is the bar; the boulders are the plates. */}
          <g className="hp-bar">
            <rect x="36" y="196" width="488" height="8" rx="4" fill="var(--accent-line)" />
            <rect x="36" y="193" width="120" height="14" rx="3" fill="var(--accent-fill)" />
            <rect x="404" y="193" width="120" height="14" rx="3" fill="var(--accent-fill)" />
            <rect x="196" y="190" width="8" height="20" rx="2" fill="var(--muted)" />
            <rect x="356" y="190" width="8" height="20" rx="2" fill="var(--muted)" />
            <g transform="translate(112 200)">
              <Boulder />
            </g>
            <g transform="translate(448 200) scale(-1 1)">
              <Boulder />
            </g>
          </g>

          {/* Progress chart */}
          <text x="40" y="276" fill="var(--muted-2)" fontFamily="var(--font-mono)" fontSize="10.5" letterSpacing="1.2">
            E1RM, 12 WEEKS
          </text>
          {gridY.map((y) => (
            <line key={y} x1={CHART.x0} x2={CHART.x1} y1={y} y2={y} stroke="var(--border)" strokeWidth="1" />
          ))}
          <path
            className="hp-line"
            d={LINE_D}
            pathLength={1}
            fill="none"
            stroke="var(--accent-fill)"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {STAGES.map((s, i) => {
            const [cx, cy] = POINTS[s.week - 1];
            const isLast = i === last;
            return (
              <g key={s.week}>
                {isLast && (
                  <circle className="hp-pulse" cx={cx} cy={cy} r="9" fill="none" stroke="var(--pr)" strokeWidth="2" />
                )}
                <circle
                  className={`hp-d${i}`}
                  cx={cx}
                  cy={cy}
                  r={isLast ? 6 : 4.5}
                  fill={isLast ? "var(--pr)" : "var(--background)"}
                  stroke={isLast ? "var(--pr)" : "var(--accent-fill)"}
                  strokeWidth="2.5"
                />
                <text
                  x={cx}
                  y="418"
                  textAnchor={i === 0 ? "start" : i === last ? "end" : "middle"}
                  fill="var(--muted-2)"
                  fontFamily="var(--font-mono)"
                  fontSize="10.5"
                  letterSpacing="1"
                >
                  {`W${s.week}`}
                </text>
              </g>
            );
          })}
          <g className="hp-pr">
            <text
              x={px - 14}
              y={py - 18}
              textAnchor="end"
              fill="var(--pr)"
              fontFamily="var(--font-mono)"
              fontSize="12"
              fontWeight="500"
              letterSpacing="1.2"
            >
              PR · 233 KG
            </text>
          </g>
        </g>
      </svg>
    </figure>
  );
}
