import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { SITE_NAME } from "@/lib/marketing/config";
import { FOCUS } from "./blocks";

/**
 * The frame around the Terms and the Privacy Policy when only
 * NEXT_PUBLIC_LEGAL_PAGES is on: wordmark, a way back, and a footer with the
 * two documents. It links to nothing else on purpose. With the public site
 * off, About, Pricing, Contact and the `/#` anchors all 404 or do not exist,
 * so the marketing header and footer would be a page of dead links.
 *
 * `/` is the way back: with the public site off it is the app's own entry,
 * which sends a signed-out visitor to sign-in and everyone else to their side.
 */
export function LegalShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:px-8">
        <Link href="/" className={`flex items-center gap-3 ${FOCUS}`}>
          <Image src="/mark-transparent.png" alt="" width={32} height={32} className="size-8 object-contain" priority />
          <span className="whitespace-nowrap text-title font-semibold tracking-[0.01em]">{SITE_NAME}</span>
        </Link>
        <Link href="/" className={`text-ui text-muted hover:text-foreground ${FOCUS}`}>
          Back to the app
        </Link>
      </header>
      <main>{children}</main>
      <footer className="border-t border-border bg-surface/40 py-10">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-5 sm:px-8">
          <nav aria-label="Legal" className="flex gap-6">
            <Link href="/terms" className={`text-ui text-muted hover:text-foreground ${FOCUS}`}>
              Terms of Service
            </Link>
            <Link href="/privacy" className={`text-ui text-muted hover:text-foreground ${FOCUS}`}>
              Privacy Policy
            </Link>
          </nav>
          <p className="m-0 text-note text-muted-2">
            © {new Date().getFullYear()} {SITE_NAME}
          </p>
        </div>
      </footer>
    </div>
  );
}
