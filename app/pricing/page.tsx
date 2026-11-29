import { notFound } from "next/navigation";
import { publicSiteOn } from "@/lib/marketing/flag";
import Link from "next/link";
import { ATHLETE_CAP, FOUNDING_PRICE, VAT_NOTE } from "@/lib/marketing/config";
import { FAQS } from "@/lib/marketing/faq";
import { pageMetadata, publicViewport } from "@/lib/marketing/seo";
import { FaqJsonLd, FaqList, FOCUS, INCLUDED, PricingCards, Section } from "@/components/marketing/blocks";
import { JoinBlock, PageHero, PageShell } from "@/components/marketing/page-shell";
import { RequestAccessForm } from "@/components/marketing/request-access-form";

export const metadata = pageMetadata({
  title: "Pricing",
  description: `One flat price per powerlifting coach: £${FOUNDING_PRICE} a month for founding coaches, held for as long as they stay subscribed, with athletes free. What is included and what is not built yet.`,
  path: "/pricing",
});

export const viewport = publicViewport;

const NOT_INCLUDED = [
  "Spreadsheet import. You write blocks in the editor and copy a day or a week forward.",
  "Meet planning, such as every athlete's totals and openers on one screen.",
  "Group accounts for coaches who work together under one brand.",
  "Billing. Nobody is charged yet; see below.",
];

export default function PricingPage() {
  if (!publicSiteOn()) notFound();
  return (
    <PageShell>
      <PageHero eyebrow="Pricing" title="One price per coach. Athletes never pay.">
        <p className="m-0">
          No per-athlete arithmetic, no add-ons, no tiers to decode. You pay for the coach seat and up to {ATHLETE_CAP}{" "}
          athletes ride along free.
        </p>
      </PageHero>

      <Section title="Two prices, one product.">
        <PricingCards />
        <p className="m-0 mt-6 max-w-3xl text-body text-muted">
          Founding places are for the first coaches in. If you join as one, your price stays at £{FOUNDING_PRICE} for as
          long as you stay subscribed.
        </p>
      </Section>

      <Section eyebrow="Included" title="Everything that is built, for the one price." tone="raised">
        <ul className="m-0 mt-10 grid max-w-4xl list-none gap-x-12 gap-y-4 p-0 text-body text-muted md:grid-cols-2">
          {INCLUDED.map((item) => (
            <li key={item} className="flex gap-3">
              <span className="mt-2 size-1.5 shrink-0 rounded-full bg-accent-fill" aria-hidden />
              {item}
            </li>
          ))}
        </ul>
      </Section>

      <Section eyebrow="Not yet" title="What you will not find today.">
        <ul className="m-0 mt-10 flex max-w-3xl list-none flex-col gap-4 p-0 text-body text-muted">
          {NOT_INCLUDED.map((item) => (
            <li key={item} className="flex gap-3">
              <span className="mt-2 size-1.5 shrink-0 rounded-full bg-muted-2" aria-hidden />
              {item}
            </li>
          ))}
        </ul>
      </Section>

      <Section eyebrow="Billing" title="Nobody is charged yet." tone="raised">
        <div className="mt-8 flex max-w-2xl flex-col gap-4 text-body text-muted">
          <p className="m-0">
            Billing is not switched on. When it is, founding coaches pay £{FOUNDING_PRICE} a month and we will tell you the
            date, in writing, before the first charge. {VAT_NOTE} You can leave before then at no cost.
          </p>
          <p className="m-0">
            The {ATHLETE_CAP}-athlete figure is the size of squad the price is set for. If you coach more, talk to us
            before you join. The{" "}
            <Link href="/terms" className={`text-accent-fill underline underline-offset-2 ${FOCUS}`}>
              Terms of Service
            </Link>{" "}
            carry the detail.
          </p>
        </div>
      </Section>

      <Section id="faq" eyebrow="Questions" title="What coaches ask before they join.">
        <FaqList items={FAQS} />
      </Section>

      <JoinBlock
        title="Founding places are for the first coaches in."
        lead={`Leave your email and we will tell you when they open. Your price stays at £${FOUNDING_PRICE} for as long as you stay subscribed.`}
      >
        <RequestAccessForm source="pricing" className="mt-8 max-w-xl" />
      </JoinBlock>

      <FaqJsonLd items={FAQS} />
    </PageShell>
  );
}
