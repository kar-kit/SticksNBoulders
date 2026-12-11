"use client";

import { useEffect, useState } from "react";

/**
 * Mock-only bottom sheet. A scrim you can tap, a sheet that slides up in 250ms
 * and stays above the on-screen keyboard: on iOS a fixed element sits behind
 * the keyboard, so the bottom offset follows visualViewport, and the sheet's
 * height is capped to what the keyboard leaves. Safe-area padding at the foot.
 */
function useKeyboardInset() {
  const [inset, setInset] = useState({ bottom: 0, height: 0 });
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const sync = () =>
      setInset({ bottom: Math.max(0, window.innerHeight - vv.height - vv.offsetTop), height: vv.height });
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

export function BottomSheet({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const { bottom, height } = useKeyboardInset();
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(true));
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50" role="presentation">
      <button
        type="button"
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
        className={`absolute inset-0 bg-black/60 transition-opacity duration-200 ease-out ${shown ? "opacity-100" : "opacity-0"}`}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={`pb-safe absolute inset-x-0 mx-auto flex w-full max-w-[430px] flex-col overflow-y-auto rounded-t-card border border-b-0 border-border bg-surface px-4 pt-3 transition-transform duration-[250ms] ease-out motion-reduce:transition-none ${shown ? "translate-y-0" : "translate-y-full"}`}
        style={{ bottom, maxHeight: height ? height - 16 : "92dvh" }}
      >
        <div className="mx-auto mb-3 h-1 w-10 flex-none rounded-full bg-border" aria-hidden />
        {children}
        <div className="h-4 flex-none" />
      </div>
    </div>
  );
}
