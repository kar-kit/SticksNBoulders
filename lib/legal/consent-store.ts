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

/**
 * Records `changes` and returns the state the server now holds. Throws
 * ConsentSaveError on a refusal and whatever fetch throws when offline: the
 * screens show both as "couldn't save" and keep the person where they are.
 */
export async function saveConsents(userId: string, source: ConsentSource, changes: ConsentChange[]): Promise<ConsentState> {
  const { account } = browserAppwrite();
  const { jwt } = await account.createJWT();
  const response = await fetch("/api/consent", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${jwt}` },
    body: JSON.stringify({ source, consents: changes }),
  });
  const body = (await response.json().catch(() => ({}))) as { state?: ConsentState; reason?: string };
  if (!response.ok || !body.state) throw new ConsentSaveError(response.status, body.reason ?? null);
  remember(userId, body.state);
  return body.state;
}

/** For tests: forget everything this page load has learned. */
export function resetConsentStore(): void {
  known.clear();
  listeners.clear();
}
