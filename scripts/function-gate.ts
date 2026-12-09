import { Query, type Functions } from "node-appwrite";
import type { GateState } from "../appwrite/backup/restore-gate";

/**
 * The validate-row Function's `HEALTH_CONSENT_GATE`, as scripts read it
 * (docs/health-consent-gate.md). One read, shared by `appwrite:restore` and
 * the proxy worker.
 *
 *   "on"/"off"  the variable's value
 *   "unset"     the variable, or the Function, does not exist: the gate is off
 *   "unknown"   it could not be read (a key without the functions scope, a network error)
 */
export async function validateRowGateState(functions: Pick<Functions, "listVariables">): Promise<GateState> {
  try {
    const { variables } = await functions.listVariables({ functionId: "validate-row", queries: [Query.limit(100)] });
    const value = variables.find((v) => v.key === "HEALTH_CONSENT_GATE")?.value;
    return value === "on" ? "on" : value === "off" ? "off" : "unset";
  } catch (error) {
    // The Function is not deployed: there is no gate.
    return (error as { code?: unknown } | null)?.code === 404 ? "unset" : "unknown";
  }
}

/** How often a real run of the worker repeats the "could not read" note (it runs from a timer, every minute). */
export const UNREADABLE_GATE_NOTE_EVERY_MS = 60 * 60 * 1000;

/**
 * Round-5 (item 4). Whether `workerGateWarning` is said on this run. A
 * mismatch ("on") is said every time. "Could not read it" is the case of a key
 * without the functions scope with the worker's own gate off, which is the
 * deployed default, so it is said on every dry run and, on a real run, once an
 * hour: a real run that never said it left an operator who thought the worker
 * was gated with nothing to tell them it could not be checked, and one that
 * said it every minute would fill the journal. `lastSaidAt` is when a real run
 * last said it (null: never). Pure, so every case is a unit test.
 */
export function gateWarningDue(functionGate: GateState, confirmed: boolean, lastSaidAt: number | null, now: number): boolean {
  if (functionGate === "on") return true;
  if (functionGate !== "unknown") return false;
  if (!confirmed) return true;
  return lastSaidAt === null || !(now - lastSaidAt < UNREADABLE_GATE_NOTE_EVERY_MS) || now < lastSaidAt;
}

/**
 * Round-4 (item 8). The proxy worker asks the consent question only when its
 * own environment has `HEALTH_CONSENT_GATE=on` (make-clip-proxies.mts), a
 * second switch beside the Function's. With the Function's gate on and the
 * worker's off, the worker makes shared proxies for athletes who withdrew.
 * The Function still judges the proxy's upload, but the worker is meant to be
 * the first line, so the mismatch is said at the start of every run, loudly.
 * Null when there is nothing to say. Pure, so every case is a unit test.
 */
export function workerGateWarning(workerGateOn: boolean, functionGate: GateState): string | null {
  if (workerGateOn) return null;
  if (functionGate === "on") {
    return (
      "WARNING: the validate-row Function's HEALTH_CONSENT_GATE is ON but this worker's is not. It will make and share " +
      "proxies for athletes who have not given the health consent. Set HEALTH_CONSENT_GATE=on in this worker's environment " +
      "(the Environment= line in snb-clip-proxies.service, docs/video-proxy.md; or .env.local) and run again."
    );
  }
  if (functionGate === "unknown") {
    return (
      "note: could not read the validate-row Function's HEALTH_CONSENT_GATE (the key may lack the functions scope), so this " +
      "worker cannot tell whether its own HEALTH_CONSENT_GATE should be on. If the Function's gate is on, set it here too " +
      "(docs/video-proxy.md, docs/health-consent-gate.md go-live step 6)."
    );
  }
  return null;
}
