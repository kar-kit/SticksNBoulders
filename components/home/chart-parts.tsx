"use client";

import type { Pt } from "./chart-math";

/**
 * Shared bits for the two Home graphs: the keyframes and an animated line with
 * a dot on every point.
 *
 * Motion is deliberately small: Home is opened many times a day, so each graph
 * draws once, in 300ms ease-out, the first time it is seen. Dots fade in as the
 * line reaches them (never scaled from zero), and nothing counts up. Under
 * prefers-reduced-motion the keyframes are off and the graphs just appear.
 */
export const DRAW_MS = 300;

export function ChartStyles() {
  return (
    <style>{`
      .home-draw { stroke-dasharray: 1; stroke-dashoffset: 0; animation: home-draw ${DRAW_MS}ms ease-out both; }
      .home-fade { animation: home-fade 160ms ease-out both; }
      @keyframes home-draw { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
      @keyframes home-fade { from { opacity: 0; } to { opacity: 1; } }
      @media (prefers-reduced-motion: reduce) {
        .home-draw, .home-fade { animation: none !important; }
      }
    `}</style>
  );
}

/**
 * A line with a dot on every point. With `animate`, the line draws left to
 * right and each dot fades in as the line reaches it; without, it is static.
 * With `dots="last"` only the final point gets a dot (a smoothed line over raw
 * readings drawn separately, or a long run of weeks); the final dot is always the larger one. A single
 * point is a dot and no line.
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
  if (points.length === 0) return null;
  const seg = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y));
  const total = seg.reduce((a, b) => a + b, 0) || 1;
  // How far along the line each point is, 0 to 1, so its dot fades in as the line reaches it.
  const reach = points.map((_, i) => seg.slice(0, i).reduce((a, b) => a + b, 0) / total);
  const path = points.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
  const last = points.length - 1;

  return (
    <g>
      {points.length > 1 ? (
        <path
          className={animate ? "home-draw" : undefined}
          d={path}
          pathLength={1}
          fill="none"
          stroke={colour}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
      {points.map((p, i) =>
        dots === "last" && i !== last ? null : (
          <circle
            key={i}
            className={animate ? "home-fade" : undefined}
            cx={p.x}
            cy={p.y}
            r={i === last ? 5 : 3.2}
            fill={colour}
            stroke={i === last ? "var(--surface)" : undefined}
            strokeWidth={i === last ? 2 : undefined}
            style={animate ? { animationDelay: `${Math.round(reach[i] * DRAW_MS)}ms` } : undefined}
          />
        ),
      )}
    </g>
  );
}

/**
 * A diamond for each point, drawn over a line of a different shape so a proven
 * max is never mistaken for a week of training: bigger than the line's dots,
 * a quarter-turned square, ringed in the card colour. Fades in with the line
 * when animated.
 */
export function Markers({ points, colour, animate }: { points: readonly Pt[]; colour: string; animate: boolean }) {
  return (
    <g>
      {points.map((p, i) => (
        <rect
          key={i}
          className={animate ? "home-fade" : undefined}
          x={p.x - 4}
          y={p.y - 4}
          width={8}
          height={8}
          transform={`rotate(45 ${p.x} ${p.y})`}
          fill={colour}
          stroke="var(--surface)"
          strokeWidth={1.5}
          style={animate ? { animationDelay: `${DRAW_MS}ms` } : undefined}
        />
      ))}
    </g>
  );
}
