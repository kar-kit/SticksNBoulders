"use client";

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";

/**
 * Starts the page's motion when it can be seen. Everything that moves in
 * `live-shots.tsx` is gated on `data-in="true"` here, so a story begins at its
 * first frame when the visitor scrolls to it, and stops costing anything when
 * they scroll past.
 *
 * The attributes are written straight to the element instead of through state:
 * React never renders them, so there is no re-render per scroll, and the
 * server markup is the finished still. Without script, or with reduced motion,
 * the page is the static screenshots.
 *
 * `reveal` also fades the block up the first time it arrives.
 */
export function Live({
  children,
  className = "",
  reveal = false,
  delay = 0,
}: {
  children: ReactNode;
  className?: string;
  reveal?: boolean;
  /** Reveal delay in ms, to stagger neighbours. */
  delay?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.dataset.js = "";
    if (typeof IntersectionObserver === "undefined") {
      el.dataset.seen = "";
      el.dataset.in = "true";
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        el.dataset.in = String(entry.isIntersecting);
        if (entry.isIntersecting) el.dataset.seen = "";
      },
      { rootMargin: "0px 0px -10% 0px", threshold: 0.12 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      className={`lv ${reveal ? "lv-reveal" : ""} ${className}`}
      style={{ "--d": `${delay}ms` } as CSSProperties}
    >
      {children}
    </div>
  );
}
