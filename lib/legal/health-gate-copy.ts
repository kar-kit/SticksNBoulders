import type { HealthGateStatus } from "./health-gate";

/**
 * What the screens say when bodyweight, notes or video are switched off by the
 * health-information consent (docs/health-consent-gate.md). Plain British
 * English, one place, so the screens, the tests and the e2e script agree.
 * Each line says what is off, why, that nothing is deleted straight away, and
 * where to turn it back on. What happens to held data (kept 90 days, then
 * deleted, still in backups and the export) is said once, in HEALTH_SWITCH_COPY.
 */

type Closed = Exclude<HealthGateStatus, "open">;
const WHERE = "Turn it on in Me, under Privacy.";

const because: Record<Closed, string> = {
  withdrawn: "You turned health information off.",
  never: "You have not agreed to health information yet.",
  outdated: "The wording changed since you agreed.",
};

const line = (what: string): Record<Closed, string> => ({
  withdrawn: `${because.withdrawn} ${what} ${WHERE}`,
  never: `${because.never} ${what} ${WHERE}`,
  outdated: `${because.outdated} ${what} ${WHERE}`,
});

export const HEALTH_GATE_COPY = {
  videoOff: "Video is off",
  bodyweight: line("New weigh-ins can't be saved, and your coach can't see the ones you have. Nothing is deleted straight away."),
  notes: line("Notes can't be saved, and your coach can't see the ones you have. Nothing is deleted straight away."),
  video: line("Clips can't be added, and your coach can't see the ones you have. Nothing is deleted straight away."),
  noteFieldOff: "Notes are off",
} as const;

/** Me, Privacy: what the switch does, before and after it is used. */
export const HEALTH_SWITCH_COPY = {
  offEffect:
    "While this is off you can't add bodyweight, notes or video, and your coach can't see any you added before. Nothing is deleted when you turn this off: it is held for 90 days, then deleted. Turn it on again within that time to bring it back.",
  working: "Updating what your coach can see…",
  doneOff:
    "Done. Your coach can't see your bodyweight, notes or video in the app, and you won't see them there either while they are held. They are kept for 90 days, then deleted, and you can ask us for them in your data export. Copies in our backups expire within 30 days of deletion. Your coach may still have what they saw before.",
  doneOn: "Done. Your coach can see your bodyweight, notes and video again.",
  incomplete: "Saved, but we haven't finished updating what your coach can see. We'll keep trying.",
  syncFailed: "Saved, but we couldn't update what your coach can see yet. Check your connection and open this page again.",
} as const;

/**
 * Me, Privacy: "Delete what's held now". Shown only while health information is
 * off. Deletes the athlete's held bodyweight, notes and clips for good, before
 * the 90 days are up (docs/health-consent-gate.md, "The hold limit").
 */
export const HEALTH_DELETE_COPY = {
  button: "Delete what's held now",
  confirmTitle: "Delete your held health information?",
  confirmBody:
    "This permanently deletes the bodyweight entries, notes and video clips that are held while health information is off. It can't be undone, and turning health information back on will not bring them back. Copies in our backups expire within 30 days.",
  confirm: "Delete for good",
  cancel: "Keep them",
  done: "Done. What was held has been deleted. Copies in our backups expire within 30 days.",
  nothing: "Nothing is held right now.",
  failed: "Couldn't finish deleting. Check your connection and try again.",
} as const;
