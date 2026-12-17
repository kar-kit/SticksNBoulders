import { HEALTH_GATE_COPY, HEALTH_VIDEO_OFF_LINE } from "@/lib/legal/health-gate-copy";
import { parkedClipText } from "./parked-copy";

/**
 * What one clip's status says, everywhere it is said.
 *
 * One condition used to be worded four ways (the camera, the camera's pending
 * label, the Clips tab and the Feedback row). Every screen now asks this pure
 * function and prints the answer, so a state cannot read differently on
 * different screens. No React, no storage, no clock of its own: the caller
 * hands in `now`, which is what makes the 20 second rule testable.
 *
 * Only the states that exist today are answered. The union and the input are
 * shaped for the rest (PRs A to D): see the comments on `ClipStatusKind` and
 * `ClipStatusInput`. Adding a kind is a compile error in `ClipStatusLine`'s
 * exhaustive switch until that kind has a place to show.
 */

/** No movement in the percent for this long and the line says the signal is slow. */
export const SLOW_AFTER_MS = 20_000;

/**
 * Implemented now: idle, sending, slow, waiting, parked, held, consent-off.
 *
 * Planned, not built, so not in the union yet (each arrives with the work that
 * can tell the state apart): retrying and waiting-for-network (the resumable
 * transport's status), paused until the athlete returns, resumed, "Clip sent",
 * and consent-needs-review with its button.
 *
 * `parked` is a clip the app has stopped retrying by itself (park.ts). It is
 * not "waiting": nothing will send it until the athlete chooses Try again.
 */
export type ClipStatusKind = "idle" | "sending" | "slow" | "waiting" | "parked" | "held" | "consent-off";

/** What the athlete can press, once a state has a button. Nothing returns one yet. */
export interface ClipStatusAction {
  kind: string;
  label: string;
}

export interface ClipStatus {
  kind: ClipStatusKind;
  /** The short form, for the face of a control: "Sending 37%", "Add video". */
  label: string;
  /** The full line for a status row. */
  text: string;
  /** A second, quieter line beneath it. */
  hint?: string;
  /** 0 to 100, whole, for the kinds that are sending. */
  percent?: number;
  action?: ClipStatusAction;
}

/** The part of a pending-store entry this reads. The store's own type has more. */
export interface PendingEntryView {
  startedAt?: number;
  attempts?: number;
  /** Set once the app has stopped retrying the clip by itself (park.ts). */
  parkedAt?: number;
}

export interface ClipStatusInput {
  /** The clip is in the pending store: it has not finished and is still the phone's. */
  entry?: PendingEntryView | null;
  /**
   * A transfer running in this tab, with when its percent last moved (epoch
   * ms). Only the screen that started it knows; every other screen passes none.
   */
  progress?: { percent: number; movedAt: number } | null;
  /** The health consent as the screens see it. "unknown" (not read yet) is "open". */
  consent: "open" | "withdrawn" | "never" | "outdated";
  /** Epoch ms. Injected. */
  now: number;
  /** The set already has a clip: the idle button says Replace. */
  hasVideo?: boolean;
  /** Not read yet: "waiting for network" (PRs C and D) will read it. */
  online?: boolean;
}

/** What a clip held because video is off says. Joey's wording; the count is in the text. */
export function heldText(count: number): string {
  return count === 1
    ? "1 clip waiting. It sends when you turn health information back on in Me."
    : `${count} clips waiting. They send when you turn health information back on in Me.`;
}

const clampPercent = (percent: number): number => Math.min(100, Math.max(0, Math.round(percent)));

export function clipStatus(input: ClipStatusInput): ClipStatus {
  const { entry, progress, consent, now } = input;
  const inStore = Boolean(entry) || Boolean(progress);

  // The flag is written out inline, as docs/consent.md requires, so a flag-off
  // build folds this branch away and the consent copy it reads goes with it.
  if (process.env.NEXT_PUBLIC_CONSENT_FLOW === "on" && consent !== "open") {
    // Held: the clip stays on the phone and the app is not sending it. Not
    // "uploading", which is what the Feedback row used to say of it.
    if (inStore) {
      return { kind: "held", label: HEALTH_GATE_COPY.videoOff, text: heldText(1) };
    }
    return { kind: "consent-off", label: HEALTH_GATE_COPY.videoOff, text: HEALTH_VIDEO_OFF_LINE[consent] };
  }

  if (progress) {
    const percent = clampPercent(progress.percent);
    const label = `Sending ${percent}%`;
    if (now - progress.movedAt >= SLOW_AFTER_MS) {
      return { kind: "slow", label, text: `Slow signal. Still sending, ${percent}%.`, percent };
    }
    return { kind: "sending", label, text: label, hint: "Keep SNB open.", percent };
  }

  if (entry && typeof entry.parkedAt === "number" && Number.isFinite(entry.parkedAt)) {
    // Parked: the app is no longer retrying. Not "Open SNB with signal to
    // finish", which is not true of it; the card on the Clips tab has the buttons.
    const text = parkedClipText(entry.startedAt);
    return { kind: "parked", label: "Didn't send", text };
  }

  if (entry) {
    // In the store and nothing running in this tab. On today's code the app
    // picks it up at the next start with signal, so it says what is true: not
    // sent, and what to do. It does not say "sending".
    return { kind: "waiting", label: "Not sent yet", text: "Not sent yet. Open SNB with signal to finish." };
  }

  const label = input.hasVideo ? "Replace video" : "Add video";
  return { kind: "idle", label, text: label };
}

export function clipCountLabel(count: number): string {
  return count === 1 ? "1 clip" : `${count} clips`;
}

/** Most worth saying first: a clip that is stuck over one that is moving. */
const PRIORITY: ClipStatusKind[] = ["held", "parked", "waiting", "slow", "sending"];

export interface ClipSummary {
  count: number;
  /** In front of the text ("2 clips:"). Null when the text already carries the count. */
  prefix: string | null;
  kind: ClipStatusKind;
  text: string;
}

/**
 * One line for a list of clips still on the phone (the Clips tab). With one
 * clip it says that clip's status; with several it does not lend one clip's
 * percent to the rest.
 */
export function summariseClipStatuses(statuses: readonly ClipStatus[]): ClipSummary | null {
  if (statuses.length === 0) return null;
  const lead =
    PRIORITY.map((kind) => statuses.find((status) => status.kind === kind)).find((status) => status !== undefined) ??
    statuses[0];
  const count = statuses.length;
  const prefix = `${clipCountLabel(count)}:`;
  if (lead.kind === "held") return { count, prefix: null, kind: "held", text: heldText(count) };
  if (count === 1) return { count, prefix, kind: lead.kind, text: lead.text };
  if (lead.kind === "sending") return { count, prefix, kind: "sending", text: "Sending" };
  if (lead.kind === "slow") return { count, prefix, kind: "slow", text: "Slow signal. Still sending." };
  return { count, prefix, kind: lead.kind, text: lead.text };
}
