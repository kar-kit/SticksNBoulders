import { browserAppwrite } from "@/appwrite/browser-client";
import type { EstimatedInput, EstimatedWeek, ReferenceMaxEntry, StoredKind } from "./reference-max";
import { readEstimatedMaxes, readEstimatedWeeks, readReferenceMaxes, type MaxReader } from "./reference-max-read";

/**
 * Reading an athlete's reference maxes, from the browser.
 *
 * The reads themselves live in reference-max-read.ts, shared with the read
 * API (F29); this passes them the signed-in session's tables.
 *
 * The coach reads through the circle team, so this works unchanged whether the
 * caller is the athlete or their coach, and stops working the moment a link is
 * revoked. There is no branch on who is asking.
 */

/**
 * The most recent maxes entered for this athlete, across every exercise.
 * Newest first, capped; see reference-max-read.ts.
 */
export async function fetchReferenceMaxes(athleteId: string): Promise<ReferenceMaxEntry[]> {
  const { tables, databaseId } = browserAppwrite();
  return readReferenceMaxes(tables as unknown as MaxReader, databaseId, athleteId);
}

/** The best e1RM on each lift, off the rollups. See reference-max-read.ts. */
export async function fetchEstimatedMaxes(athleteId: string): Promise<Map<string, EstimatedInput>> {
  const { tables, databaseId } = browserAppwrite();
  return readEstimatedMaxes(tables as unknown as MaxReader, databaseId, athleteId);
}

/** Every week's best e1RM on each lift, off the rollups. See reference-max-read.ts. */
export async function fetchEstimatedWeeks(athleteId: string): Promise<EstimatedWeek[]> {
  const { tables, databaseId } = browserAppwrite();
  return readEstimatedWeeks(tables as unknown as MaxReader, databaseId, athleteId);
}

export interface SetMaxRequest {
  athleteId: string;
  exerciseId: string;
  kind: StoredKind;
  valueKg: number;
  /** Omitted means "from now". */
  effectiveFrom?: Date;
  /** The athlete's own unproven word (v33). Only ever set by `reportMax`. */
  source?: "self_reported";
}

/**
 * Sets a max, through the server.
 *
 * Not a browser write, and that is the design rather than an inconvenience:
 * Appwrite constrains who may read a row but not what the row claims, so a
 * client able to create one could create it carrying another athlete's id.
 * The route checks the caller is the athlete or actively coaches them.
 *
 * Called from the inline editor in CURRENT MAXES on Athlete View (Order 25).
 */
export async function setReferenceMax(input: SetMaxRequest): Promise<string> {
  const { account } = browserAppwrite();
  const { jwt } = await account.createJWT();

  const response = await fetch("/api/reference-max", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${jwt}` },
    body: JSON.stringify({
      athleteId: input.athleteId,
      exerciseId: input.exerciseId,
      kind: input.kind,
      valueKg: input.valueKg,
      effectiveFrom: input.effectiveFrom?.toISOString(),
      ...(input.source ? { source: input.source } : {}),
    }),
  });

  const body = (await response.json().catch(() => ({}))) as { rowId?: string; reason?: string; error?: string };
  if (response.status === 409 && body.error === "exists") throw new MaxExistsError();
  if (!response.ok) {
    // The server's reason when it has one -- "A max over 600kg is a typo" is
    // worth showing; "failed" is not.
    throw new Error(body.reason ?? `could not set max: ${response.status}`);
  }
  return body.rowId ?? "";
}

/** The lift already has a max row from somebody, so a reported one was refused. */
export class MaxExistsError extends Error {
  constructor() {
    super("that lift already has a max");
  }
}

/**
 * The athlete's own word for the best one rep max they have ever lifted, on a
 * lift they have not done in the app. Stored as a self-reported `tested` row
 * that no percentage, record or DOTS score ever reads
 * (lib/strength/reference-max.ts). Refused with `MaxExistsError` when the lift
 * already has a row from anyone.
 */
export function reportMax(input: { athleteId: string; exerciseId: string; valueKg: number }): Promise<string> {
  return setReferenceMax({ ...input, kind: "tested", source: "self_reported" });
}

/** Removes a max. The undo for a typo, and the table's only edit. */
export async function removeReferenceMax(rowId: string): Promise<void> {
  const { account } = browserAppwrite();
  const { jwt } = await account.createJWT();

  const response = await fetch(`/api/reference-max?id=${encodeURIComponent(rowId)}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${jwt}` },
  });
  if (!response.ok) throw new Error(`could not remove max: ${response.status}`);
}
