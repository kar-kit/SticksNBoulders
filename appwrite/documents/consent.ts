/**
 * Consent evidence (schema v28): the table's name, for the write helper, the
 * route and the browser read. Pure, so the browser can import it. The rules
 * about what the rows mean live in lib/legal/consent.ts.
 */
export const CONSENT_TABLE = "consents";

/** More rows than one person writes in years: four kinds, a handful of changes each. */
export const CONSENT_PAGE = 200;
