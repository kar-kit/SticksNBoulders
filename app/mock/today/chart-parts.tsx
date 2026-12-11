"use client";

/**
 * Shared bits for the two Home graphs: the keyframes and an animated line with
 * a dot on every point. Mock-only.
 *
 * Motion is deliberately small: Home is opened many times a day, so each graph
 * draws once, in 300ms ease-out, the first time it is seen. Dots fade in as the
 * line reaches them (never scaled from zero). Under prefers-reduced-motion the
 * keyframes are off and the graphs just appear.
 */
export const DRAW_MS = 300;

export function ChartStyles() {
  return (
    <style>{`
      .mock-draw { stroke-dasharray: 1; stroke-dashoffset: 0; animation: mock-draw ${DRAW_MS}ms ease-out both; }
      .mock-fade { animation: mock-fade 160ms ease-out both; }
      @keyframes mock-draw { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
      @keyframes mock-fade { from { opacity: 0; } to { opacity: 1; } }
      @media (prefers-reduced-motion: reduce) {
        .mock-draw, .mock-fade { animation: none !important; }
      }
    `}</style>
  );
}

export interface Pt {
  x: number;
  y: number;
}

/**
 * A line with a dot on every point. With `animate`, the line draws left to
 * right and each dot fades in as the line reaches it; without, it is static.
 * With `dots="last"` only the final point gets a dot (a smoothed line over raw
 * readings drawn separately); the final dot is always the larger one.
 */
export function AnimatedLine({
  points,
  colour,
  animate,
  dots = "all",
}: {
  points: readonly Pt[];
  colour: string;
  animate: boolean;
  dots?: "all" | "last";
}) {
  const seg = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y));
  const total = seg.reduce((a, b) => a + b, 0) || 1;
  let run = 0;
  const reach = points.map((_, i) => {
    if (i > 0) run += seg[i - 1];
    return run / total;
  });
  const path = points.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
  const last = points.length - 1;

  return (
    <g>
      <path
        className={animate ? "mock-draw" : undefined}
        d={path}
        pathLength={1}
        fill="none"
        stroke={colour}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {points.map((p, i) => (dots === "last" && i !== last ? null : (
        <circle
          key={i}
          className={animate ? "mock-fade" : undefined}
          cx={p.x}
          cy={p.y}
          r={i === last ? 5 : 3.2}
          fill={colour}
          stroke={i === last ? "var(--surface)" : undefined}
          strokeWidth={i === last ? 2 : undefined}
          style={animate ? { animationDelay: `${Math.round(reach[i] * DRAW_MS)}ms` } : undefined}
        />
      )))}
    </g>
  );
}
