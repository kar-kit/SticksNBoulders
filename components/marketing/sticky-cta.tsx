"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { FOUNDING_PRICE } from "@/lib/marketing/config";

/**
 * The phone's thumb-reach sign-up. Phones are where the page is read first and
 * the form is two screens up by the third section, so a bar appears once both
 * on-page forms are out of view and goes again when the last one arrives.
 * Desktop has the header button and never sees it.
 */
const FORMS = ["join", "join-final"];

export function StickyCta() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    const targets = FORMS.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => el !== null);
    if (targets.length === 0 || typeof IntersectionObserver === "undefined") return;
    const inView = new Set<Element>();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) inView.add(e.target);
        else inView.delete(e.target);
      }
      setShow(inView.size === 0 && window.scrollY > 240);
    });
    targets.forEach((t) => io.observe(t));
    return () => io.disconnect();
  }, []);

  if (!show) return null;
  return (
    <div className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur md:hidden">
      <Link
        href="/#join-final"
        className="flex h-12 items-center justify-center gap-3 rounded-control bg-accent-fill text-action font-bold text-on-accent"
      >
        Request access
        <span className="font-mono text-meta font-medium opacity-80">£{FOUNDING_PRICE}/mo founding price</span>
      </Link>
    </div>
  );
}
