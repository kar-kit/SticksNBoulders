import type { ReactNode } from "react";
import { LEGAL_REVIEWED, LEGAL_UPDATED } from "@/lib/marketing/config";
import { publicSiteOn } from "@/lib/marketing/flag";
import { FOCUS } from "./blocks";
import { LegalShell } from "./legal-shell";
import { PageHero, PageShell } from "./page-shell";

/**
 * Layout for the Terms and the Privacy Policy.
 *
 * Both documents are drafts until `LEGAL_REVIEWED` is flipped after a solicitor
 * has read them. Until then every open fact or decision renders as a
 * highlighted bracket (`Gap`) and a banner says so at the top: the unresolved
 * parts have to be impossible to read past, because a policy that sounds
 * finished and is not is worse than none.
 */

export interface LegalSection {
  id: string;
  title: string;
  body: ReactNode;
}

/** A fact or decision still to be confirmed. Never use it to dress up a settled claim. */
export function Gap({ children }: { children: ReactNode }) {
  return (
    <mark className="rounded-chip bg-pr/15 px-1.5 py-0.5 font-medium text-pr [box-decoration-break:clone]">
      [To confirm: {children}]
    </mark>
  );
}

export function P({ children }: { children: ReactNode }) {
  return <p className="m-0 text-body text-muted">{children}</p>;
}

export function UL({ children }: { children: ReactNode }) {
  return <ul className="m-0 flex list-none flex-col gap-2.5 p-0 text-body text-muted">{children}</ul>;
}

export function LI({ children }: { children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="mt-2.5 size-1 shrink-0 rounded-full bg-accent-fill" aria-hidden />
      <span>{children}</span>
    </li>
  );
}

export function Strong({ children }: { children: ReactNode }) {
  return <strong className="font-semibold text-foreground">{children}</strong>;
}

export function LegalPage({
  title,
  standfirst,
  sections,
}: {
  title: string;
  standfirst: string;
  sections: LegalSection[];
}) {
  // The marketing header and footer only when the pages they link to exist.
  // Legal-only (NEXT_PUBLIC_LEGAL_PAGES without the public site) gets the
  // minimal shell; see lib/marketing/flag.ts.
  const content = (
    <>
      <PageHero eyebrow="Legal" title={title}>
        <p className="m-0 text-body">{standfirst}</p>
        <p className="m-0 font-mono text-meta uppercase tracking-[0.1em] text-muted-2">Last updated {LEGAL_UPDATED}</p>
      </PageHero>

      <div className="mx-auto max-w-6xl px-5 pb-28 sm:px-8">
        {LEGAL_REVIEWED ? null : (
          <div role="note" className="mb-12 max-w-3xl rounded-card border border-pr/50 bg-pr/10 p-5">
            <p className="m-0 text-title font-semibold text-pr">Draft. Not yet reviewed by a solicitor.</p>
            <p className="m-0 mt-2 text-ui text-muted">
              This text describes what the product does today. Highlighted brackets are details or decisions still to be
              confirmed. It is not legal advice and should not be relied on until the notice is removed.
            </p>
          </div>
        )}

        <div className="grid gap-12 lg:grid-cols-[14rem_1fr] lg:gap-20">
          <nav aria-label="On this page" className="hidden lg:block">
            <ol className="sticky top-8 m-0 flex list-none flex-col gap-2.5 p-0">
              {sections.map((s, i) => (
                <li key={s.id}>
                  <a href={`#${s.id}`} className={`text-ui text-muted hover:text-foreground ${FOCUS}`}>
                    <span className="mr-2 font-mono text-meta text-muted-2">{String(i + 1).padStart(2, "0")}</span>
                    {s.title}
                  </a>
                </li>
              ))}
            </ol>
          </nav>

          <article className="max-w-3xl">
            {sections.map((s, i) => (
              <section key={s.id} id={s.id} className="scroll-mt-8 border-t border-border py-9 first:border-t-0 first:pt-0">
                <h2 className="m-0 text-heading font-semibold">
                  <span className="mr-3 font-mono text-meta text-accent-fill">{String(i + 1).padStart(2, "0")}</span>
                  {s.title}
                </h2>
                <div className="mt-4 flex flex-col gap-4">{s.body}</div>
              </section>
            ))}
          </article>
        </div>
      </div>
    </>
  );
  return publicSiteOn() ? <PageShell stickyCta={false}>{content}</PageShell> : <LegalShell>{content}</LegalShell>;
}
