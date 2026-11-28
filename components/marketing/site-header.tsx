import Image from "next/image";
import Link from "next/link";
import { NAV } from "@/lib/marketing/nav";
import { FOCUS } from "./blocks";
import { MobileMenu } from "./mobile-menu";

/** The header every public page shares. */

export function SiteHeader() {
  return (
    <header className="relative z-30 mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:px-8">
      <Link href="/" className={`flex items-center gap-3 ${FOCUS}`}>
        <Image src="/mark-transparent.png" alt="" width={32} height={32} className="size-8 object-contain" priority />
        <span className="whitespace-nowrap text-title font-semibold tracking-[0.01em]">Sticks N Boulders</span>
      </Link>

      <nav className="hidden items-center gap-7 md:flex" aria-label="Primary">
        {NAV.map(({ href, label }) => (
          <Link key={href} href={href} className={`text-ui text-muted hover:text-foreground ${FOCUS}`}>
            {label}
          </Link>
        ))}
        <Link href="/sign-in" className={`text-ui text-muted hover:text-foreground ${FOCUS}`}>
          Sign in
        </Link>
        <Link
          href="/#join"
          className={`inline-flex h-10 items-center rounded-control bg-accent-fill px-4 text-ui font-semibold text-on-accent hover:opacity-90 ${FOCUS}`}
        >
          Request access
        </Link>
      </nav>

      <div className="flex items-center gap-4 md:hidden">
        <Link href="/sign-in" className={`text-ui text-muted hover:text-foreground ${FOCUS}`}>
          Sign in
        </Link>
        <MobileMenu />
      </div>
    </header>
  );
}
