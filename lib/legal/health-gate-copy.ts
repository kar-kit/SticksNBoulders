import type { HealthGateStatus } from "./health-gate";
import { BACKUPS_GONE_SENTENCE } from "./backup-window";

/**
 * What the screens say when bodyweight, notes or video are switched off by the
 * health-information consent (docs/health-consent-gate.md). Plain British
 * English, one place, so the screens, the tests and the e2e script agree.
 * Each line says what is off, why, that nothing is deleted straight away, and
 * where to turn it back on. What happens to held data is said once more in
 * HEALTH_SWITCH_COPY.
 */

type Closed = Exclude<HealthGateStatus, "open">;
const WHERE = "Turn it on in Me, under Privacy.";
/** The camera's route sentence: names the thing that is turned on, until the U5 button exists. */
const CAMERA_ROUTE = "Turn health information back on in Me, under Privacy.";
const CAMERA_OFF = "Video is off because health information is off.";

const because: Record<Closed, string> = {
  withdrawn: "You turned health information off.",
  never: "You have not agreed to health information yet.",
  outdated: "The wording changed since you agreed.",
};

const COACH = "Your coach may still have what they saw before.";

/**
 * Per status, what happens to what is hidden. Someone who turned it off
 * (withdrawn) has a date: held 90 days after, then deleted. Someone who never
 * agreed, or whose agreement is to older wording, has none: nothing of theirs
 * is deleted unless they choose to (docs/health-consent-gate.md, "The hold
 * limit").
 */
const afterwards: Record<Closed, string> = {
  withdrawn: "Nothing is deleted straight away: what is held is deleted 90 days after you turned this off.",
  never: "Nothing is deleted yet: what you have stays hidden from your coach until you turn this on or choose to delete it.",
  outdated: "Nothing is deleted yet: what you have stays hidden from your coach until you turn this on or choose to delete it.",
};

const line = (what: string): Record<Closed, string> => ({
  withdrawn: `${because.withdrawn} ${what} ${COACH} ${afterwards.withdrawn} ${WHERE}`,
  never: `${because.never} ${what} ${COACH} ${afterwards.never} ${WHERE}`,
  outdated: `${because.outdated} ${what} ${COACH} ${afterwards.outdated} ${WHERE}`,
});

export const HEALTH_GATE_COPY = {
  videoOff: "Video is off",
  bodyweight: /*#__PURE__*/ line("New weigh-ins can't be saved, and your coach can't see the ones you have."),
  notes: /*#__PURE__*/ line("Notes can't be saved, and your coach can't see the ones you have."),
  video: /*#__PURE__*/ line("Clips can't be added, and your coach can't see the ones you have."),
  sickNote: /*#__PURE__*/ line("A note on days you mark as not training can't be saved, and your coach can't see the ones you have. Marking days as not training still works."),
  replies: /*#__PURE__*/ line("Replies on clips can't be sent, and your coach can't see the ones you have."),
  noteFieldOff: "Notes are off",
  sickNoteFieldOff: "Note on not-training days is off",
  repliesOff: "Replies are off",
} as const;

/**
 * The camera's own line while video is off: what and why, and where to turn it
 * back on. The full paragraph in HEALTH_GATE_COPY.video stays one tap away
 * beside it. A separate export, not a key of HEALTH_GATE_COPY, so the tests
 * that read every value of that object still describe the same text.
 */
export const HEALTH_VIDEO_OFF_LINE: Record<Closed, string> = {
  withdrawn: `${CAMERA_OFF} ${because.withdrawn} ${CAMERA_ROUTE}`,
  never: `${CAMERA_OFF} ${because.never} ${CAMERA_ROUTE}`,
  outdated: `${CAMERA_OFF} ${because.outdated} ${CAMERA_ROUTE}`,
};

/** The label of the disclosure that opens the full HEALTH_GATE_COPY.video text. */
export const HEALTH_VIDEO_OFF_MORE = "What happens to my clips";

/** Me, Privacy: what the switch does, before and after it is used. */
export const HEALTH_SWITCH_COPY = {
  /** Shown while the switch is off because the person turned it off. */
  offEffect:
    "While this is off you can't add bodyweight, notes (including on days you mark as not training), replies on clips or video, and your coach can't see any you added before. Your coach may still have what they saw earlier. Nothing is deleted when you turn this off: it is held, away from your coach, for 90 days, then deleted. Turn it on again within that time to bring it back.",
  /** Shown while the switch is off because the person never agreed. */
  offEffectNever:
    "While this is off you can't add bodyweight, notes (including on days you mark as not training), replies on clips or video, and your coach can't see any you added before. Your coach may still have what they saw earlier. Nothing is deleted yet: what you have stays hidden from your coach until you turn this on, or choose to delete it below. If you never agree, or do not agree to a new version, we plan to delete what is hidden 12 months after we first hid it, and we will email you 30 days before.",
  working: "Updating what your coach can see…",
  doneOff:
    `Done. Your coach can't see your bodyweight, notes (including on days you mark as not training), replies or video in the app. You can still see your own weigh-ins and replies there. Held notes and clips are no longer shown on your sets, sessions and not-training days, but you can ask us for them in your data export. Your coach may still have what they saw before. Everything held is kept for 90 days, then deleted. ${BACKUPS_GONE_SENTENCE} of deletion.`,
  doneOn: "Done. Your coach can see your bodyweight, notes (including on days you mark as not training), replies and video again.",
  incomplete: "Saved, but we haven't finished updating what your coach can see. We'll keep trying.",
  syncFailed: "Saved, but we couldn't update what your coach can see yet. Check your connection and open this page again.",
} as const;

/**
 * Me, Privacy: "Delete what's held now". Shown only while health information is
 * off. Deletes the athlete's held bodyweight, notes (including on days you mark as not training), replies
 * and clips for good, before any 90 days are up (docs/health-consent-gate.md,
 * "The hold limit"). For someone who never agreed it is the only way held data
 * is deleted.
 */
export const HEALTH_DELETE_COPY = {
  button: "Delete what's held now",
  confirmTitle: "Delete your held health information?",
  confirmBody:
    `This permanently deletes the bodyweight entries, notes (including on days you mark as not training), replies and video clips that are held while health information is off. It can't be undone, and turning health information back on will not bring them back. ${BACKUPS_GONE_SENTENCE}.`,
  confirm: "Delete for good",
  cancel: "Keep them",
  done: `Done. What was held has been deleted. ${BACKUPS_GONE_SENTENCE}.`,
  nothing: "Nothing is held right now.",
  failed: "Couldn't finish deleting. Check your connection and try again.",
} as const;
