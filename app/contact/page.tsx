import { notFound } from "next/navigation";
import { publicSiteOn } from "@/lib/marketing/flag";
import Link from "next/link";
import { CONTACT_EMAIL } from "@/lib/marketing/config";
import { pageMetadata, publicViewport } from "@/lib/marketing/seo";
import { FOCUS } from "@/components/marketing/blocks";
import { PageHero, PageShell } from "@/components/marketing/page-shell";
import { RequestAccessForm } from "@/components/marketing/request-access-form";

export const metadata = pageMetadata({
  title: "Contact",
  description: "Write to Sticks N Boulders: questions before you request access, a spreadsheet you want to bring across, or a request about your data.",
  path: "/contact",
});

export const viewport = publicViewport;

const REASONS = [
  ["Before you join", "Questions about the product, the price or whether it fits how you coach."],
  ["A spreadsheet", "Tell us how yours is laid out. It decides whether import gets built next."],
  ["Your data", "To ask for a copy of your data or for your account to be deleted, use the subject line “Data request”."],
];

export default function ContactPage() {
  if (!publicSiteOn()) notFound();
  return (
    <PageShell stickyCta={false}>
      <PageHero eyebrow="Contact" title="Write to us.">
        <p className="m-0">
          A person reads everything that arrives here. Email is the quickest route, or leave your address below and we write
          to you.
        </p>
        <p className="m-0">
          <a
            href={`mailto:${CONTACT_EMAIL}`}
            className={`text-title font-semibold text-accent-fill underline underline-offset-4 ${FOCUS}`}
          >
            {CONTACT_EMAIL}
          </a>
        </p>
      </PageHero>

      <section className="border-t border-border py-20 sm:py-24" aria-label="What to write about">
        <div className="mx-auto grid max-w-6xl gap-12 px-5 sm:px-8 lg:grid-cols-2 lg:gap-16">
          <dl className="m-0 flex flex-col gap-8">
            {REASONS.map(([title, body]) => (
              <div key={title} className="border-t border-accent-line pt-4">
                <dt className="text-title font-semibold">{title}</dt>
                <dd className="m-0 mt-2 text-body text-muted">{body}</dd>
              </div>
            ))}
          </dl>
          <div id="join">
            <h2 className="m-0 text-heading font-semibold">Or leave your email.</h2>
            <p className="m-0 mt-2 text-body text-muted">We will tell you when founding places open.</p>
            <RequestAccessForm source="contact" className="mt-6" />
            <p className="m-0 mt-8 text-ui text-muted">
              Already have an account?{" "}
              <Link href="/sign-in" className={`text-accent-fill underline underline-offset-2 ${FOCUS}`}>
                Sign in
              </Link>
              .
            </p>
          </div>
        </div>
      </section>
    </PageShell>
  );
}
