import type { MetadataRoute } from "next";
import { publicSiteOn } from "@/lib/marketing/flag";
import { SITE_URL } from "@/lib/marketing/config";

/** Crawlers get the public pages; the app, its API and the design sheet stay out. */
export default function robots(): MetadataRoute.Robots {
  // Off, say nothing new: no rules, no sitemap, which is what a site without a robots.txt tells a crawler.
  if (!publicSiteOn()) return { rules: { userAgent: "*", allow: "/" } };
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/sign-in", "/welcome", "/offline", "/design", "/public-home"] },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
