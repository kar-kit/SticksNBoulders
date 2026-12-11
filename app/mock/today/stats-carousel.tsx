"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { BestLifts } from "./best-lifts";
import { BodyweightChart } from "./bodyweight-chart";
import { ChartStyles } from "./chart-parts";

/**
 * The Home stats card: two slides (best lifts, bodyweight) that rotate every
 * six seconds, can be swiped or tapped, and are mirrored by two pagination dots.
 * Auto-rotation pauses while a finger is down and never runs under
 * prefers-reduced-motion; manual swipe, tap and the dots always work.
 * Each time a slide becomes active its graph remounts, so the draw replays.
 */
const SLIDES = [
  { label: "Best lifts", Content: BestLifts },
  { label: "Bodyweight", Content: BodyweightChart },
] as const;

const ROTATE_MS = 6000;
const SWIPE_PX = 40;

export function StatsCarousel() {
  const [active, setActive] = useState(0);
  const [plays, setPlays] = useState([0, 0]);
  const [touching, setTouching] = useState(false);
  const [dx, setDx] = useState(0);
  const [reduced, setReduced] = useState(false);
  const gesture = useRef<{ x: number; y: number; id: number; horizontal: boolean } | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const go = (next: number) => {
    const to = (next + SLIDES.length) % SLIDES.length;
    setActive((current) => {
      if (to !== current) setPlays((p) => p.map((n, i) => (i === to ? n + 1 : n)));
      return to;
    });
  };

  // Auto-rotate: one timer per (active slide, touching, reduced) state, so any
  // manual change restarts the six seconds.
  useEffect(() => {
    if (reduced || touching) return;
    const timer = window.setTimeout(() => go(active + 1), ROTATE_MS);
    return () => window.clearTimeout(timer);
  }, [active, touching, reduced]);

  const onPointerDown = (e: React.PointerEvent) => {
    gesture.current = { x: e.clientX, y: e.clientY, id: e.pointerId, horizontal: false };
    setTouching(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    const mx = e.clientX - g.x;
    const my = e.clientY - g.y;
    if (!g.horizontal && Math.abs(mx) > 8 && Math.abs(mx) > Math.abs(my)) {
      g.horizontal = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (g.horizontal) setDx(mx);
  };
  const finish = (e: React.PointerEvent, cancelled: boolean) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    gesture.current = null;
    const mx = e.clientX - g.x;
    const my = e.clientY - g.y;
    setTouching(false);
    setDx(0);
    if (cancelled) return;
    if (g.horizontal && Math.abs(mx) > SWIPE_PX) go(active + (mx < 0 ? 1 : -1));
    else if (!g.horizontal && Math.abs(mx) < 8 && Math.abs(my) < 8) go(active + 1); // a tap
  };

  return (
    <div className="flex flex-col gap-1 rounded-card border border-border bg-surface px-3 pt-3 pb-1.5">
      <ChartStyles />
      <div
        className="overflow-hidden"
        style={{ touchAction: "pan-y" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => finish(e, false)}
        onPointerCancel={(e) => finish(e, true)}
      >
        <div
          className={cn("flex", !touching && !reduced && "transition-transform duration-500 ease-out")}
          style={{ transform: `translateX(calc(${-active * 100}% + ${dx}px))` }}
        >
          {SLIDES.map(({ label, Content }, i) => (
            <div key={label} className="w-full flex-none" aria-hidden={i !== active} inert={i !== active}>
              <div key={plays[i]}>
                <Content />
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="flex justify-center" role="group" aria-label="Stats slides">
        {SLIDES.map(({ label }, i) => (
          <button
            key={label}
            type="button"
            aria-label={`Show ${label.toLowerCase()}`}
            aria-current={i === active ? "true" : undefined}
            onClick={() => go(i)}
            className="-my-2.5 flex h-11 w-11 items-center justify-center"
          >
            <span
              aria-hidden
              className={cn(
                "size-2 rounded-full transition-colors",
                i === active ? "bg-accent-fill" : "border border-muted-2",
              )}
            />
          </button>
        ))}
      </div>
    </div>
  );
}
