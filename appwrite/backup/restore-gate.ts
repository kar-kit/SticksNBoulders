/**
 * Whether `appwrite:restore --yes` may run, given the health gate's state
 * (docs/backups.md, "Before any restore, switch the health gate off").
 *
 * A restore creates every row and file again, so the validate-row Function
 * hears a create event for each one. Rows are written with the dump's
 * `$createdAt` when the server honours it (`putRow`, [Unverified] on 1.9.6),
 * but files cannot carry one, and a restore that fires create events for a
 * withdrawn athlete's weigh-ins and clips, with the gate on, can delete them
 * (round-2 finding 5). So with the gate on, or with its state unreadable, the
 * restore refuses unless the operator names the override. Pure, so the rule is
 * a unit test.
 *
 *   "on"      the Function's HEALTH_CONSENT_GATE variable is "on"
 *   "off"     it is "off"
 *   "unset"   the variable, or the Function, does not exist: the gate is off
 *   "unknown" the state could not be read (a key without the functions scope, a network error)
 */
export type GateState = "on" | "off" | "unset" | "unknown";

export const RESTORE_GATE_OVERRIDE = "SNB_RESTORE_WITH_GATE_ON";

export function restoreGateVerdict(
  state: GateState,
  env: Record<string, string | undefined>,
): { allow: boolean; message: string } {
  if (state === "off" || state === "unset") return { allow: true, message: `the health gate is ${state}` };
  const overridden = env[RESTORE_GATE_OVERRIDE] === "yes";
  const why =
    state === "on"
      ? "the validate-row Function's HEALTH_CONSENT_GATE is on: it would hear a create event for every restored row and file and can delete a withdrawn athlete's weigh-ins, replies and clips"
      : "the validate-row Function's HEALTH_CONSENT_GATE could not be read (the key may lack the functions scope)";
  if (overridden) return { allow: true, message: `${why}; continuing because ${RESTORE_GATE_OVERRIDE}=yes is set` };
  return {
    allow: false,
    message:
      `${why}. Run HEALTH_CONSENT_GATE=off npm run appwrite:functions first, restore, then npm run health:sync -- --yes, ` +
      `then turn the gate back on (docs/backups.md). To restore anyway, set ${RESTORE_GATE_OVERRIDE}=yes.`,
  };
}
