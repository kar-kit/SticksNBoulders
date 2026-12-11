"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { BackButton } from "@/components/ui/back-button";
import { Switch } from "@/components/ui/switch";
import { ChevronIcon } from "@/components/ui/settings-icons";

/**
 * The parts Me and its sub-pages are built from: a titled group of rows, rows
 * with a leading icon in a tinted tile, and the header with the shared back
 * button. Athlete screens only (they sit inside `athlete-motion`), so the
 * motion utilities are used bare.
 *
 * Every row is at least 52px tall and every control inside one is 44px or
 * more. State is never colour alone: a switch row says "On" or "Off" in words
 * when it matters, and a danger row is bold as well as red.
 */

/** A tint and a 1% give on press; the tint still answers under reduced motion. */
const ROW_PRESS = "transition-control press-wide active:bg-surface-2 [-webkit-tap-highlight-color:transparent]";

const ROW = "flex min-h-[52px] w-full items-center gap-3 px-3.5 py-2 text-left";
const FOCUS = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line";

/** The small rounded tile a row's icon sits in. `danger` turns the glyph red. */
export function IconTile({
  children,
  danger = false,
  className,
}: {
  children: ReactNode;
  danger?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-8 flex-none items-center justify-center rounded-row bg-surface-2",
        danger ? "text-danger-line" : "text-muted",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** A mono caption above a bordered container of rows. */
export function Group({
  label,
  children,
  note,
  id,
  className,
}: {
  label?: string;
  children: ReactNode;
  note?: ReactNode;
  id?: string;
  className?: string;
}) {
  return (
    <section id={id} aria-label={label} className={cn("flex scroll-mt-4 flex-col gap-2", className)}>
      {label ? <h2 className="m-0 font-mono text-label uppercase text-muted-2">{label}</h2> : null}
      <div className="flex flex-col divide-y divide-border overflow-hidden rounded-control border border-border bg-surface">
        {children}
      </div>
      {note ? <p className="m-0 text-caption text-muted">{note}</p> : null}
    </section>
  );
}

/** A tappable row, a link or a button, with a right-hand hint and a chevron. */
export function NavRow({
  href,
  label,
  hint,
  onClick,
  expanded,
  icon,
  danger = false,
  external = false,
}: {
  href?: string;
  label: string;
  hint?: string;
  onClick?: () => void;
  expanded?: boolean;
  icon?: ReactNode;
  danger?: boolean;
  /** A `mailto:` or off-site address: a plain anchor, not a client navigation. */
  external?: boolean;
}) {
  const inner = (
    <>
      {icon ? <IconTile danger={danger}>{icon}</IconTile> : null}
      <span className={cn("min-w-0 flex-1 text-body", danger && "font-semibold text-danger-line")}>{label}</span>
      {hint ? <span className="text-ui text-muted">{hint}</span> : null}
      <ChevronIcon className={cn("flex-none text-muted-2", expanded && "rotate-90")} />
    </>
  );
  const className = cn(ROW, ROW_PRESS, FOCUS);
  if (href && external) {
    return (
      <a href={href} className={className}>
        {inner}
      </a>
    );
  }
  if (href) {
    return (
      <Link href={href} className={className}>
        {inner}
      </Link>
    );
  }
  return (
    <button type="button" onClick={onClick} aria-expanded={expanded} className={className}>
      {inner}
    </button>
  );
}

/** A non-navigating row: label left, value right. */
export function ValueRow({ label, value, icon }: { label: ReactNode; value: ReactNode; icon?: ReactNode }) {
  return (
    <div className={ROW}>
      {icon ? <IconTile>{icon}</IconTile> : null}
      <span className="flex-1 text-body">{label}</span>
      <span className="text-ui text-muted">{value}</span>
    </div>
  );
}

/** A row with a title, optional hint and status line, and a switch. The whole row is the label. */
export function SwitchRow({
  label,
  hint,
  checked,
  onChange,
  icon,
  status,
  disabled,
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  onChange: () => void;
  icon?: ReactNode;
  /** A worded on/off line under the hint, for settings where the state matters. */
  status?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={cn(ROW, "min-h-14 cursor-pointer py-2.5", disabled && "cursor-default")}>
      {icon ? <IconTile>{icon}</IconTile> : null}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-body">{label}</span>
        {hint ? <span className="text-caption text-muted">{hint}</span> : null}
        {status ? <span className="mt-0.5 font-mono text-label uppercase">{status}</span> : null}
      </span>
      <Switch checked={checked} onChange={onChange} disabled={disabled} />
    </label>
  );
}

/** A row holding custom content (a paragraph, fields, a button) with an optional leading tile. */
export function ContentRow({
  icon,
  children,
  className,
}: {
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-start gap-3 px-3.5 py-3", className)}>
      {icon ? <IconTile>{icon}</IconTile> : null}
      <div className="flex min-w-0 flex-1 flex-col gap-2">{children}</div>
    </div>
  );
}

/** Sub-page header: the shared back button and a title, with an optional right-hand slot. */
export function SubHeader({ title, right }: { title: string; right?: ReactNode }) {
  return (
    <header className="-mt-2 flex min-h-[44px] items-center gap-1">
      <BackButton />
      <h1 className="m-0 min-w-0 flex-1 text-display font-semibold">{title}</h1>
      {right}
    </header>
  );
}
