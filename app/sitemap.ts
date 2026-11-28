import type { MetadataRoute } from "next";
import { LEGAL_REVIEWED, SITE_URL } from "@/lib/marketing/config";
import { legalPagesOn, publicSiteOn } from "@/lib/marketing/flag";

/**
 * The legal pages join the sitemap only once they have been reviewed: until
 * then they carry noindex, and listing a page that says "do not index" is a
 * contradiction crawlers report as an error.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const legal = LEGAL_REVIEWED && legalPagesOn() ? ["/terms", "/privacy"] : [];
  // Off, the marketing pages answer 404, so none of them may be listed.
  const paths = publicSiteOn() ? ["/", "/about", "/pricing", "/contact", ...legal] : legal;
  return paths.map((path) => ({ url: `${SITE_URL}${path}`, changeFrequency: "monthly", priority: path === "/" ? 1 : 0.6 }));
}
