/**
 * The consent flow ships dark, like the public site (lib/marketing/flag.ts).
 *
 * With NEXT_PUBLIC_CONSENT_FLOW unset, which is how production runs, no screen,
 * route response or precached asset changes: the welcome screen, the athlete
 * and coach shells and Me render exactly what they did on dev. "on" turns on
 * the consent steps in /welcome, the re-consent screen for existing accounts,
 * and the Privacy row on Me. POST /api/consent answers 404 while it is off.
 *
 * Build-time (NEXT_PUBLIC_), so flipping it is an env change plus a redeploy.
 *
 * The places that lazy-load the new screens read `process.env.NEXT_PUBLIC_CONSENT_FLOW`
 * inline rather than through this function, on purpose: the bundler can only
 * drop the `import()` of a screen when the condition is a literal it can fold
 * at build time, and next.config.ts defines the variable (as "" when unset)
 * so that it always can. Everything else, the route included, reads it here
 * so a test can stub the env.
 */
export function consentFlowOn(): boolean {
  return process.env.NEXT_PUBLIC_CONSENT_FLOW === "on";
}
