import { notFound } from "next/navigation";
import { publicSiteOn } from "@/lib/marketing/flag";
import { COACH, FOUNDER, VAT_NOTE } from "@/lib/marketing/config";
import { pageMetadata, publicViewport } from "@/lib/marketing/seo";
import { Caption, Photo, Point, Section, Testimonial } from "@/components/marketing/blocks";
import { BriefList, InfographicStyles, PrincipleCards, RoleDiagram, StatusBoard } from "@/components/marketing/infographics";
import { JoinBlock, PageHero, PageShell } from "@/components/marketing/page-shell";
import { RequestAccessForm } from "@/components/marketing/request-access-form";

export const metadata = pageMetadata({
  title: "About",
  description:
    "Sticks N Boulders is powerlifting coaching software built by a competing lifter together with his coach. Why it exists, what it will not do, and what is built today.",
  path: "/about",
});

export const viewport = publicViewport;

export default function AboutPage() {
  if (!publicSiteOn()) notFound();
  return (
    <PageShell>
      <InfographicStyles />
      <PageHero
        eyebrow="About"
        title="Built by a lifter, with a coach."
        aside={
          <Photo
            src="/marketing/photos/good-lift.webp"
            alt="A powerlifter in a belt and wrist wraps with both hands raised and shouting after a lift, under the curved metal ceiling of a gym."
            sizes="(min-width: 1024px) 520px, 100vw"
            priority
            position="object-[50%_30%]"
            caption="Summer Slam, London · good lift"
          />
        }
      >
        <p className="m-0">
          Sticks N Boulders is coaching software for powerlifting coaches. It began as a private lifting tracker for me and a
          few friends, and became something else after one conversation with my coach.
        </p>
        <p className="m-0 text-body">
          I am {FOUNDER.name}. I compete, I write the software, and the coach whose name is on the design is {COACH.name}.
        </p>
      </PageHero>

      <Section eyebrow="Why it exists" title="I asked my coach what slows him down.">
        <div className="mt-10 grid items-center gap-8 lg:grid-cols-[minmax(0,17rem)_1fr] lg:gap-12">
          <Photo
            src="/marketing/photos/deadlift-lockout.webp"
            alt="A deadlift locked out, chalk on the legs, loaded red plates either side."
            sizes="(min-width: 1024px) 272px, 100vw"
            ratio="aspect-[4/5]"
            caption="Lockout"
            className="mx-auto w-full max-w-xs lg:max-w-none"
          />
          <div className="flex flex-col gap-5">
            <Point>
              In September 2026 I sat down with {COACH.name} and asked what actually gets in the way of coaching. I expected
              a feature list. He gave me four things instead.
            </Point>
            <BriefList />
            <Point>
              He still ran most of it on Excel. His verdict: you build it yourself, and it is fragile.
            </Point>
          </div>
        </div>
      </Section>

      <Section eyebrow="The decision" title="The coach stays the coach." tone="raised">
        <div className="mt-10 grid items-center gap-8 lg:grid-cols-[1fr_minmax(0,17rem)] lg:gap-12">
          <div className="flex flex-col gap-5">
            <Point>
              We both thought the market&apos;s answer, an AI that replaces your coach, was the wrong bet. A coach knows an
              athlete in a way a model does not. So the buyer is the coach, the athlete has to like it enough not to drift
              back to another app, and the product stays out of the coaching.
            </Point>
            <RoleDiagram />
          </div>
          <Photo
            src="/marketing/photos/bench.webp"
            alt="A lifter on the bench with the bar at the chest and a spotter standing by."
            sizes="(min-width: 1024px) 272px, 100vw"
            ratio="aspect-[4/5]"
            caption="Spotter"
            className="mx-auto w-full max-w-xs lg:max-w-none"
          />
        </div>
      </Section>

      <Section eyebrow="Principles" title="What it will and will not do.">
        <div className="mt-12">
          <PrincipleCards />
        </div>
      </Section>

      <Section eyebrow="The people" title="Two names on it.">
        <div className="mt-12 grid gap-8 md:grid-cols-2">
          <div className="grid grid-cols-[7rem_1fr] items-start gap-5 rounded-card border border-border bg-surface p-5 sm:grid-cols-[9rem_1fr]">
            <Photo
              src="/marketing/photos/joey-portrait.webp"
              alt={`${FOUNDER.name} in a singlet and belt, wearing ear defenders, waiting for his turn on the platform.`}
              ratio="aspect-[4/5]"
              sizes="144px"
            />
            <div>
              <h3 className="m-0 text-title font-semibold">{FOUNDER.name}</h3>
              <p className="m-0 font-mono text-meta uppercase tracking-[0.1em] text-accent-fill">Founder</p>
              <p className="m-0 mt-3 text-ui text-muted">
                Competes in powerlifting in London and builds the software. Reads every message that comes in.
              </p>
            </div>
          </div>
          <div className="grid grid-cols-[7rem_1fr] items-start gap-5 rounded-card border border-border bg-surface p-5 sm:grid-cols-[9rem_1fr]">
            <Photo
              src="/marketing/photos/coach.webp"
              alt={`${COACH.name}, smiling over a bowl of noodles.`}
              ratio="aspect-square"
              sizes="144px"
            />
            <div>
              <h3 className="m-0 text-title font-semibold">{COACH.name}</h3>
              <p className="m-0 font-mono text-meta uppercase tracking-[0.1em] text-accent-fill">Coach, design partner</p>
              <p className="m-0 mt-3 text-ui text-muted">
                A working powerlifting coach and the first coach on the product. The person who tells me when a screen is
                wrong.
              </p>
            </div>
          </div>
        </div>
        <div className="mt-12">
          <Testimonial />
        </div>
      </Section>

      <Section eyebrow="Where it is today" title="Private beta. Here is what is built." tone="raised">
        <div className="mt-10 grid items-start gap-8 lg:grid-cols-[1fr_minmax(0,17rem)] lg:gap-12">
          <div className="flex flex-col gap-5">
            <Point>One coach uses it now. It opens to the first coaches from January 2027.</Point>
            <StatusBoard />
            <Caption>Updated 27 November 2026.</Caption>
          </div>
          <Photo
            src="/marketing/photos/chalk-up.webp"
            alt="A lifter chalking up in front of a loaded deadlift bar, a crew member watching."
            sizes="(min-width: 1024px) 272px, 100vw"
            ratio="aspect-[4/5]"
            caption="Chalk"
            className="mx-auto w-full max-w-xs lg:max-w-none"
          />
        </div>
      </Section>

      <JoinBlock
        aside={
          <Photo
            src="/marketing/photos/deadlift-pull.webp"
            alt="A lifter pulling a deadlift off the floor while a crew member shouts behind."
            sizes="(min-width: 1024px) 272px, 100vw"
            ratio="aspect-[4/5]"
            caption="The pull"
          />
        }
        title="Want to be one of the first coaches in?"
        lead={`Leave your email and we will tell you when founding places open. We will tell you the price in writing before the first charge, and you can leave before then at no cost. ${VAT_NOTE}`}
      >
        <RequestAccessForm source="about" className="mt-8 max-w-xl" />
      </JoinBlock>
    </PageShell>
  );
}
