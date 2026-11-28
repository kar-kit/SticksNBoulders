import type { MetadataRoute } from "next";
import { LEGAL_REVIEWED, SITE_URL } from "@/lib/marketing/config";
import { publicSiteOn } from "@/lib/marketing/flag";

/**
 * The legal pages join the sitemap only once they have been reviewed: until
 * then they carry noindex, and listing a page that says "do not index" is a
 * contradiction crawlers report as an error.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  // Off, the pages answer 404, so none of them may be listed.
  if (!publicSiteOn()) return [];
  const paths = ["/", "/about", "/pricing", "/contact", ...(LEGAL_REVIEWED ? ["/terms", "/privacy"] : [])];
  return paths.map((path) => ({ url: `${SITE_URL}${path}`, changeFrequency: "monthly", priority: path === "/" ? 1 : 0.6 }));
}
