import Image from "next/image";
import type { CSSProperties } from "react";
import { COACH, FOUNDER, FOUNDING_PRICE, REVIEWED, REVIEWED_AS_OF, VAT_NOTE } from "@/lib/marketing/config";
import { FOCUS } from "./blocks";
import { ClipRamp } from "./clip-ramp";
import { RequestAccessForm } from "./request-access-form";

/**
 * The first screen. It has one job: get a coach to leave an email.
 *
 * Left: who it is for and what changes, the form, and the one piece of proof
 * the product has: a working coach and his athlete use it for real training.
 * Right: that proof itself, three real squat clips from one session with the
 * coach's own comment under each (see clip-ramp.tsx).
 *
 * The headline names the audience and the thing being replaced; the earlier
 * "Sticks to boulders" line was a brand idea, not an answer to "what is this",
 * and it now lives in the progression section further down.
 *
 * Everything decorative is aria-hidden and only moves when the visitor has not
 * asked for less motion; with motion off the page is the finished still.
 */

const CSS = `
@media (prefers-reduced-motion: no-preference){
@keyframes hero-rise{from{opacity:0;transform:translateY(28px)}to{opacity:1;transform:none}}
.hero-rise{animation:hero-rise 900ms cubic-bezier(0.2,0,0,1) both;animation-delay:var(--d,0ms)}
@keyframes hero-cue{0%,100%{transform:translateY(0)}50%{transform:translateY(5px)}}
.hero-cue{animation:hero-cue 2s ease-in-out infinite}
@keyframes hero-live{0%,100%{opacity:1}50%{opacity:.35}}
.hero-live{animation:hero-live 2s ease-in-out infinite}
}
`;

function Backdrop() {
  return (
    <div className="pointer-events-none absolute inset-0 -z-10 overflow-hidden" aria-hidden>
      <div className="absolute -right-32 -top-40 size-[44rem] rounded-full bg-accent-fill/15 blur-[130px]" />
      <div className="absolute -bottom-48 -left-40 size-[34rem] rounded-full bg-accent-pressed/15 blur-[130px]" />
      <div className="absolute inset-0 opacity-30 [background-image:linear-gradient(to_right,var(--border)_1px,transparent_1px),linear-gradient(to_bottom,var(--border)_1px,transparent_1px)] [background-size:56px_56px] [mask-image:radial-gradient(70%_60%_at_30%_30%,black,transparent)]" />
    </div>
  );
}

export function Hero() {
  const rise = (d: number) => ({ "--d": `${d}ms` }) as CSSProperties;

  return (
    <div className="relative isolate">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <Backdrop />

      <section className="mx-auto grid max-w-6xl items-center gap-16 px-5 pb-24 pt-8 sm:px-8 lg:min-h-[calc(100svh-4rem)] lg:grid-cols-[1.08fr_0.92fr] lg:gap-14 lg:pb-20 lg:pt-4">
        <div id="join" className="scroll-mt-24">
          <p
            className="hero-rise m-0 inline-flex items-center gap-2 rounded-chip border border-border bg-surface/70 px-3 py-2 font-mono text-meta uppercase tracking-[0.12em] text-muted"
            style={rise(0)}
          >
            <span className="hero-live size-1.5 rounded-full bg-success" aria-hidden />
            Private beta · Built and tested by a coach and his lifter
          </p>

          <h1 className="m-0 mt-6 text-[44px] font-semibold leading-[1] tracking-[-0.035em] sm:text-[60px] lg:text-[54px] xl:text-[60px]">
            <span className="hero-rise block" style={rise(80)}>
              Coach powerlifting.
            </span>
            <span
              className="hero-rise block bg-gradient-to-r from-accent-fill to-pr bg-clip-text pb-2 text-transparent"
              style={rise(200)}
            >
              Not spreadsheets.
            </span>
          </h1>

          <p className="hero-rise m-0 mt-6 max-w-lg text-subtitle text-muted sm:text-[19px] sm:leading-[1.5]" style={rise(340)}>
            Program in percentages, RPE or fixed loads. Athletes log offline in the gym. Every clip lands in one review
            queue, next to the set it came from.
          </p>

          <div className="hero-rise mt-9 max-w-xl" style={rise(460)}>
            <RequestAccessForm source="hero" />
          </div>

          <div
            className="hero-rise mt-9 flex max-w-xl items-start gap-4 rounded-card border border-border bg-surface/70 p-4 sm:p-5"
            style={rise(560)}
          >
            <div className="flex shrink-0 -space-x-3" aria-hidden>
              <Image
                src="/marketing/photos/coach.webp"
                alt=""
                width={56}
                height={56}
                className="size-14 rounded-full border-2 border-surface object-cover"
              />
              <Image
                src="/marketing/photos/joey-avatar.webp"
                alt=""
                width={56}
                height={56}
                className="size-14 rounded-full border-2 border-surface object-cover"
              />
            </div>
            <p className="m-0 text-ui text-muted">
              <span className="text-foreground">
                {COACH.name} coaches. {FOUNDER.name} lifts.
              </span>{" "}
              As of {REVIEWED_AS_OF}, Ruairi has reviewed {REVIEWED} of Joey’s training clips in it since mid-October, comment by comment.
              Not an AI. It never writes your program.
            </p>
          </div>

          <dl className="hero-rise m-0 mt-6 grid max-w-xl grid-cols-3 gap-4" style={rise(640)}>
            {[
              [`£${FOUNDING_PRICE}`, "a month for as long as you stay subscribed"],
              ["Free", "for every athlete"],
              ["Offline", "logging in the gym"],
            ].map(([figure, label]) => (
              <div key={figure}>
                <dt className="text-value-sm font-semibold">{figure}</dt>
                <dd className="m-0 mt-1 text-caption text-muted">{label}</dd>
              </div>
            ))}
          </dl>
          <p className="hero-rise m-0 mt-3 text-caption text-muted-2" style={rise(700)}>
            {VAT_NOTE}
          </p>
        </div>

        <div className="hero-rise relative mx-auto w-full max-w-[30rem] lg:max-w-none" style={rise(300)}>
          <ClipRamp />
          <p className="m-0 mt-3 text-center font-mono text-meta uppercase tracking-[0.1em] text-muted-2">
            Real clips and comments from the live app
          </p>
        </div>
      </section>

      <a
        href="#how"
        className={`absolute bottom-6 left-1/2 hidden -translate-x-1/2 flex-col items-center gap-2 font-mono text-meta uppercase tracking-[0.14em] text-muted-2 hover:text-foreground xl:flex ${FOCUS}`}
      >
        See how it works
        <svg viewBox="0 0 24 24" className="hero-cue size-4 fill-none stroke-current" strokeWidth="2" aria-hidden>
          <path d="M6 9l6 6 6-6" />
        </svg>
      </a>
    </div>
  );
}
