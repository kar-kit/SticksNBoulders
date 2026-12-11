import type { OutboxKind } from "./outbox";

/**
 * Rule B2 as one pure function (design B2, Mackey's wiring condition).
 *
 * An email is a copy no withdrawal can recall, so gated content is never put
 * in one, and gated existence ("there is a clip", "they replied") is announced
 * only while the athlete holds the health consent. This file is that table and
 * nothing else: no client, no clock, no env. The flusher asks it at SEND time,
 * not at enqueue time, because a withdrawal inside a 15-minute window must
 * still suppress the send.
 *
 * Three rules, per email:
 *
 *   always   1a, 1b, 2, 4: nothing health related. Consent is never read.
 *   degrade  3: a session happened (ungated), but the clip line only while consent is held.
 *            6: a coach commented (ungated), but the comment TEXT only while consent is held or the gate is off;
 *            otherwise the text-free "your coach commented, open the app" body (Mackey F2: coach text can infer health).
 *   gated    5, 7a and 7b: the email itself is gated existence or carries gated words. Held or gate off: send.
 *            Withheld: send nothing. Unknown: send nothing and look again. (7b answers a thread that quotes the athlete's
 *            own reply, which is withheld text once consent is withdrawn.)
 *
 * The four states a gated send can find (design B1):
 *   off       the consent gate is off, so nothing is withheld
 *   held      a current grant
 *   withheld  never agreed, or withdrew
 *   unknown   unreadable, a wording this deploy does not know (`held: null`),
 *             or the gate setting itself is not declared. NEVER read as off.
 */

export type ThreadVariant = "comment" | "athlete-reply" | "coach-reply";
export type B2Rule = "always" | "degrade" | "gated";
export type ConsentState = "off" | "held" | "withheld" | "unknown";
/** The consent gate as the flusher's environment declares it. `unset` is not `off`. */
export type GateSetting = "on" | "off" | "unset";

declare const CLEARED: unique symbol;

/**
 * Proof that B2 was asked. The only way to get one is `decide` returning a
 * send, so a build step that takes a `Cleared` cannot be called for a gated
 * row that was never checked. `clips` is whether gated content may be drawn:
 * the clip line (3) or the comment text (6).
 */
export interface Cleared {
  readonly [CLEARED]: true;
  readonly clips: boolean;
}

const cleared = (clips: boolean): Cleared => ({ clips }) as Cleared;

/**
 * Which rule an email is under. A thread email with no variant is `gated`:
 * if the caller cannot say whose words it carries, assume they are the athlete's.
 */
export function b2Rule(kind: OutboxKind, variant?: ThreadVariant): B2Rule {
  switch (kind) {
    case "access_redeemed":
    case "welcome":
    case "program_updated":
    case "weekly_summary":
      return "always";
    case "workout_completed":
      return "degrade";
    case "clips_ready":
      return "gated";
    case "thread":
      // 6 (a coach's opening comment) degrades: text only while consent is open. 7a and 7b are gated.
      return variant === "comment" ? "degrade" : "gated";
  }
}

/**
 * The state from the gate and the answer `consentHeld` gave
 * (appwrite/documents/health-gate-fn.ts). Gate off means nothing is withheld,
 * and the answer is not asked. A gate that is not declared, or is declared on
 * and unreadable, is unknown: the live Functions run with the gate on, so a
 * flusher that cannot tell must not guess "off".
 */
export function consentState(gate: GateSetting, held: boolean | null): ConsentState {
  if (gate === "off") return "off";
  if (gate === "unset") return "unknown";
  return held === true ? "held" : held === false ? "withheld" : "unknown";
}

export type Verdict =
  | { action: "send"; cleared: Cleared }
  | { action: "skip"; reason: "no-consent" }
  /** Do not send now, ask again later. The caller bounds how many times. */
  | { action: "defer" };

export function decide(rule: B2Rule, state: ConsentState): Verdict {
  const open = state === "off" || state === "held";
  switch (rule) {
    case "always":
      return { action: "send", cleared: cleared(false) };
    case "degrade":
      return { action: "send", cleared: cleared(open) };
    case "gated":
      if (open) return { action: "send", cleared: cleared(true) };
      return state === "withheld" ? { action: "skip", reason: "no-consent" } : { action: "defer" };
  }
}

/** For a test or a build step that must make a `Cleared` for a rule that needs none. Not a way round `decide`. */
export const clearedFor = (rule: B2Rule, state: ConsentState): Cleared | null => {
  const verdict = decide(rule, state);
  return verdict.action === "send" ? verdict.cleared : null;
};

/**
 * Reads the gate from the flusher's environment the way the rest of the code
 * does: `HEALTH_CONSENT_GATE=on` is the Functions' switch (`gateOn`) and
 * `NEXT_PUBLIC_CONSENT_FLOW=on` is the app's (`consentFlowOn`). Either "on"
 * means on. Only an explicit `HEALTH_CONSENT_GATE=off` (with the app flag not
 * on) means off. Anything else is `unset`, which `consentState` reads as
 * unknown, because production runs with the gate on and a flusher whose env
 * file forgot the line must not send gated emails to everyone.
 */
export function gateSettingFrom(env: Readonly<Record<string, string | undefined>>): GateSetting {
  if (env.HEALTH_CONSENT_GATE === "on" || env.NEXT_PUBLIC_CONSENT_FLOW === "on") return "on";
  if (env.HEALTH_CONSENT_GATE === "off") return "off";
  return "unset";
}
