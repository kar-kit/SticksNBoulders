"use client";

import { useState } from "react";
import { cn } from "@/lib/cn";
import { BEST_HISTORY, LIFTS, kgLabel, shortDate, type BestPoint, type LiftKey } from "@/lib/mock/data";

/**
 * Best lifts as a stats block: a segmented control, the current best big, a
 * line over the history with a dot on every point and the latest one in the
 * accent fill, then the three bests side by side. Inline SVG, no library, in
 * the same spirit as components/charts/e1rm-chart.tsx.
 */

const W = 358;
const H = 150;
const PAD = { top: 14, right: 14, bottom: 26, left: 38 };

function geometry(points: readonly BestPoint[]) {
  const t = points.map((p) => Date.parse(p.date));
  const t0 = t[0];
  const span = t[t.length - 1] - t0 || 1;
  const kgs = points.map((p) => p.kg);
  const lo = Math.floor((Math.min(...kgs) - 5) / 5) * 5;
  const hi = Math.ceil((Math.max(...kgs) + 5) / 5) * 5;
  const iw = W - PAD.left - PAD.right;
  const ih = H - PAD.top - PAD.bottom;
  const dots = points.map((p, i) => ({
    ...p,
    x: PAD.left + ((t[i] - t0) / span) * iw,
    y: PAD.top + (1 - (p.kg - lo) / (hi - lo)) * ih,
  }));
  return { dots, lo, hi, path: dots.map((d, i) => `${i ? "L" : "M"}${d.x.toFixed(1)} ${d.y.toFixed(1)}`).join(" ") };
}

export function BestLifts() {
  const [lift, setLift] = useState<LiftKey>("squat");
  const history = BEST_HISTORY[lift];
  const latest = history[history.length - 1];
  const prev = history[history.length - 2];
  const g = geometry(history);
  const last = g.dots[g.dots.length - 1];
  const gain = latest.kg - prev.kg;
  const label = LIFTS.find((l) => l.key === lift)!.label;

  return (
    <section aria-label="Best lifts" className="flex flex-col gap-3">
      <h2 className="m-0 text-title font-semibold">Best lifts</h2>

      <div className="flex flex-col gap-4 rounded-card border border-border bg-surface p-4">
        <div role="tablist" aria-label="Lift" className="grid grid-cols-3 gap-0.5 rounded-control bg-background p-0.5">
          {LIFTS.map(({ key, label: text }) => {
            const selected = key === lift;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setLift(key)}
                className={cn(
                  "athlete:tap h-11 rounded-chip text-ui",
                  selected ? "bg-surface-2 font-semibold text-foreground" : "font-medium text-muted",
                )}
              >
                {text}
              </button>
            );
          })}
        </div>

        <div className="flex items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <span className="text-label uppercase text-muted-2 font-mono">Current best</span>
            <span className="text-hero font-semibold tabular-nums">
              {kgLabel(latest.kg)}
              <span className="ml-1 text-title font-medium text-muted">kg</span>
            </span>
          </div>
          <div className="flex flex-col items-end gap-1 pb-1">
            <span className="text-ui font-semibold text-accent-fill">+{kgLabel(gain)} kg</span>
            <span className="text-caption text-muted-2">{shortDate(latest.date)}</span>
          </div>
        </div>

        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`${label} best over time, ${history.length} points, latest ${latest.kg} kilograms`}
          className="h-auto w-full"
        >
          {[g.lo, (g.lo + g.hi) / 2, g.hi].map((v) => {
            const y = PAD.top + (1 - (v - g.lo) / (g.hi - g.lo)) * (H - PAD.top - PAD.bottom);
            return (
              <g key={v}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} stroke="var(--border)" strokeWidth={1} />
                <text x={PAD.left - 8} y={y + 4} textAnchor="end" fontSize={11} fill="var(--muted-2)">
                  {Math.round(v)}
                </text>
              </g>
            );
          })}
          <path
            d={g.path}
            fill="none"
            stroke="var(--accent-line)"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {g.dots.slice(0, -1).map((d) => (
            <circle key={d.date} cx={d.x} cy={d.y} r={4} fill="var(--surface)" stroke="var(--accent-line)" strokeWidth={2} />
          ))}
          <circle cx={last.x} cy={last.y} r={6} fill="var(--accent-fill)" stroke="var(--surface)" strokeWidth={2} />
          <text x={g.dots[0].x} y={H - 6} textAnchor="start" fontSize={11} fill="var(--muted-2)">
            {shortDate(g.dots[0].date)}
          </text>
          <text x={last.x} y={H - 6} textAnchor="end" fontSize={11} fill="var(--muted-2)">
            {shortDate(last.date)}
          </text>
        </svg>

        <div className="grid grid-cols-3 gap-2 border-t border-border pt-3">
          {LIFTS.map(({ key, label: text }) => {
            const h = BEST_HISTORY[key];
            return (
              <div key={key} className="flex flex-col gap-1">
                <span className="text-label uppercase text-muted-2 font-mono">{text}</span>
                <span className={cn("text-value-sm font-semibold tabular-nums", key === lift && "text-accent-fill")}>
                  {kgLabel(h[h.length - 1].kg)}
                  <span className="ml-0.5 text-caption font-medium text-muted">kg</span>
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
