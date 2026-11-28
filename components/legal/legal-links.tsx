import { legalPagesOn } from "@/lib/marketing/flag";

/**
 * "Terms · Privacy", small, for the app's own screens (sign-in and Me).
 *
 * Renders nothing unless a legal flag is on, so with both unset the page's
 * markup is byte for byte what it was. Plain anchors, not `next/link`, and a
 * server component: nothing here is a client reference, so `/sign-in` and
 * `/me`, which the service worker precaches for every installed athlete, gain
 * no chunk either way.
 */
export function LegalLinks({ className = "" }: { className?: string }) {
  if (!legalPagesOn()) return null;
  return (
    <nav aria-label="Legal" className={`flex items-center justify-center gap-2 text-note text-muted-2 ${className}`}>
      <a href="/terms" className="hover:text-foreground">
        Terms
      </a>
      <span aria-hidden>·</span>
      <a href="/privacy" className="hover:text-foreground">
        Privacy
      </a>
    </nav>
  );
}
