"use client";

import Link from "next/link";
import { useEffect, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { ClipboardIcon } from "@/components/mock/shell/mock-icons";
import { ArrowLeftIcon, IconTile } from "./me-icons";
import { useMeState } from "./me-state";

/** Shared pieces for the mock Me screens. Static, token-styled, 44px+ targets. */

/**
 * Press feedback for a full-width row: a tint and a 1% give, in at 90ms and out
 * at 120ms, ease-out. Scale is motion-gated by `press-wide`; the tint still
 * answers under reduced motion.
 */
const ROW_PRESS =
  "transition-control press-wide active:bg-surface-2 [-webkit-tap-highlight-color:transparent]";

export function Chevron({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("flex-none", className)}
    >
      <path d="M6 3.5 10.5 8 6 12.5" />
    </svg>
  );
}

/** The Coach mode chip, same size and style as Home's. */
export function CoachChip() {
  return (
    <Link
      href="/mock/coach-mode"
      className="athlete:tap active:bg-surface flex h-[44px] flex-none items-center gap-2 rounded-chip border border-border px-3 text-ui text-muted"
    >
      <ClipboardIcon width={16} height={16} />
      Coach mode
    </Link>
  );
}

/** Title on the left, optional right-hand slot. */
export function MeTitle({ title, right }: { title: string; right?: ReactNode }) {
  return (
    <header className="-mt-2 flex min-h-[44px] items-center justify-between gap-3">
      <h1 className="m-0 text-display font-semibold">{title}</h1>
      {right}
    </header>
  );
}

/** The one back button every Me sub-page uses: 44x44, arrow, labelled, with a press state. */
export function BackButton({ href = "/mock/me", label = "Back to Me" }: { href?: string; label?: string }) {
  const { withState } = useMeState();
  return (
    <Link
      href={withState(href)}
      aria-label={label}
      className="athlete:tap -ml-3 flex size-11 flex-none items-center justify-center rounded-full text-muted active:bg-surface-2 active:text-foreground"
    >
      <ArrowLeftIcon />
    </Link>
  );
}

/** Sub-page header: the shared back button and a title. */
export function SubHeader({ title }: { title: string }) {
  return (
    <header className="-mt-2 flex min-h-[44px] items-center gap-1">
      <BackButton />
      <h1 className="m-0 text-display font-semibold">{title}</h1>
    </header>
  );
}

/** A labelled group: mono caption above a bordered container of rows. */
export function Group({
  label,
  children,
  note,
}: {
  label?: string;
  children: ReactNode;
  note?: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      {label ? (
        <h2 className="m-0 font-mono text-label uppercase text-muted-2">{label}</h2>
      ) : null}
      <div className="flex flex-col divide-y divide-border overflow-hidden rounded-control border border-border bg-surface">
        {children}
      </div>
      {note ? <p className="m-0 text-caption text-muted">{note}</p> : null}
    </section>
  );
}

const ROW = "flex min-h-[52px] w-full items-center gap-3 px-3.5 py-2 text-left";

