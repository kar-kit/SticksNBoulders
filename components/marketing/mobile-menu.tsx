"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { NAV } from "@/lib/marketing/nav";

/**
 * The phone menu. A client component only because it has to close itself when
 * a link is tapped (a hash link leaves a native <details> open over the page)
 * and on Escape.
 */
export function MobileMenu() {
  const [open, setOpen] = useState(false);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-10 items-center gap-2 rounded-control border border-border px-3 text-ui font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
      >
        Menu
        <svg viewBox="0 0 20 20" className="size-3.5 fill-none stroke-current" strokeWidth="2" aria-hidden>
          <path d={open ? "M5 5l10 10M15 5L5 15" : "M3 6h14M3 14h14"} />
        </svg>
      </button>
      {open ? (
        <div
          id={id}
          className="absolute right-0 top-12 z-40 flex w-60 flex-col gap-1 rounded-card border border-border bg-surface-2 p-2 shadow-[0_24px_60px_-12px_rgba(0,0,0,0.7)]"
        >
          {NAV.map(({ href, label }) => (
            <Link
              key={href}
              href={href}
              onClick={() => setOpen(false)}
              className="rounded-row px-3 py-3 text-body text-foreground hover:bg-surface"
            >
              {label}
            </Link>
          ))}
          <Link
            href="/#join"
            onClick={() => setOpen(false)}
            className="mt-1 rounded-control bg-accent-fill px-3 py-3 text-center text-body font-semibold text-on-accent"
          >
            Request access
          </Link>
        </div>
      ) : null}
    </div>
  );
}
