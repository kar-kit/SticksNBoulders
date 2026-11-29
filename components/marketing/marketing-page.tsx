import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { FAQS } from "@/lib/marketing/faq";
import { ATHLETE_CAP, FOUNDING_PRICE, SITE_NAME, SITE_URL } from "@/lib/marketing/config";
import {
  Caption,
  Card,
  Eyebrow,
  FaqJsonLd,
  FaqList,
  FOCUS,
  Glow,
  PricingCards,
  Section,
  Step,
  Testimonial,
} from "./blocks";
import { Hero } from "./hero";
import { HeroProgression } from "./hero-progression";
import { Live } from "./live";
import { LiveStyles, LogShot, PhoneDemo, ProgramShot, ReviewShot, RosterShot } from "./live-shots";
import { RequestAccessForm } from "./request-access-form";
import { SiteFooter } from "./site-footer";
import { SiteHeader } from "./site-header";
import { StickyCta } from "./sticky-cta";

/**
 * The public home page. Written for a powerlifting coach deciding whether this
 * is worth an evening, so it leads with what changes in the week, shows the
 * real product early, answers the switching objection head-on, and prices it
 * where it can be seen.
 *
 * Claims stay within what is live. Anything planned (group accounts, a
 * retention policy, billing, spreadsheet import) stays off the page or is
 * called out as not built; see SticksNBoulders HQ Build Plan section 13.
 */

const REAL = "Real screens from the app. The athletes are invented.";

const WEEK: { row: string; today: string; here: string }[] = [
  {
    row: "The program",
    today: "A spreadsheet you build and keep alive yourself. It is yours, and it is the thing that breaks.",
    here: "An editor that takes percent, RPE, a fixed load or free text in the same session. Copy a day or a week forward.",
  },
  {
    row: "Logging",
    today: "Athletes retype your numbers into whichever app logs fastest. What they actually did never reaches you.",
    here: "They log your prescribed session directly, offline in the gym, with a rest timer and a suggested next load.",
  },
  {
    row: "Form video",
    today: "Clips arrive in WhatsApp as essays, out of order, with no set attached.",
    here: "Every clip is attached to the set it came from, in one queue, with load, reps and RPE beside the bar path.",
  },
  {
    row: "Bodyweight",
    today: "Chased by message, week after week, a week before every meet.",
    here: "Logged by the athlete, trended for you, with DOTS worked out as they go.",
  },
  {
    row: "Your data",
    today: "Spread across three tools, none of which you control.",
    here: "One place, and every set and session exports to CSV whenever you want to leave.",
  },
];

function Showcase() {
  return (
    <section className="relative pb-24 pt-4 sm:pb-28" aria-label="The app">
      <Glow />
      <div className="mx-auto max-w-5xl px-5 sm:px-8">
        <Live reveal className="relative">
          <RosterShot />
          <div className="lv-float absolute -bottom-10 right-[-2%] w-[26%] min-w-[7.5rem] max-w-[14rem] sm:right-[-4%]">
            <PhoneDemo />
          </div>
        </Live>
        <Caption center>
          <span className="mt-16 block">{REAL}</span>
        </Caption>
      </div>
    </section>
  );
}

