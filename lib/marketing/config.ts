/**
 * Public-page facts that are decisions, not code. Change them here, once.
 *
 * No price, founding-price lock or athlete cap is public until the public launch
 * (Joey, 2026-12-09), so this file holds none and no page or test may print one.
 * The Terms (Fees) say only that the price is told to the coach in writing before
 * the first charge. No page quotes a competitor price either: the coach platform
 * Ruairi named as the anchor has not been identified or its price checked.
 */

/**
 * Said next to the pricing wording. Joey is a sole trader and is not VAT registered, so
 * the price is the price. If registration happens, change this one sentence and
 * the wording around it together.
 */
export const VAT_NOTE = "No VAT is added: I am not VAT registered.";

/**
 * Clips Ruairi had reviewed in the live app, a snapshot of `set_comments` rows
 * where `author_id` is his profile. The hero prints `REVIEWED_AS_OF` next to the
 * count so a stale number is visibly dated. Change both together.
 */
export const REVIEWED = 30;
export const REVIEWED_AS_OF = "28 November 2026";

export const SITE_NAME = "Sticks N Boulders";
export const SITE_URL = "https://www.sticksnboulders.co.uk";

/**
 * People named on the About page and in the hero. Both are naming a real
 * person in public: Ruairi's consent to his name, photo and the wording of what
 * he said is Joey's to confirm before this goes live.
 */
export const FOUNDER = { name: "Joey Pang" } as const;
export const COACH = { name: "Ruairi Mullan" } as const;

/**
 * Ruairi's testimonial, word for word, typos included ("would of" stays).
 * Source: Ruairi's WhatsApp message of 28 Nov 2026; Joey keeps the screenshot as
 * evidence, along with his verbal OK to use his name, photo and comments.
 * `connection` states the material connection beside the quote.
 */
export const TESTIMONIAL = {
  quote:
    "SnB has really helped me monitor progress, it turns a program that would of taken like 30 mins into a 5 minute job. I don't have to chase you up anymore and wait for a response too.",
  attribution: "Ruairi Mullan, powerlifting coach and beta tester",
  connection: "Ruairi is my coach and has helped shape the product.",
} as const;

/**
 * Where a person writes to. TODO(Joey): swap for a project address; this is a
 * personal one, and it ends up in the footer, the contact page and both legal
 * documents.
 */
export const CONTACT_EMAIL = "jkkpang@gmail.com";

export const REQUEST_ACCESS_HREF =
  `mailto:${CONTACT_EMAIL}` +
  `?subject=${encodeURIComponent("Founding coach access")}` +
  `&body=${encodeURIComponent("Name:\nHow many athletes you coach:\nFederation (if any):\n")}`;

/**
 * Facts the Terms and the Privacy Policy cannot be published without. Each is
 * `null` until Joey supplies it; the legal pages print the gap in plain sight
 * ("[to be confirmed: ...]") rather than guessing, and `LEGAL_REVIEWED` keeps a
 * draft banner on both until a solicitor has read them.
 *
 * Flip `LEGAL_REVIEWED` only after that review. The banner is the one thing
 * stopping an unreviewed contract going out under the product's name.
 */
export const LEGAL_REVIEWED = false;
/** Writes an ISO date as the legal pages print it ("11 December 2026"). */
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function longDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error(`longDate: ${iso} is not an ISO date`);
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) throw new Error(`longDate: ${iso} has no month`);
  return `${Number(match[3])} ${month} ${match[1]}`;
}

/**
 * The date the legal pages show as "Last updated": the day the wording really changed. It is NOT derived from the
 * version strings, because a version is also a uniqueness key (one string cannot name two texts, so
 * PRIVACY_VERSION and HEALTH_CONSENT_VERSION moved to 2026-12-12 although the words changed on 11 December).
 * Move it when the wording changes; `config.test.ts` fails if it is later than the newest version.
 */
export const LEGAL_UPDATED_ISO = "2026-12-11";
export const LEGAL_UPDATED = longDate(LEGAL_UPDATED_ISO);

export const LEGAL = {
  /**
   * Who contracts with the customer and is the data controller. Joey's
   * decision (2026-11-28): a sole trader, no company. A sole trader has no
   * registered office, so `address` is a postal address for notices: the
   * relay address Joey chose on 2026-12-09.
   */
  entityName: "Joey Pang, a sole trader trading as Sticks N Boulders" as string | null,
  /**
   * Postal address for notices (Joey, 2026-12-09: the relay address, street
   * 71-75 Shelton Street, town "Covent Garden", postcode WC2H 9JQ; Joey
   * confirmed "London" as the city the same day). [SME to confirm] that the
   * ICO and a notices address may be a relay address.
   */
  address: "71-75 Shelton Street, Covent Garden, London WC2H 9JQ" as string | null,
  /**
   * ICO registration number, if a data protection fee is payable. "pending"
   * until the number arrives (Joey, 2026-12-09: application started); the
   * page prints "ICO registration pending". Replace with the number itself.
   */
  icoNumber: "pending" as string | null,
  /** Where disputes are heard. England and Wales is assumed, not decided. */
  governingLaw: "England and Wales",
};
