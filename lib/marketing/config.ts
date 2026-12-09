/**
 * Public-page facts that are decisions, not code. Change them here, once.
 *
 * Prices are Build Plan section 13 as of 2026-11-27: founding rate held while the
 * subscription runs without a break (Terms, Fees), list price after. [Unverified] until the coach platform Ruairi named
 * as the ~GBP 100 anchor has been identified and its real price checked, which
 * is why no page quotes a competitor price.
 */
import { HEALTH_CONSENT_VERSION, PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal/versions";

export const FOUNDING_PRICE = 29;
export const LIST_PRICE = 39;
export const ATHLETE_CAP = 30;

/**
 * Said next to every price. Joey is a sole trader and is not VAT registered, so
 * the price is the price. If registration happens, change this one sentence and
 * the prices around it together.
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
/**
 * The "Last updated" date on both legal pages: the newest of the three
 * wording versions (`lib/legal/versions.ts`), which are ISO dates. Derived, so
 * moving a wording version moves the date printed on the page with it
 * (round-2 finding 6: it said 3 December 2026 while the wording had moved to
 * 8 December). `config.test.ts` pins the derivation.
 */
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function longDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error(`longDate: ${iso} is not an ISO date`);
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) throw new Error(`longDate: ${iso} has no month`);
  return `${Number(match[3])} ${month} ${match[1]}`;
}

export const LEGAL_UPDATED = longDate([TERMS_VERSION, PRIVACY_VERSION, HEALTH_CONSENT_VERSION].sort().at(-1) as string);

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
   * 71-75 Shelton Street, town "Covent Garden", postcode WC2H 9JQ). "London"
   * is an inference, not Joey's word: it is the Royal Mail postal town for
   * WC2H. [SME to confirm] that the ICO and a notices address may be a relay
   * address.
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
