import { cn } from "@/lib/cn";

/**
 * The circular profile picture. Mock-only: initials on an accent-tinted disc,
 * which is also what the real thing falls back to with no photo. `ring` draws
 * the accent ring the tab bar uses for "this is the screen you are on".
 */
export function MockAvatar({
  initials,
  size = 28,
  ring = false,
  className,
}: {
  initials: string;
  size?: number;
  ring?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex flex-none items-center justify-center rounded-full bg-accent-fill/25 font-semibold text-foreground",
        ring && "ring-2 ring-accent-fill ring-offset-2 ring-offset-surface",
        className,
      )}
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.4)) }}
    >
      {initials}
    </span>
  );
}
