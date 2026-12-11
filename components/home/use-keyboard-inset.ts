"use client";

import { useEffect, useState } from "react";

/**
 * How much of the layout viewport the on-screen keyboard covers.
 *
 * On iOS a fixed element sits behind the keyboard, because the keyboard shrinks
 * the visual viewport and not the layout one. A sheet that wants its Save
 * button above the keyboard pads its foot by this much. Zero where there is no
 * visualViewport, or no keyboard.
 */
export function useKeyboardInset(): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const sync = () => setInset(Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)));
    sync();
    vv.addEventListener("resize", sync);
    vv.addEventListener("scroll", sync);
    return () => {
      vv.removeEventListener("resize", sync);
      vv.removeEventListener("scroll", sync);
    };
  }, []);
  return inset;
}
