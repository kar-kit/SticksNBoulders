import type { HealthGateStatus } from "./health-gate";

/**
 * What the screens say when bodyweight, notes or video are switched off by the
 * health-information consent (docs/health-consent-gate.md). Plain British
 * English, one place, so the screens, the tests and the e2e script agree.
 * Each line says what is off, why, that nothing was deleted, and where to
 * turn it back on.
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
  bodyweight: line("New weigh-ins can't be saved, and your coach can't see the ones you have. Nothing is deleted."),
  notes: line("Notes can't be saved, and your coach can't see the ones you have. Nothing is deleted."),
  video: line("Clips can't be added, and your coach can't see the ones you have. Nothing is deleted."),
  noteFieldOff: "Notes are off",
} as const;

/** Me, Privacy: what the switch does, before and after it is used. */
export const HEALTH_SWITCH_COPY = {
  offEffect:
    "While this is off you can't add bodyweight, notes or video, and your coach can't see any you added before. Nothing is deleted. Turn it on again to bring them back.",
  working: "Updating what your coach can see…",
  doneOff: "Done. Your coach can no longer see your bodyweight, notes or video.",
  doneOn: "Done. Your coach can see your bodyweight, notes and video again.",
  incomplete: "Saved, but we haven't finished updating what your coach can see. We'll keep trying.",
  syncFailed: "Saved, but we couldn't update what your coach can see yet. Check your connection and open this page again.",
} as const;
