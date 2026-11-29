import Image from "next/image";
import type { ReactNode } from "react";
import { ATHLETE_CAP, FOUNDING_PRICE, LIST_PRICE, TESTIMONIAL, VAT_NOTE } from "@/lib/marketing/config";
import type { Faq } from "@/lib/marketing/faq";

/** Pieces every public page is built from. */

export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent-line";

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="m-0 font-mono text-meta uppercase tracking-[0.14em] text-accent-fill">{children}</p>;
}

export function Section({
  id,
  eyebrow,
  title,
  children,
  tone = "plain",
}: {
  id?: string;
  eyebrow?: string;
  title: string;
  children?: ReactNode;
  tone?: "plain" | "raised";
}) {
  return (
    <section
      id={id}
      className={`border-t border-border py-16 sm:py-24 ${tone === "raised" ? "bg-surface/40" : ""}`}
      aria-labelledby={id ? `${id}-h` : undefined}
    >
      <div className="mx-auto max-w-6xl px-5 sm:px-8">
        {eyebrow ? <Eyebrow>{eyebrow}</Eyebrow> : null}
        <h2
          id={id ? `${id}-h` : undefined}
          className={`m-0 max-w-3xl text-[32px] font-semibold leading-[1.1] tracking-[-0.02em] sm:text-[44px] ${eyebrow ? "mt-4" : ""}`}
        >
          {title}
        </h2>
        {children}
      </div>
    </section>
  );
}

/**
 * A raised panel for the feature grid. Screens are allowed to bleed off its
 * edge (it clips), which is what stops a long page reading as a stack of
 * identical rows.
 */
export function Card({ children, className = "", glow = "tr" }: { children: ReactNode; className?: string; glow?: "tr" | "bl" | "none" }) {
  return (
    <div
      className={`relative isolate h-full overflow-hidden rounded-card border border-border bg-gradient-to-b from-surface to-surface/50 ${className}`}
    >
      {glow !== "none" ? (
        <div
          className={`pointer-events-none absolute -z-10 size-72 rounded-full bg-accent-fill/[0.12] blur-[90px] ${
            glow === "tr" ? "-right-16 -top-24" : "-bottom-24 -left-16"
          }`}
          aria-hidden
        />
      ) : null}
      {children}
    </div>
  );
}

/** "01 Program": the step number and its name, in the one place it is repeated. */
export function Step({ n, children }: { n: string; children: ReactNode }) {
  return (
    <p className="m-0 flex items-center gap-3 font-mono text-meta uppercase tracking-[0.14em] text-accent-fill">
      <span className="grid h-6 min-w-6 place-items-center rounded-chip border border-accent-line px-1.5 text-muted">{n}</span>
      {children}
    </p>
  );
}

/** Soft colour behind a section, so neighbouring blocks share one ground. */
export function Glow({ className = "" }: { className?: string }) {
  return (
    <div className={`pointer-events-none absolute inset-0 -z-10 overflow-hidden ${className}`} aria-hidden>
      <div className="absolute left-1/2 top-0 size-[46rem] -translate-x-1/2 rounded-full bg-accent-fill/[0.10] blur-[140px]" />
      <div className="absolute -right-40 bottom-0 size-[30rem] rounded-full bg-accent-pressed/[0.14] blur-[120px]" />
    </div>
  );
}

export function Point({ children }: { children: ReactNode }) {
  return <p className="m-0 text-body text-muted">{children}</p>;
}

export function Caption({ children, center = false }: { children: ReactNode; center?: boolean }) {
  return <p className={`m-0 mt-4 font-mono text-meta text-muted-2 ${center ? "text-center" : ""}`}>{children}</p>;
}

/**
 * A photograph on the dark page. The shots are bright, white-walled gym
 * pictures, so each one gets a hairline border and a bottom fade into the page
 * colour: it reads as a window onto the platform, not a sticker.
 */
export function Photo({
  src,
  alt,
  ratio = "aspect-[4/5]",
  sizes,
  priority = false,
  caption,
  className = "",
  position = "object-center",
  captionEnd = false,
}: {
  src: string;
  alt: string;
  ratio?: string;
  sizes: string;
  priority?: boolean;
  caption?: string;
  className?: string;
  position?: string;
  /** Right-align the caption, for a photo with something laid over its left edge. */
  captionEnd?: boolean;
}) {
  return (
    <figure className={`relative m-0 overflow-hidden rounded-card border border-border bg-surface ${className}`}>
      <div className={`relative ${ratio}`}>
        <Image src={src} alt={alt} fill sizes={sizes} priority={priority} className={`object-cover ${position}`} />
        {caption ? (
          <>
            <div className="absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-background/90 to-transparent" aria-hidden />
            <figcaption
              className={`absolute inset-x-0 bottom-0 p-4 font-mono text-meta uppercase tracking-[0.1em] text-foreground sm:p-5 ${captionEnd ? "text-right" : ""}`}
            >
              {caption}
            </figcaption>
          </>
        ) : null}
      </div>
    </figure>
  );
}

