"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * The Home stats card: slides (best lifts, bodyweight), swipeable, with a
 * pagination dot each. It rotates by itself every six seconds only until the
 * athlete first touches it, then stays manual; under prefers-reduced-motion it
 * never rotates. A slide change is a plain 250ms slide. Each graph draws once,
 * the first time it is on screen (`animate`). Slide titles, inside each slide,
 * are links to the full pages.
 */
export interface CarouselSlide {
  key: string;
  /** For the pagination dot's label: "Show best lifts". */
  label: string;
  render: (animate: boolean) => ReactNode;
}

export const ROTATE_MS = 6000;
const SWIPE_PX = 40;

export function StatsCarousel({ slides }: { slides: readonly CarouselSlide[] }) {
  const [active, setActive] = useState(0);
  const [seen, setSeen] = useState<Record<number, boolean>>({ 0: true }); // a slide draws the first time it is active
  const [interacted, setInteracted] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dx, setDx] = useState(0);
  const [reduced, setReduced] = useState(false);
  const gesture = useRef<{ x: number; y: number; id: number; horizontal: boolean } | null>(null);
  const many = slides.length > 1;

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const go = (next: number) => {
    const to = (next + slides.length) % slides.length;
    setActive(to);
    setSeen((s) => ({ ...s, [to]: true }));
  };

  // Auto-rotate until the first touch, swipe or dot tap; never under reduced motion.
  useEffect(() => {
    if (!many || reduced || interacted) return;
    const timer = window.setTimeout(() => {
      const to = (active + 1) % slides.length;
      setActive(to);
      setSeen((s) => ({ ...s, [to]: true }));
    }, ROTATE_MS);
    return () => window.clearTimeout(timer);
  }, [active, interacted, reduced, many, slides.length]);

  const onPointerDown = (e: React.PointerEvent) => {
    setInteracted(true);
    gesture.current = { x: e.clientX, y: e.clientY, id: e.pointerId, horizontal: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId || !many) return;
    const mx = e.clientX - g.x;
    const my = e.clientY - g.y;
    if (!g.horizontal && Math.abs(mx) > 8 && Math.abs(mx) > Math.abs(my)) {
      g.horizontal = true;
      setDragging(true);
      e.currentTarget.setPointerCapture?.(e.pointerId);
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
          {slides.map((slide, i) => (
            <div key={slide.key} className="w-full flex-none" aria-hidden={i !== active} inert={i !== active}>
              {slide.render(Boolean(seen[i]))}
            </div>
          ))}
        </div>
      </div>

      {many ? (
        <div className="flex justify-center" role="group" aria-label="Stats slides">
          {slides.map((slide, i) => (
            <button
              key={slide.key}
              type="button"
              aria-label={`Show ${slide.label}`}
              aria-current={i === active ? "true" : undefined}
              onClick={() => {
                setInteracted(true);
                go(i);
              }}
              className="athlete:tap -my-2.5 flex h-11 w-11 items-center justify-center rounded-full"
            >
              <span aria-hidden className={cn("size-2 rounded-full transition-colors", i === active ? "bg-accent-fill" : "border border-muted-2")} />
            </button>
          ))}
        </div>
      ) : (
        <div className="h-1.5" />
      )}
    </div>
  );
}
