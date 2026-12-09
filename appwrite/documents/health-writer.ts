import { HEALTH_FIELD_COLUMNS, isHealthRow, type HealthGate } from "@/lib/legal/health-gate";
import { HealthConsentRequiredError } from "@/lib/legal/health-gate-error";
import type { RowWriter } from "./row-writer";
import { SICK_NOTE_MAX } from "./sick";
import { SESSION_NOTES_MAX, SET_NOTES_MAX } from "./write";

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
 * A note that is left out is not lost: `park` is given it (the browser keeps
 * it on the device, lib/legal/health-parking.ts) and it is written when the
 * consent is back (`planReplay`). Withdrawing deletes nothing, including a
 * note the athlete typed offline and that reached this writer late.
 *
 * A gate that cannot tell (offline) throws, and the queue retries.
 */

const hasValue = (value: unknown): boolean => typeof value === "string" && value.trim() !== "";

type Params = { tableId: string; rowId: string; data?: Record<string, unknown> };

/** Where a note that cannot be written yet is kept. */
export type ParkNote = (note: { tableId: string; rowId: string; notes: string }) => void;

/** What to write instead: the data without its health values, or a refusal. */
async function gated<T extends Params>(gate: HealthGate, params: T, park?: ParkNote): Promise<T> {
  const { tableId, data } = params;
  if (tableId === "bodyweight_entries") {
    if (!(await gate.allowed())) throw new HealthConsentRequiredError("bodyweight");
    return params;
  }
  // An athlete's own reply on a clip thread is health text: refused, like a
  // weigh-in. A coach's comment never matches (isHealthRow asks who wrote it).
  if (tableId === "set_comments" && data && isHealthRow(tableId, data)) {
    if (!(await gate.allowed())) throw new HealthConsentRequiredError("replies");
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
  // A sick day's free text is its `note` column (a set's and a session's is
  // `notes`); both are parked, as `notes`, so none is dropped (round-2 L1).
  const noteColumn = tableId === "sick_days" ? "note" : "notes";
  const note = data[noteColumn];
  if (carried.includes(noteColumn) && typeof note === "string") park?.({ tableId, rowId: params.rowId, notes: note });
  return { ...params, data: rest };
}

export function gateRowWriter(inner: RowWriter, gate: HealthGate, park?: ParkNote): RowWriter {
  return {
    createRow: async (params) => inner.createRow(await gated(gate, params, park)),
    updateRow: async (params) => inner.updateRow(await gated(gate, params, park)),
    deleteRow: (params) => inner.deleteRow(params),
  };
}

/**
 * What to do with a parked note now the consent is back, given what the row
 * carries.
 *
 *   - the row has no note: write it;
 *   - the row already has it (as the whole note, or as one part of a join): done, drop it;
 *   - the row has a different note: join them when they fit the column, so the
 *     athlete's later words and the parked ones both survive;
 *   - they do not fit: keep it parked, because dropping either would lose it.
 */
export function planReplay(
  tableId: "sets" | "sessions" | "sick_days",
  existing: string | null,
  parked: string,
): { action: "write"; notes: string } | { action: "drop" } | { action: "keep" } {
  const max = tableId === "sets" ? SET_NOTES_MAX : tableId === "sessions" ? SESSION_NOTES_MAX : SICK_NOTE_MAX;
  const now = (existing ?? "").trim();
  const note = parked.trim();
  if (!note) return { action: "drop" };
  if (!now) return { action: "write", notes: note.slice(0, max) };
  // The very same note, or one already joined in: done. Not a substring, which
  // would drop a different note that merely sits inside a longer one.
  if (now === note || now.split("\n\n").some((part) => part.trim() === note)) return { action: "drop" };
  const joined = `${now}\n\n${note}`;
  return joined.length <= max ? { action: "write", notes: joined } : { action: "keep" };
}
