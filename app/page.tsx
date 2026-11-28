import type { Metadata, Viewport } from "next";
import { Landing } from "./landing";
import { RootGate } from "./root-gate";
import { MarketingPage } from "@/components/marketing/marketing-page";
import { publicSiteOn } from "@/lib/marketing/flag";
import { pageMetadata, publicViewport } from "@/lib/marketing/seo";

// Off, these are empty so the root layout's metadata and viewport (the app's
// maximumScale of 1 included) apply exactly as they did before the public site.
export function generateMetadata(): Metadata {
  if (!publicSiteOn()) return {};
  return pageMetadata({
    title: "Sticks N Boulders",
    description:
      "Coaching software for powerlifting coaches. Program in percent, RPE or fixed loads, athletes log offline, and every clip lands in one review queue next to its set. Not an AI coach.",
    path: "/",
  });
}

export function generateViewport(): Viewport {
  return publicSiteOn() ? publicViewport : {};
}

export default function Home() {
  if (!publicSiteOn()) return <Landing />;
  return (
    <>
      <MarketingPage />
      <RootGate />
    </>
  );
}