function Compare() {
  return (
    <Section eyebrow="The week as it runs today" title="Your program is in one place and your athletes' sets are in another.">
      <Live reveal className="mt-10">
        <div className="overflow-hidden rounded-card border border-border bg-surface/30">
          <div
            className="hidden grid-cols-[9rem_1fr_1fr] border-b border-border bg-surface/70 font-mono text-meta uppercase tracking-[0.12em] md:grid"
            aria-hidden
          >
            <span />
            <span className="px-6 py-3 text-muted-2">Spreadsheet, WhatsApp, a logging app</span>
            <span className="bg-accent-fill/[0.09] px-6 py-3 text-accent-fill">Sticks N Boulders</span>
          </div>
          <dl className="m-0 divide-y divide-border">
            {WEEK.map(({ row, today, here }) => (
              <div key={row} className="grid md:grid-cols-[9rem_1fr_1fr]">
                <dt className="px-6 pb-1 pt-5 text-title font-semibold md:py-5">{row}</dt>
                <dd className="m-0 px-6 py-2 text-body text-muted md:py-5">
                  <span className="mb-1 block font-mono text-meta uppercase tracking-[0.12em] text-muted-2 md:hidden">Today</span>
                  {today}
                </dd>
                <dd className="m-0 bg-accent-fill/[0.07] px-6 py-4 text-body text-foreground md:py-5">
                  <span className="mb-1 block font-mono text-meta uppercase tracking-[0.12em] text-accent-fill md:hidden">
                    Sticks N Boulders
                  </span>
                  {here}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </Live>
    </Section>
  );
}

const H3 = "m-0 mt-4 text-[26px] font-semibold leading-[1.1] tracking-[-0.02em] sm:text-[32px]";

const LOAD_TYPES: [string, string][] = [
  ["Fixed", "140 kg"],
  ["Percent", "82% of squat max"],
  ["RPE", "RPE 8"],
  ["Capped", "75%, stop at RPE 8"],
  ["Free text", "Pause 2s, one heavy single"],
];

function Pill({ children }: { children: ReactNode }) {
  return (
    <li className="rounded-chip border border-border bg-surface-2/60 px-2.5 py-1.5 text-caption text-muted">{children}</li>
  );
}

/**
 * The product, as one grid instead of four stacked sections. Each card carries a
 * live screenshot that bleeds off its edge, so the eye moves across and down
 * the page instead of down a column of identical rows.
 */
function Features() {
  return (
    <section id="how" className="relative scroll-mt-16 border-t border-border py-16 sm:py-24" aria-labelledby="how-h">
      <Glow />
      <div className="mx-auto max-w-6xl px-5 sm:px-8">
        <Eyebrow>One week, four screens</Eyebrow>
        <h2
          id="how-h"
          className="m-0 mt-4 max-w-3xl text-[32px] font-semibold leading-[1.1] tracking-[-0.02em] sm:text-[44px]"
        >
          Program it. Log it. Review it. Watch it move.
        </h2>

        <div className="mt-12 grid gap-5 lg:grid-cols-12">
          <Live reveal className="lg:col-span-7">
            <Card>
              <div className="flex h-full flex-col">
                <div className="p-6 sm:p-8">
                  <Step n="01">Program</Step>
                  <h3 className={H3}>Prescribe the way you already do.</h3>
                  <p className="m-0 mt-3 max-w-xl text-body text-muted">
                    Move between percentages, a fixed load and RPE inside one program. Cap a percentage by RPE for control,
                    or write free text when none of that fits. There is always a way out of the structure, so no reason to
                    reopen the spreadsheet.
                  </p>
                  <ul className="m-0 mt-5 flex list-none flex-wrap gap-2 p-0">
                    {LOAD_TYPES.map(([type, example]) => (
                      <Pill key={type}>
                        {type} <span className="font-mono text-accent-fill">{example}</span>
                      </Pill>
                    ))}
                  </ul>
                </div>
                <div className="mt-auto pl-6 sm:pl-8">
                  <div className="-mb-10 w-[116%]">
                    <ProgramShot />
                  </div>
                </div>
              </div>
            </Card>
          </Live>

          <Live reveal delay={120} className="lg:col-span-5">
            <Card glow="bl">
              <div className="flex h-full flex-col">
                <div className="p-6 sm:p-8">
                  <Step n="02">Log</Step>
                  <h3 className={H3}>A logger your athletes will open instead of the one they use now.</h3>
                  <p className="m-0 mt-3 text-body text-muted">
                    If logging is slower than the app they retype into, your data goes empty. So it types instead of hunting
                    through menus, suggests the next load and keeps working with no signal. Athletes join with your invite
                    code, so there is no login to manage.
                  </p>
                </div>
                <div className="mt-auto flex justify-center px-6 pt-2">
                  <div className="lv-float -mb-12 w-[62%] min-w-[11rem] max-w-[15rem]">
                    <LogShot />
                  </div>
                </div>
              </div>
            </Card>
          </Live>

          <Live reveal className="lg:col-span-12">
            <Card glow="bl">
              <div className="grid lg:grid-cols-[0.8fr_1.4fr] lg:items-center">
                <div className="p-6 sm:p-8 lg:py-12 lg:pr-0">
                  <Step n="03">Review</Step>
                  <h3 className={H3}>Every clip, with its set, in one queue.</h3>
                  <p className="m-0 mt-3 text-body text-muted">
                    Video is attached to the set it came from, so you read the load, reps and RPE next to the bar path
                    instead of a description of it. Reply on the clip. Bodyweight trends and DOTS build up as athletes log,
                    so you stop asking what anyone weighs.
                  </p>
                  <ul className="m-0 mt-5 flex list-none flex-wrap gap-2 p-0">
                    <Pill>Push notification on every clip</Pill>
                    <Pill>Replies on the set</Pill>
                    <Pill>Bodyweight and DOTS trends</Pill>
                  </ul>
                </div>
                <div className="px-6 pt-2 sm:px-8 lg:py-10 lg:pl-0 lg:pr-0">
                  <div className="-mb-10 lg:-mb-0 lg:-mr-[5%]">
                    <ReviewShot />
                  </div>
                </div>
              </div>
            </Card>
          </Live>

          <Live reveal className="lg:col-span-7">
            <Card glow="bl">
              <div className="p-6 sm:p-8">
                <Step n="04">Progress</Step>
                <h3 className={H3}>Twelve weeks, drawn as it happens.</h3>
                <p className="m-0 mt-3 max-w-xl text-body text-muted">
                  Every logged set updates the estimated max. You see the dip that explains a rough block and the week it
                  turns into a record, without asking anybody for a number. Small loads on the bar, boulders by week
                  twelve: that is the whole idea behind the name.
                </p>
                <div className="mt-6 rounded-card border border-border bg-background/50 p-4 sm:p-5">
                  <div className="mb-3 flex items-center justify-between font-mono text-meta uppercase tracking-[0.12em] text-muted-2">
                    <span>Twelve-week block · Squat</span>
                    <span>Sample data</span>
                  </div>
                  <HeroProgression />
                </div>
              </div>
            </Card>
          </Live>

          <Live reveal delay={120} className="lg:col-span-5">
            <Card>
              <div className="flex h-full flex-col p-6 sm:p-8">
                <Eyebrow>Position</Eyebrow>
                <h3 className={H3}>It does not coach anybody.</h3>
                <p className="m-0 mt-3 text-body text-muted">
                  Plenty of products promise to replace your coach with an AI. This is not one. Squat, bench, deadlift and
                  RPE are the product, not tags on a generic fitness app. It takes the admin off your plate so the time
                  goes on coaching.
                </p>
                <ul className="m-0 mt-6 flex list-none flex-col gap-3 p-0 text-body">
                  {[
                    "Never writes your program",
                    "Never overrules your call",
                    "Your log exports to CSV, so it is never locked in",
                  ].map((t) => (
                    <li key={t} className="flex items-start gap-3">
                      <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-success text-[11px] font-bold text-on-accent" aria-hidden>
                        ✓
                      </span>
                      {t}
                    </li>
                  ))}
                </ul>
                <Link
                  href="/about"
                  className={`mt-6 inline-flex items-center gap-2 text-ui font-semibold text-accent-fill hover:underline ${FOCUS}`}
                >
                  Why it was built
                  <svg viewBox="0 0 20 20" className="size-4 fill-none stroke-current" strokeWidth="2" aria-hidden>
                    <path d="M4 10h12M11 5l5 5-5 5" />
                  </svg>
                </Link>
                <div className="relative mt-6 min-h-52 flex-1 overflow-hidden rounded-row border border-border">
                  <Image
                    src="/marketing/photos/deadlift-lockout.webp"
                    alt="A deadlift locked out, chalk on the legs, loaded red plates either side."
                    fill
                    sizes="(min-width: 1024px) 440px, 100vw"
                    className="object-cover object-[50%_25%]"
                  />
                  <div className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-surface/90 to-transparent" aria-hidden />
                </div>
              </div>
            </Card>
          </Live>
        </div>
      </div>
    </section>
  );
}

function Platform() {
  return (
    <section className="border-t border-border" aria-labelledby="platform-h">
      <div className="mx-auto grid max-w-6xl items-center gap-10 px-5 py-16 sm:px-8 sm:py-24 lg:grid-cols-2 lg:gap-16">
        <div className="max-w-lg">
          <Eyebrow>Built on the platform</Eyebrow>
          <h2 id="platform-h" className="m-0 mt-4 text-[32px] font-semibold leading-[1.1] tracking-[-0.02em] sm:text-[44px]">
            Made by a lifter who competes.
          </h2>
          <p className="m-0 mt-4 text-body text-muted">
            I wrote this because the tools my coach and I were using got in the way of the training. He reads the
            clips, I log the sets, and whatever breaks gets fixed that week.
          </p>
          <Link href="/about" className={`mt-6 inline-flex items-center gap-2 text-ui font-semibold text-accent-fill hover:underline ${FOCUS}`}>
            Read the story
            <svg viewBox="0 0 20 20" className="size-4 fill-none stroke-current" strokeWidth="2" aria-hidden>
              <path d="M4 10h12M11 5l5 5-5 5" />
            </svg>
          </Link>
        </div>
        <div className="relative mx-auto aspect-[4/5] w-full max-w-md overflow-hidden rounded-card border border-border lg:max-w-none">
          <Image
            src="/marketing/photos/squat-bottom.webp"
            alt="The founder at the bottom of a competition squat in a belt, knee sleeves and wrist wraps, spotters crouched either side and a loaded bar across the back."
            fill
            sizes="(min-width: 1024px) 560px, (min-width: 448px) 448px, 100vw"
            className="object-cover object-[50%_62%]"
          />
          <div className="absolute inset-x-0 bottom-0 h-1/4 bg-gradient-to-t from-background/60 to-transparent" aria-hidden />
        </div>
      </div>
    </section>
  );
}

const H2 = "m-0 mt-4 text-[30px] font-semibold leading-[1.1] tracking-[-0.02em] sm:text-[38px]";

export function MarketingPage() {
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <LiveStyles />
      <SiteHeader />
      <Hero />

      <main>
        <Showcase />
        <Compare />
        <Features />
        <Platform />

        <section className="relative border-t border-border py-16 sm:py-24" aria-label="What a coach says">
          <div className="mx-auto max-w-6xl px-5 sm:px-8">
            <Live reveal>
              <Testimonial />
            </Live>
          </div>
        </section>

        <section id="pricing-teaser" className="relative border-t border-border py-16 sm:py-24" aria-label="Pricing and questions">
          <Glow />
          <div className="mx-auto grid max-w-6xl gap-16 px-5 sm:px-8 lg:grid-cols-[0.85fr_1.15fr] lg:gap-20">
            <Live reveal>
              <Eyebrow>Pricing</Eyebrow>
              <h2 className={H2}>One price per coach. Athletes never pay.</h2>
              <PricingCards stacked />
              <p className="m-0 mt-6 text-body text-muted">
                Up to {ATHLETE_CAP} athletes on a flat price, with programming, logging, video review, bodyweight, DOTS and
                CSV export all included.{" "}
                <Link href="/pricing" className={`text-accent-fill underline underline-offset-2 ${FOCUS}`}>
                  Full pricing and what is included
                </Link>
                .
              </p>
            </Live>
            <Live reveal delay={120}>
              <Eyebrow>Questions</Eyebrow>
              <h2 className={H2}>What coaches ask first.</h2>
              <FaqList items={FAQS.slice(0, 6)} />
              <p className="m-0 mt-6 text-body text-muted">
                More on the{" "}
                <Link href="/pricing#faq" className={`text-accent-fill underline underline-offset-2 ${FOCUS}`}>
                  pricing page
                </Link>
                , or{" "}
                <Link href="/contact" className={`text-accent-fill underline underline-offset-2 ${FOCUS}`}>
                  ask us directly
                </Link>
                .
              </p>
            </Live>
          </div>
        </section>

        <section className="relative scroll-mt-16 overflow-hidden border-t border-border py-16 sm:py-24" aria-labelledby="join-h">
          <Glow />
          <div className="mx-auto max-w-6xl px-5 sm:px-8">
            <h2
              id="join-h"
              className="m-0 max-w-3xl text-[32px] font-semibold leading-[1.1] tracking-[-0.02em] sm:text-[44px]"
            >
              Founding places are for the first coaches in.
            </h2>
            <p className="m-0 mt-4 max-w-xl text-subtitle text-muted">
              Leave your email and we will tell you when they open. Your price stays at £{FOUNDING_PRICE} for as long as you stay subscribed.
            </p>
            <div id="join-final" className="scroll-mt-24">
              <RequestAccessForm source="footer" className="mt-8 max-w-xl" />
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
      <StickyCta />
      <FaqJsonLd items={FAQS.slice(0, 6)} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "Organization",
            name: SITE_NAME,
            url: SITE_URL,
            logo: `${SITE_URL}/icon-512.png`,
          }),
        }}
      />
    </div>
  );
}
