import { ATHLETE_CAP, VAT_NOTE } from "./config";

/**
 * Questions a coach asks before handing over a squad. Every answer stays
 * within what is built or to a stated plan; where something is not built, the
 * answer says so, because a coach who finds out later does not forgive it.
 *
 * Plain strings on purpose: the same list renders the accordion and the
 * FAQPage structured data, and the two must never disagree.
 */
export interface Faq {
  q: string;
  a: string;
}

export const FAQS: Faq[] = [
  {
    q: "Do my athletes pay?",
    a: `No. Athletes join with your invite code and use the app free. You pay one price per coach, for up to ${ATHLETE_CAP} athletes. ${VAT_NOTE}`,
  },
  {
    q: "Is this an AI coach?",
    a: "No. It does not write programs, change your numbers or overrule you. It holds the program, the logging and the video so your time goes on coaching. Suggested loads for the next set are shown to the athlete and can always be overridden.",
  },
  {
    q: "Can I bring my existing programs across?",
    a: "There is no spreadsheet import yet. You write blocks in the editor and copy a day or a week forward. How your spreadsheet is laid out decides whether import is built next, so tell us when you request access.",
  },
  {
    q: "Does it work in the gym with no signal?",
    a: "Logging does. Sets are saved on the phone and sync when the signal comes back, so a basement gym does not lose a session.",
  },
  {
    q: "Is there an app to download?",
    a: "Not from an app store. It is a web app that you add to the home screen on iPhone or Android, and it opens full screen like any other app.",
  },
  {
    q: "What happens to my data if I leave?",
    a: "Your training log, every set and session, exports to CSV whenever you want it. Account deletion is handled by email for now, and the Privacy Policy sets out what is kept and for how long.",
  },
  {
    q: "How much video can I store?",
    a: "Video is included in the price. Clips are compressed to 1080p for review. Storage limits are being measured during the beta and will be written down here before anyone is billed.",
  },
  {
    q: "When do founding places open?",
    a: "The product is in private beta with one coach. The first coaches get in from January 2027. Join the list and you hear first.",
  },
];
