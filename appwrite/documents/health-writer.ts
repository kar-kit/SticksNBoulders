import { HEALTH_FIELD_COLUMNS, type HealthGate } from "@/lib/legal/health-gate";
import { HealthConsentRequiredError } from "@/lib/legal/health-gate-error";
import type { RowWriter } from "./row-writer";

/**
 * The browser's half of the health-consent gate, as a decorator on the row
 * writer (docs/health-consent-gate.md).
 *
 * Why here and not in write.ts. Every browser write already reaches Appwrite
 * through one `RowWriter`, so wrapping it applies one rule at the one
 * chokepoint, driven by the registry in lib/legal/health-gate.ts, and leaves
 * write.ts exactly as it was. With the consent flow off nothing wraps
 * anything (`browserWriteDeps` hands out the plain writer), so there is no
 * flag-off path through this file at all.
 *
 * The rules, for a gate that says "not held":
 *
 *   - a weigh-in create or update is refused (HealthConsentRequiredError, a
 *     400, which the offline queue keeps as evidence rather than retrying);
 *   - on a set or a session, a note or clip column carrying a value is left
 *     out of the write and the rest goes through: the load and reps are not
 *     health data, and a set that fails to log for a note is worse than a note
 *     that is dropped;
 *   - the exception is a write that is only a clip being attached (nothing
 *     else in it): refused, so the queue can say the clip did not land and
 *     discard its file instead of recording a no-op as success;
 *   - null and blank values pass. Clearing a note or detaching a clip is the
 *     athlete removing data and is always allowed; so is a delete.
 *
 * A gate that cannot tell (offline) throws, and the queue retries.
 */

const hasValue = (value: unknown): boolean => typeof value === "string" && value.trim() !== "";

type Params = { tableId: string; data?: Record<string, unknown> };

/** What to write instead: the data without its health values, or a refusal. */
async function gated<T extends Params>(gate: HealthGate, params: T): Promise<T> {
  const { tableId, data } = params;
  if (tableId === "bodyweight_entries") {
    if (!(await gate.allowed())) throw new HealthConsentRequiredError("bodyweight");
    return params;
  }
  const columns = (HEALTH_FIELD_COLUMNS as Record<string, readonly string[] | undefined>)[tableId];
  if (!columns || !data) return params;
  const carried = columns.filter((column) => hasValue(data[column]));
  if (carried.length === 0) return params;
  if (await gate.allowed()) return params;

  const rest = Object.fromEntries(Object.entries(data).filter(([key]) => !carried.includes(key)));
  const onlyAClip =
    carried.includes("video_file_id") && Object.keys(rest).every((key) => (columns as readonly string[]).includes(key));
  if (onlyAClip) throw new HealthConsentRequiredError("video");
  return { ...params, data: rest };
}

export function gateRowWriter(inner: RowWriter, gate: HealthGate): RowWriter {
  return {
    createRow: async (params) => inner.createRow(await gated(gate, params)),
    updateRow: async (params) => inner.updateRow(await gated(gate, params)),
    deleteRow: (params) => inner.deleteRow(params),
  };
}