export function PricingCards({ stacked = false }: { stacked?: boolean }) {
  return (
    <>
    <div className={`mt-10 grid gap-5 ${stacked ? "" : "max-w-3xl sm:grid-cols-2"}`}>
      <div className="rounded-card border border-accent-line bg-surface p-7">
        <p className="m-0 font-mono text-meta uppercase tracking-[0.12em] text-accent-fill">Founding coach</p>
        <p className="m-0 mt-4 flex items-baseline gap-2">
          <span className="text-[56px] font-semibold leading-none tracking-[-0.02em]">£{FOUNDING_PRICE}</span>
          <span className="text-body text-muted">per month</span>
        </p>
        <p className="m-0 mt-3 text-ui text-muted">
          Your price stays at £{FOUNDING_PRICE} for as long as you stay subscribed. For the first coaches in, while the product is still being shaped around them.
        </p>
      </div>
      <div className="rounded-card border border-border bg-surface p-7">
        <p className="m-0 font-mono text-meta uppercase tracking-[0.12em] text-muted">After launch</p>
        <p className="m-0 mt-4 flex items-baseline gap-2">
          <span className="text-[56px] font-semibold leading-none tracking-[-0.02em]">£{LIST_PRICE}</span>
          <span className="text-body text-muted">per month</span>
        </p>
        <p className="m-0 mt-3 text-ui text-muted">The standard price for coaches who join after the founding coaches.</p>
      </div>
    </div>
    <p className="m-0 mt-4 text-ui text-muted">{VAT_NOTE}</p>
    </>
  );
}

/** Ruairi's own words, in quotation marks, with who he is and how he is connected. Text lives in config. */
export function Testimonial() {
  return (
    <figure className="relative m-0 max-w-3xl rounded-card border border-accent-line bg-surface p-7 sm:p-9">
      <blockquote className="m-0 text-[22px] font-medium leading-[1.35] tracking-[-0.01em] sm:text-[26px]">
        &ldquo;{TESTIMONIAL.quote}&rdquo;
      </blockquote>
      <figcaption className="mt-5">
        <span className="block font-mono text-meta uppercase tracking-[0.1em] text-accent-fill">{TESTIMONIAL.attribution}</span>
        <span className="mt-2 block text-ui text-muted">{TESTIMONIAL.connection}</span>
      </figcaption>
    </figure>
  );
}

export const INCLUDED = [
  `Up to ${ATHLETE_CAP} athletes per coach on one flat price. No per-athlete arithmetic.`,
  "Program editor: percent, RPE, fixed load and free text in the same session.",
  "Offline athlete logger, with a rest timer and suggested next-set loads.",
  "Video attached to the set, one review queue, threaded replies and push notifications.",
  "Bodyweight, estimated maxes and DOTS, built up as athletes log.",
  "CSV export of every set and session, any time.",
];

/** Native <details>: keyboard and screen-reader behaviour for free, no script. */
export function FaqList({ items }: { items: Faq[] }) {
  return (
    <div className="mt-10 max-w-3xl divide-y divide-border border-y border-border">
      {items.map(({ q, a }) => (
        <details key={q} className="group py-5">
          <summary
            className={`flex cursor-pointer list-none items-start justify-between gap-6 text-title font-semibold [&::-webkit-details-marker]:hidden ${FOCUS}`}
          >
            {q}
            <span
              aria-hidden
              className="mt-1 grid size-5 shrink-0 place-items-center text-accent-fill transition-transform group-open:rotate-45"
            >
              <svg viewBox="0 0 20 20" className="size-4 fill-none stroke-current" strokeWidth="2">
                <path d="M10 3v14M3 10h14" />
              </svg>
            </span>
          </summary>
          <p className="m-0 mt-3 max-w-2xl text-body text-muted">{a}</p>
        </details>
      ))}
    </div>
  );
}

export function FaqJsonLd({ items }: { items: Faq[] }) {
  const data = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map(({ q, a }) => ({
      "@type": "Question",
      name: q,
      acceptedAnswer: { "@type": "Answer", text: a },
    })),
  };
  // Static, server-built JSON: React would escape the quotes inside a text child.
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }} />;
}
