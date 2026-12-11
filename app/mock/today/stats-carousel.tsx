"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { PRESS } from "@/components/mock/shell/press";
import { BestLifts } from "./best-lifts";
import { BodyweightChart } from "./bodyweight-chart";
import { ChartStyles } from "./chart-parts";

/**
 * The Home stats card: two slides (best lifts, bodyweight), swipeable, with two
 * pagination dots. It rotates by itself every six seconds only until the
 * athlete first touches it, then stays manual; under prefers-reduced-motion it
 * never rotates. A slide change is a plain 250ms slide. Each graph draws once,
 * the first time it is on screen. Slide titles are links to the full pages.
 */
const SLIDES = [
  { label: "Best lifts", Content: BestLifts },
  { label: "Bodyweight", Content: BodyweightChart },
] as const;

const ROTATE_MS = 6000;
const SWIPE_PX = 40;

export function StatsCarousel() {
  const [active, setActive] = useState(0);
  const [seen, setSeen] = useState([true, false]); // a slide draws the first time it is active
  const [interacted, setInteracted] = useState(false);
  const [dragging, setDragging] = useState(false);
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
    setActive(to);
    setSeen((s) => s.map((v, i) => v || i === to));
  };

  // Auto-rotate until the first touch, swipe or dot tap; never under reduced motion.
  useEffect(() => {
    if (reduced || interacted) return;
    const timer = window.setTimeout(() => go(active + 1), ROTATE_MS);
    return () => window.clearTimeout(timer);
  }, [active, interacted, reduced]);

  const onPointerDown = (e: React.PointerEvent) => {
    setInteracted(true);
    gesture.current = { x: e.clientX, y: e.clientY, id: e.pointerId, horizontal: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    const mx = e.clientX - g.x;
    const my = e.clientY - g.y;
    if (!g.horizontal && Math.abs(mx) > 8 && Math.abs(mx) > Math.abs(my)) {
      g.horizontal = true;
      setDragging(true);
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (g.horizontal) setDx(mx);
  };
  const finish = (e: React.PointerEvent, cancelled: boolean) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    gesture.current = null;
    const mx = e.clientX - g.x;
    setDragging(false);
    setDx(0);
    if (!cancelled && g.horizontal && Math.abs(mx) > SWIPE_PX) go(active + (mx < 0 ? 1 : -1));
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
          className={cn("flex", !dragging && !reduced && "transition-transform duration-[250ms] ease-out")}
          style={{ transform: `translateX(calc(${-active * 100}% + ${dx}px))` }}
        >
          {SLIDES.map(({ label, Content }, i) => (
            <div key={label} className="w-full flex-none" aria-hidden={i !== active} inert={i !== active}>
              <Content animate={seen[i]} />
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
            onClick={() => {
              setInteracted(true);
              go(i);
            }}
            className={cn(PRESS, "-my-2.5 flex h-11 w-11 items-center justify-center rounded-full")}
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
