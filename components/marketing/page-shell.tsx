import type { ReactNode } from "react";
import { SiteFooter } from "./site-footer";
import { SiteHeader } from "./site-header";
import { StickyCta } from "./sticky-cta";

/** Header, footer and the phone sign-up bar around a public page's content. */
export function PageShell({ children, stickyCta = true }: { children: ReactNode; stickyCta?: boolean }) {
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <SiteHeader />
      <main>{children}</main>
      <SiteFooter />
      {stickyCta ? <StickyCta /> : null}
    </div>
  );
}

/** The opening block of an inner page: eyebrow, title, standfirst, optional aside. */
export function PageHero({
  eyebrow,
  title,
  children,
  aside,
}: {
  eyebrow: string;
  title: string;
  children?: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <section className="mx-auto grid max-w-6xl items-center gap-12 px-5 pb-20 pt-10 sm:px-8 sm:pt-16 lg:grid-cols-2 lg:gap-16">
      <div>
        <p className="m-0 font-mono text-meta uppercase tracking-[0.14em] text-accent-fill">{eyebrow}</p>
        <h1 className="m-0 mt-5 text-[40px] font-semibold leading-[1.02] tracking-[-0.03em] sm:text-[56px]">{title}</h1>
        {children ? <div className="mt-6 flex max-w-xl flex-col gap-4 text-subtitle text-muted">{children}</div> : null}
      </div>
      {aside ? <div className="mx-auto w-full max-w-md lg:max-w-none">{aside}</div> : null}
    </section>
  );
}

/** A closing sign-up block shared by the inner pages, with an optional photo beside it. */
export function JoinBlock({ title, lead, children, aside }: { title: string; lead: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="border-t border-border bg-surface/40 py-20 sm:py-28" aria-labelledby="join-h">
      <div
        className={`mx-auto max-w-6xl px-5 sm:px-8 ${aside ? "grid items-center gap-10 lg:grid-cols-[1fr_minmax(0,17rem)] lg:gap-16" : ""}`}
      >
        <div>
          <h2 id="join-h" className="m-0 max-w-3xl text-[32px] font-semibold leading-[1.1] tracking-[-0.02em] sm:text-[44px]">
            {title}
          </h2>
          <p className="m-0 mt-4 max-w-xl text-subtitle text-muted">{lead}</p>
          <div id="join-final" className="scroll-mt-24">
            {children}
          </div>
        </div>
        {aside ? <div className="mx-auto w-full max-w-xs lg:max-w-none">{aside}</div> : null}
      </div>
    </section>
  );
}
