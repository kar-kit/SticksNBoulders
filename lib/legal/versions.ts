/**
 * Which wording of each legal document is current, and the consents SNB keeps
 * evidence of (UK GDPR Art. 7(1): the controller must be able to show that
 * someone consented, to what, and when).
 *
 * A version is the ISO date the wording took effect. Bump one when the words
 * change in a way somebody should be asked about again: every signed-in user
 * whose latest row for that kind names an older version is shown the
 * re-consent screen once (docs/consent.md). A typo fix is not a bump.
 *
 * Pure, and imported by both the browser and the route, so the version the
 * screen offers and the version the server accepts cannot drift apart.
 */

export const TERMS_VERSION = "2026-11-28";
export const PRIVACY_VERSION = "2026-11-28";
export const HEALTH_CONSENT_VERSION = "2026-11-28";

/**
 * The four things recorded.
 *
 * - `terms`: accepted the Terms.
 * - `privacy`: has read the Privacy Policy. Recorded beside terms because
 *   both are one tick; it is notice, not a consent the lawful basis rests on.
 * - `age18`: says they are 18 or over. The service is 18+ only and no date of
 *   birth is collected (Joey, 28 Nov 2026), so this tick is the whole check.
 * - `health`: explicit consent to process data that can reveal health
 *   (Art. 9(2)(a)): bodyweight, notes, pain, video. Separate, never pre-ticked,
 *   withdrawable on Me.
 */
export const CONSENT_KINDS = ["terms", "privacy", "age18", "health"] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

/** Where a row was written from. Kept so the evidence says which screen asked. */
export const CONSENT_SOURCES = ["welcome", "reconsent", "settings"] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];

/**
 * The version each kind is recorded against. `age18` has no document of its
 * own: the age limit is a term of the Terms, so it follows TERMS_VERSION and
 * a new Terms asks the age question again in the same tick.
 */
export const CURRENT_VERSIONS: Readonly<Record<ConsentKind, string>> = {
  terms: TERMS_VERSION,
  privacy: PRIVACY_VERSION,
  age18: TERMS_VERSION,
  health: HEALTH_CONSENT_VERSION,
};

/** The kinds without which the app is not offered: the 4a / re-consent screen. */
export const REQUIRED_KINDS: readonly ConsentKind[] = ["terms", "privacy", "age18"];

/** Kinds a person may withdraw from inside the app. The rest end by closing the account. */
export const WITHDRAWABLE_KINDS: readonly ConsentKind[] = ["health"];

export const isConsentKind = (value: unknown): value is ConsentKind =>
  typeof value === "string" && (CONSENT_KINDS as readonly string[]).includes(value);

export const isConsentSource = (value: unknown): value is ConsentSource =>
  typeof value === "string" && (CONSENT_SOURCES as readonly string[]).includes(value);
