import type { Metadata, Viewport } from "next";
import { SITE_NAME, SITE_URL } from "./config";

/**
 * Metadata for the public pages. The app shell sets `maximumScale: 1` so a
 * thumb mid-set cannot zoom the logger; a stranger reading a contract on a
 * phone can, and has to be able to, so the public pages override it.
 */
export const publicViewport: Viewport = {
  maximumScale: 5,
  userScalable: true,
};

/**
 * Share-image URL. Same file path, versioned by query string: Discord,
 * WhatsApp, LinkedIn and iMessage cache a share image by URL, so changing the
 * picture without changing the URL leaves old previews in place. Bump `?v=`
 * whenever `public/marketing/og.jpg` changes.
 */
export const OG_IMAGE = "/marketing/og.jpg?v=2";

export function pageMetadata({
  title,
  description,
  path,
  noindex = false,
}: {
  title: string;
  description: string;
  path: string;
  noindex?: boolean;
}): Metadata {
  const full = title === SITE_NAME ? title : `${title} | ${SITE_NAME}`;
  return {
    metadataBase: new URL(SITE_URL),
    title: full,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "website",
      siteName: SITE_NAME,
      title: full,
      description,
      url: path,
      images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: `${SITE_NAME}: coaching software for powerlifting coaches` }],
    },
    twitter: { card: "summary_large_image", title: full, description, images: [OG_IMAGE] },
    ...(noindex ? { robots: { index: false, follow: false } } : {}),
  };
}
