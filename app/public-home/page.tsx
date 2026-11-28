import { notFound } from "next/navigation";
import { RootGate } from "../root-gate";
import { MarketingPage } from "@/components/marketing/marketing-page";
import { publicSiteOn } from "@/lib/marketing/flag";
import { pageMetadata, publicViewport } from "@/lib/marketing/seo";

/**
 * The public home page, served at `/` by a rewrite in next.config.ts when
 * NEXT_PUBLIC_PUBLIC_SITE is "on" (and a 404 otherwise). It is its own route,
 * not a branch inside app/page.tsx, on purpose: `/` is precached by the service
 * worker for every installed athlete, and Next lists every client component
 * reachable from a route in that route's chunks, even behind a dynamic import.
 * A branch would hide the page but still ship its code to everyone; a separate
 * route leaves app/page.tsx, and what it costs, exactly as it was.
 */

export const metadata = pageMetadata({
  title: "Sticks N Boulders",
  description:
    "Coaching software for powerlifting coaches. Program in percent, RPE or fixed loads, athletes log offline, and every clip lands in one review queue next to its set. Not an AI coach.",
  path: "/",
});

export const viewport = publicViewport;

export default function PublicHome() {
  if (!publicSiteOn()) notFound();
  return (
    <>
      <MarketingPage />
      <RootGate />
    </>
  );
}