/** A tappable row with a right-hand hint and a chevron. */
export function NavRow({
  href,
  label,
  hint,
  onClick,
  expanded,
  icon,
  danger = false,
}: {
  href?: string;
  label: string;
  hint?: string;
  onClick?: () => void;
  expanded?: boolean;
  icon?: ReactNode;
  danger?: boolean;
}) {
  const { withState } = useMeState();
  const inner = (
    <>
      {icon ? <IconTile danger={danger}>{icon}</IconTile> : null}
      <span className={cn("min-w-0 flex-1 text-body", danger && "font-semibold text-danger-line")}>{label}</span>
      {hint ? <span className="text-ui text-muted">{hint}</span> : null}
      <Chevron className={cn("text-muted-2", expanded && "rotate-90")} />
    </>
  );
  if (href) {
    return (
      <Link href={withState(href)} className={cn(ROW, ROW_PRESS)}>
        {inner}
      </Link>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={expanded}
      className={cn(ROW, ROW_PRESS)}
    >
      {inner}
    </button>
  );
}

/** A non-navigating row: label left, value right. */
export function ValueRow({ label, value, icon }: { label: string; value: ReactNode; icon?: ReactNode }) {
  return (
    <div className={ROW}>
      {icon ? <IconTile>{icon}</IconTile> : null}
      <span className="flex-1 text-body">{label}</span>
      <span className="text-body text-muted">{value}</span>
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="group -m-2 flex h-11 w-[60px] flex-none items-center justify-center [-webkit-tap-highlight-color:transparent]"
    >
      {/* Colour, and a knob that moves by transform only: 150ms ease-out. The
          global reduced-motion floor zeroes the duration. Pressed: the knob
          stretches toward the side it is about to travel to. */}
      <span
        className={cn(
          "relative h-[28px] w-[46px] rounded-full border transition-colors duration-150 ease-out motion-reduce:transition-none",
          "group-active:brightness-90",
          checked ? "border-accent-fill bg-accent-fill" : "border-border bg-surface-2",
        )}
      >
        <span
          className={cn(
            "absolute left-[3px] top-[3px] size-5 rounded-full",
            "transition-[translate,scale,background-color] duration-150 ease-out motion-reduce:transition-none",
            "group-active:scale-x-[1.25]",
            checked ? "translate-x-[18px] bg-on-accent origin-right" : "translate-x-0 bg-muted origin-left",
          )}
        />
      </span>
    </button>
  );
}

/** A row with a title, optional one-line hint, and a switch on the right. */
export function SwitchRow({
  label,
  hint,
  checked,
  onChange,
  icon,
  status,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  icon?: ReactNode;
  /** A clearly worded on/off line under the hint, for settings where the state matters. */
  status?: ReactNode;
}) {
  return (
    <div className={cn(ROW, "py-2.5")}>
      {icon ? <IconTile>{icon}</IconTile> : null}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-body">{label}</span>
        {hint ? <span className="text-caption text-muted">{hint}</span> : null}
        {status ? <span className="mt-0.5 font-mono text-label uppercase">{status}</span> : null}
      </span>
      <Switch checked={checked} onChange={onChange} label={label} />
    </div>
  );
}

/** A segmented two-way choice, for sex and units. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: readonly T[];
  onChange: (next: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-chip border border-border p-0.5">
      {options.map((option) => {
        const active = option === value;
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option)}
            className={cn(
              "athlete:tap h-11 min-w-[60px] rounded-chip px-3 text-ui active:brightness-90",
              active ? "bg-accent-fill font-semibold text-on-accent" : "text-muted",
            )}
          >
            {option}
          </button>
        );
      })}
    </div>
  );
}

/** A custom row body (fields, segmented controls) with a leading icon tile. */
export function IconRow({
  icon,
  label,
  children,
  htmlFor,
}: {
  icon: ReactNode;
  label: string;
  children: ReactNode;
  htmlFor?: string;
}) {
  return (
    <div className="flex min-h-[52px] items-center gap-3 px-3.5 py-2">
      <IconTile>{icon}</IconTile>
      {htmlFor ? (
        <label htmlFor={htmlFor} className="text-body">
          {label}
        </label>
      ) : (
        <span className="text-body">{label}</span>
      )}
      <span className="flex min-w-0 flex-1 justify-end">{children}</span>
    </div>
  );
}

/** A bottom sheet inside the phone column: scrim, rise-in, Escape and scrim tap close it. */
export function BottomSheet({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50">
      <button
        type="button"
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 bg-background/70 motion-safe:animate-fade-in"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="absolute inset-x-0 bottom-0 mx-auto flex w-full max-w-[430px] flex-col gap-2 rounded-t-card border border-b-0 border-border bg-surface px-4 pt-4 pb-[max(16px,env(safe-area-inset-bottom))] motion-safe:animate-sheet-in"
      >
        <h2 className="m-0 font-mono text-label uppercase text-muted-2">{title}</h2>
        {children}
      </div>
    </div>
  );
}

/** A full-width sheet action: 52px, press state, optional icon and danger tone. */
export function SheetAction({
  label,
  icon,
  danger = false,
  onClick,
  selected,
  note,
}: {
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  onClick: () => void;
  selected?: boolean;
  note?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={cn(
        "flex min-h-[52px] w-full items-center gap-3 rounded-control border px-3.5 py-2 text-left",
        ROW_PRESS,
        selected ? "border-accent-line bg-surface-2" : "border-border bg-surface",
      )}
    >
      {icon ? <IconTile danger={danger}>{icon}</IconTile> : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("text-body", danger && "font-semibold text-danger-line")}>{label}</span>
        {note ? <span className="text-caption text-muted">{note}</span> : null}
      </span>
    </button>
  );
}
