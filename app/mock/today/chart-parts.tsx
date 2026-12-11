"use client";

import { useEffect, useState } from "react";

/**
 * Shared bits for the two Home graphs: the keyframes, an animated line with a
 * dot on every point, and a number that counts up. Mock-only.
 *
 * Under prefers-reduced-motion the keyframes are switched off, and the base
 * styles are the finished state, so the graphs simply appear.
 */
export const DRAW_MS = 1000;

export function ChartStyles() {
  return (
    <style>{`
      .mock-draw { stroke-dasharray: 1; stroke-dashoffset: 0; animation: mock-draw ${DRAW_MS}ms linear both; }
      .mock-pop { transform-box: fill-box; transform-origin: center; animation: mock-pop 320ms cubic-bezier(.2,1.6,.4,1) both; }
      @keyframes mock-draw { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
      @keyframes mock-pop { from { opacity: 0; transform: scale(0); } to { opacity: 1; transform: scale(1); } }
      @media (prefers-reduced-motion: reduce) {
        .mock-draw, .mock-pop { animation: none !important; }
      }
    `}</style>
  );
}

export interface Pt {
  x: number;
  y: number;
}

/** A line that draws left to right, with each dot popping in as the line reaches it. */
export function AnimatedLine({ points, colour }: { points: readonly Pt[]; colour: string }) {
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
        className="mock-draw"
        d={path}
        pathLength={1}
        fill="none"
        stroke={colour}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {points.map((p, i) => (
        <circle
          key={i}
          className="mock-pop"
          cx={p.x}
          cy={p.y}
          r={i === last ? 5 : 3.2}
          fill={colour}
          stroke={i === last ? "var(--surface)" : undefined}
          strokeWidth={i === last ? 2 : undefined}
          style={{ animationDelay: `${Math.round(reach[i] * DRAW_MS)}ms` }}
        />
      ))}
    </g>
  );
}

function reducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Counts from 0 to `to` when mounted; mount it with a new key to replay. */
export function CountUp({ to, decimals = 0, delayMs = 0 }: { to: number; decimals?: number; delayMs?: number }) {
  const [value, setValue] = useState(0);

  useEffect(() => {
    if (reducedMotion()) {
      setValue(to);
      return;
    }
    let frame = 0;
    const span = DRAW_MS * 0.9;
    const start = performance.now() + delayMs;
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / span));
      setValue(to * (1 - Math.pow(1 - t, 3)));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [to, delayMs]);

  return <span className="tabular-nums">{value.toFixed(decimals)}</span>;
}
