/**
 * The words on the consent screens, in one place so the welcome steps, the
 * re-consent screen, Me, the tests and the e2e script all say the same thing.
 * Plain on purpose: these are read once, one-handed, by someone who wants to
 * get to their training.
 */

export const TERMS_COPY = {
  welcomeHeading: "Before you start",
  reconsentHeading: "Before you carry on",
  reconsentLead: "Please confirm these to keep using Sticks N Boulders.",
  age: "I am 18 or over",
  ageHint: "Sticks N Boulders is for adults only.",
  /** Rendered with "Terms" and "Privacy Policy" as links. */
  documentsBefore: "I accept the ",
  terms: "Terms",
  documentsMiddle: " and have read the ",
  privacy: "Privacy Policy",
  missing: "Tick both boxes to carry on.",
  stale: "These have just been updated. Reload the app to see the latest version.",
  failed: "Couldn’t save that. Check your connection and try again.",
  submit: "Continue",
} as const;

export const HEALTH_COPY = {
  heading: "Health information",
  body: "Bodyweight, training notes (including on days you mark as not training), your replies on clips, injury or pain you write, and video can reveal health information. Notifications about your clips and replies reach your coach by email through our email provider, and an email already sent cannot be taken back.",
  agree: "I agree to SNB storing and showing it to my linked coach, including by email",
  optional:
    "Optional. You can change this any time on Me. If you skip it, bodyweight, notes (including on days you mark as not training), replies and video stay off, and nothing of yours is deleted yet. If you never agree, or do not agree to a new version, we plan to delete what is hidden 12 months after we first hid it, and we will email you 30 days before. If you turn it off later, your coach stops seeing them (they may still have what they saw before) and we hold them for 90 days, then delete them.",
  /**
   * Shown instead of `optional` on /welcome, where the tick is required to
   * create an account. States the requirement, why, and the way out. Required means a condition of creating the
   * account, not of keeping it: withdrawing switches the health features off and the rest of the app keeps working.
   */
  required:
    "Required to create an account, because bodyweight, notes, replies and video are part of how the app works. You can take it back any time on Me and the rest of the app keeps working: bodyweight, notes (including on days you mark as not training), replies and video then stop being shown to your coach (they may still have what they saw before), you cannot add more, and we hold what is stored for 90 days, then delete it.",
  missing: "Tick the box to create your account.",
  submit: "Continue",
  skip: "Skip for now",
} as const;

export const ALPHA_COPY = {
  heading: "Private alpha",
  body: "SNB is in private alpha. Nothing is guaranteed, including backups: export your log if you need your own copy. Your coach sees what you log.",
  submit: "Got it",
} as const;

export const PRIVACY_COPY = {
  heading: "Privacy",
  documents: "Terms and Privacy Policy",
  age: "18 or over",
  health: "Health information",
  healthHint:
    "Bodyweight, notes on sets, sessions and days you mark as not training, your replies on clips, and video. Your coach sees these only while this is on. Notifications about your clips and replies reach your coach by email through our email provider, and an email already sent cannot be taken back. The fact that you marked days as not training, and your coach's own comments, are not part of this switch.",
  outdated: "The wording changed since you agreed. Turn it on again to agree to the new version.",
  unavailable: "Couldn’t load your privacy choices. Check your connection.",
  failed: "Couldn’t save that. Check your connection and try again.",
} as const;

/** "28 Nov 2026" from an ISO instant, in the reader's zone. */
export function consentDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}
