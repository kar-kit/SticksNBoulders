import Image from "next/image";
import Link from "next/link";
import { CONTACT_EMAIL } from "@/lib/marketing/config";
import { FOCUS } from "./blocks";

const COLUMNS = [
  {
    title: "Product",
    links: [
      { href: "/#how", label: "How it works" },
      { href: "/pricing", label: "Pricing" },
      { href: "/#join", label: "Request access" },
      { href: "/sign-in", label: "Sign in" },
    ],
  },
  {
    title: "Company",
    links: [
      { href: "/about", label: "About" },
      { href: "/contact", label: "Contact" },
    ],
  },
  {
    title: "Legal",
    links: [
      { href: "/terms", label: "Terms of Service" },
      { href: "/privacy", label: "Privacy Policy" },
    ],
  },
];

export function SiteFooter() {
  return (
    <footer className="border-t border-border bg-surface/40 pb-24 pt-14 md:pb-10">
      <div className="mx-auto max-w-6xl px-5 sm:px-8">
        <div className="grid gap-10 md:grid-cols-[1.4fr_repeat(3,1fr)]">
          <div>
            <Link href="/" className={`inline-flex items-center gap-3 ${FOCUS}`}>
              <Image src="/mark-transparent.png" alt="" width={28} height={28} className="size-7 object-contain" />
              <span className="text-title font-semibold">Sticks N Boulders</span>
            </Link>
            <p className="m-0 mt-4 max-w-xs text-ui text-muted">
              Coaching software for powerlifting coaches. Programs, logging and video review in one place.
            </p>
            <a href={`mailto:${CONTACT_EMAIL}`} className={`mt-4 inline-block text-ui text-accent-fill hover:underline ${FOCUS}`}>
              {CONTACT_EMAIL}
            </a>
          </div>
          {COLUMNS.map((col) => (
            <nav key={col.title} aria-label={col.title}>
              <p className="m-0 font-mono text-meta uppercase tracking-[0.14em] text-muted-2">{col.title}</p>
              <ul className="m-0 mt-4 flex list-none flex-col gap-3 p-0">
                {col.links.map((l) => (
                  <li key={l.href + l.label}>
                    <Link href={l.href} className={`text-ui text-muted hover:text-foreground ${FOCUS}`}>
                      {l.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
        <p className="m-0 mt-12 border-t border-border pt-6 text-note text-muted-2">
          © {new Date().getFullYear()} Sticks N Boulders. Built in London. Not an AI coach.
        </p>
      </div>
    </footer>
  );
}
