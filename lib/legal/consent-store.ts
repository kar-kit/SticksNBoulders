"use client";

import { Query } from "appwrite";
import { browserAppwrite } from "@/appwrite/browser-client";
import { CONSENT_PAGE, CONSENT_TABLE } from "@/appwrite/documents/consent";
import { stateFromRows, type ConsentChange, type ConsentState } from "./consent";
import type { ConsentSource } from "./versions";

/**
 * The browser half of consent evidence (docs/consent.md).
 *
 * Reads go straight to Appwrite: each row is stamped readable by its owner,
 * so asking costs one request and no route. Writes go through POST
 * /api/consent, because the table is server-only and the server, not this
 * file, decides what a valid consent is and what time it was given.
 *
 * Only ever loaded with NEXT_PUBLIC_CONSENT_FLOW on: every importer is itself
 * behind a lazy import guarded by the flag.
 */

/**
 * Per page load, keyed by user, so the gate asks once per app open rather than
 * per navigation, and a second person signing in on the same phone never sees
 * the first person's answers.
 */
const known = new Map<string, ConsentState>();
const listeners = new Set<() => void>();

function remember(userId: string, state: ConsentState) {
  known.set(userId, state);
  for (const listener of listeners) listener();
}

/** What is already known for this user this page load, without asking. */
export const knownConsents = (userId: string): ConsentState | null => known.get(userId) ?? null;

/** Called whenever a read or a write changes what is known. */
export function subscribeConsents(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** This user's rows, newest first and capped, as the latest word per kind. */
export async function readMyConsents(userId: string, options: { fresh?: boolean } = {}): Promise<ConsentState> {
  const cached = known.get(userId);
  if (cached && !options.fresh) return cached;
  const { tables, databaseId } = browserAppwrite();
  const page = await tables.listRows({
    databaseId,
    tableId: CONSENT_TABLE,
    queries: [Query.equal("user_id", userId), Query.orderDesc("accepted_at"), Query.limit(CONSENT_PAGE)],
    ttl: 0,
  });
  const rows = (page.rows as unknown as Array<Record<string, unknown>>).filter((row) => row.user_id === userId);
  const state = stateFromRows(rows.reverse());
  remember(userId, state);
  return state;
}

export class ConsentSaveError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | null,
  ) {
    super(`consent: ${status}${reason ? ` ${reason}` : ""}`);
  }
}

/** What the server did about health data on a consent change (docs/health-consent-gate.md). */
export interface HealthSyncSummary {
  direction: "withhold" | "restore";
  /** False when more is left to do; call `finishHealthSync`. */
  complete: boolean;
}

async function post(path: string, body?: unknown): Promise<{ response: Response; json: Record<string, unknown> }> {
  const { account } = browserAppwrite();
  const { jwt } = await account.createJWT();
  const response = await fetch(path, {
    method: "POST",
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), authorization: `Bearer ${jwt}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { response, json: (await response.json().catch(() => ({}))) as Record<string, unknown> };
}

/**
 * Records `changes` and returns the state the server now holds, with what the
 * server did about health data when the change was to the health consent.
 * Throws ConsentSaveError on a refusal and whatever fetch throws when offline:
 * the screens show both as "couldn't save" and keep the person where they are.
 */
export async function saveConsentsWithSync(
  userId: string,
  source: ConsentSource,
  changes: ConsentChange[],
): Promise<{ state: ConsentState; sync: HealthSyncSummary | null }> {
  const { response, json } = await post("/api/consent", { source, consents: changes });
  const body = json as { state?: ConsentState; reason?: string; sync?: HealthSyncSummary };
  if (!response.ok || !body.state) throw new ConsentSaveError(response.status, body.reason ?? null);
  remember(userId, body.state);
  return { state: body.state, sync: body.sync ?? null };
}

export async function saveConsents(userId: string, source: ConsentSource, changes: ConsentChange[]): Promise<ConsentState> {
  return (await saveConsentsWithSync(userId, source, changes)).state;
}

/** One pass of POST /api/consent/sync. Null when it could not be reached or the server refused. */
export async function syncHealthOnce(): Promise<HealthSyncSummary | null> {
  try {
    const { response, json } = await post("/api/consent/sync");
    const sync = (json as { sync?: HealthSyncSummary }).sync;
    return response.ok && sync ? sync : null;
  } catch {
    return null;
  }
}

/** Calls the sync until it says it is complete, up to `passes` times. True when it finished. */
export async function finishHealthSync(passes = 10): Promise<boolean> {
  for (let i = 0; i < passes; i += 1) {
    const sync = await syncHealthOnce();
    if (!sync) return false;
    if (sync.complete) return true;
  }
  return false;
}

/** For tests: forget everything this page load has learned. */
export function resetConsentStore(): void {
  known.clear();
  listeners.clear();
}
