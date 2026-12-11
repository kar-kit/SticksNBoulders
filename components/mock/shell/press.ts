/**
 * Mock-only press state for anything tappable: a 3% give and a surface tint in
 * 150ms ease-out, so a thumb gets proof of contact inside 100ms of landing.
 * The scale is motion-safe; the tint still answers under reduced motion.
 */
export const PRESS =
  "transition-[scale,background-color,color,opacity] duration-150 ease-out [-webkit-tap-highlight-color:transparent] motion-safe:active:scale-[0.97] active:bg-surface-2";
