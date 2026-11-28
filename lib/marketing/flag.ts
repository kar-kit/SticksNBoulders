/**
 * The public site (the home page, About, Pricing, Contact, the legal pages and
 * the sign-up route) ships dark. With NEXT_PUBLIC_PUBLIC_SITE unset, which is
 * how production runs, `/` is exactly what it was before the site existed, the
 * other pages answer 404, and the sitemap is empty. Setting it to "on" turns
 * the site on.
 *
 * Why a flag at all: production is promoted by fast-forwarding `prod` to `dev`,
 * so anything merged to `dev` goes live with the next promotion. This keeps a
 * promotion for an unrelated fix from changing what every current user sees at
 * their entry point.
 *
 * It is a build-time value (NEXT_PUBLIC_), so flipping it is an env change plus
 * a redeploy. Read it through this function so a test can stub the env.
 */
export function publicSiteOn(): boolean {
  return process.env.NEXT_PUBLIC_PUBLIC_SITE === "on";
}

/**
 * The Terms and the Privacy Policy, on their own. Served when the public site
 * is on, or when NEXT_PUBLIC_LEGAL_PAGES is "on" by itself, so the two
 * documents can go live (linked from sign-in and Me) before the marketing
 * site does. With both unset they answer 404 and nothing links to them.
 *
 * Legal-only, the pages render in a minimal shell (`LegalShell`) that links
 * nowhere but `/` and each other, because every marketing page still 404s.
 * Same build-time rule as above: an env change plus a redeploy.
 */
export function legalPagesOn(): boolean {
  return publicSiteOn() || process.env.NEXT_PUBLIC_LEGAL_PAGES === "on";
}
