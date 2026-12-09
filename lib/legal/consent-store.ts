"use client";

import { Query } from "appwrite";
import { browserAppwrite } from "@/appwrite/browser-client";
import { CONSENT_PAGE, CONSENT_TABLE } from "@/appwrite/documents/consent";
import { stateFromRows, type ConsentChange, type ConsentState } from "./consent";
import { clearParked } from "./health-parking";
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
 * Where a file scan the server's per-request ceiling stopped carries on
 * (round-4 N1). Opaque to the browser: it is handed back as it came.
 */
export interface HealthSyncCursor {
  direction: "withhold" | "restore" | "prune";
  buckets: Record<string, string>;
}

/** What the server did about health data on a consent change (docs/health-consent-gate.md). */
export interface HealthSyncSummary {
  direction: "withhold" | "restore";
  /** False when more is left to do; call `finishHealthSync`. A scan the ceiling stopped is never complete. */
  complete: boolean;
  filesLimited?: boolean;
  /** Where the next call carries on; send it back. */
  cursor?: HealthSyncCursor;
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

const pendingKey = (userId: string) => `snb-health-sync-pending:${userId}`;

/**
 * Whether the last health sync for this user did not finish. Kept on the
 * device so the next load picks it up: a sync that stopped at its time budget,
 * or after a request that timed out, is otherwise never retried for a user
 * whose consent is held and who has nothing left to hide.
 */
export function isHealthSyncPending(userId: string): boolean {
  try {
    return window.localStorage.getItem(pendingKey(userId)) === "1";
  } catch {
    return false;
  }
}

const cleanKey = (userId: string) => `snb-health-sync-clean:${userId}`;
const cursorKey = (userId: string) => `snb-health-sync-cursor:${userId}`;

/** How long a stored scan position is trusted: past this the scan starts over rather than skip what was uploaded since. */
const CURSOR_TTL_MS = 60 * 60 * 1000;

/**
 * The latest health row's id, or "none": what a stored cursor is bound to. The
 * direction alone cannot tell a cursor from before a withdraw, re-grant,
 * withdraw cycle from one for the withdrawal now; a new consent row can.
 */
const consentSignature = (userId: string): string => known.get(userId)?.health?.id || "none";

function storedCursor(userId: string, now = Date.now()): HealthSyncCursor | undefined {
  try {
    const raw = window.localStorage.getItem(cursorKey(userId));
    if (!raw) return undefined;
    const [at, signature] = raw.split("|", 2);
    if (!(now - Number(at) < CURSOR_TTL_MS && now >= Number(at))) return undefined;
    if (signature !== consentSignature(userId)) return undefined;
    return JSON.parse(raw.slice(at.length + signature.length + 2)) as HealthSyncCursor;
  } catch {
    return undefined;
  }
}

function storeCursor(userId: string, cursor: HealthSyncCursor | undefined): void {
  try {
    if (cursor) window.localStorage.setItem(cursorKey(userId), `${Date.now()}|${consentSignature(userId)}|${JSON.stringify(cursor)}`);
    else window.localStorage.removeItem(cursorKey(userId));
  } catch {
    // Storage blocked: the next load starts the scan from the beginning.
  }
}

/**
 * How long a clean, complete sync is trusted on this device before the next
 * load runs one again. A no-op athlete (nothing held, nothing to hide) would
 * otherwise cost a full scan of their rows and of every health bucket on every
 * page load. A day bounds that to one scan per device per day; the Function
 * (live) and the consent change (immediate) cover what happens in between.
 */
export const CLEAN_SYNC_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a complete sync already ran on this device for this exact consent
 * state (`signature`: the latest health row's id, or "none") within the TTL.
 * A new consent row changes the signature, so a change is never skipped.
 */
export function healthSyncRecentlyClean(userId: string, signature: string, now = Date.now()): boolean {
  try {
    const raw = window.localStorage.getItem(cleanKey(userId));
    if (!raw) return false;
    const [recorded, at] = raw.split("|");
    return recorded === signature && now - Number(at) < CLEAN_SYNC_TTL_MS && now >= Number(at);
  } catch {
    return false;
  }
}

function setHealthSyncClean(userId: string, signature: string): void {
  try {
    window.localStorage.setItem(cleanKey(userId), `${signature}|${Date.now()}`);
  } catch {
    // Storage blocked: the sync simply runs next load as well.
  }
}

function setHealthSyncPending(userId: string, pending: boolean): void {
  try {
    if (pending) window.localStorage.setItem(pendingKey(userId), "1");
    else window.localStorage.removeItem(pendingKey(userId));
  } catch {
    // Storage blocked: the next consent read still finds anything held.
  }
}

/** Whether any health data is still held back for this user (their own holds, readable by them). */
export async function heldRowsRemain(userId: string): Promise<boolean> {
  const { tables, databaseId } = browserAppwrite();
  try {
    const page = await tables.listRows({
      databaseId,
      tableId: "health_holds",
      queries: [Query.equal("athlete_id", userId), Query.limit(1)],
      ttl: 0,
    });
    return page.rows.length > 0;
  } catch {
    // No table yet (v30 not applied), or offline: nothing known to be held.
    return false;
  }
}

/**
 * Records `changes` and returns the state the server now holds, with what the
 * server did about health data when the change was to the health consent.
 * Throws ConsentSaveError on a refusal and whatever fetch throws when offline:
 * the screens show both as "couldn't save" and keep the person where they are.
 *
 * One exception, so the screen never says "couldn't save" about something that
 * was saved: if the request failed but the consent row is there (the route
 * recorded it and then ran out of time on the sync, or the answer was lost),
 * it answers as saved with a sync that is not complete, and the caller goes on
 * to finish it.
 */
export async function saveConsentsWithSync(
  userId: string,
  source: ConsentSource,
  changes: ConsentChange[],
): Promise<{ state: ConsentState; sync: HealthSyncSummary | null }> {
  // A scan position from before this change is for a consent that is about to
  // be replaced, and a withdraw, re-grant, withdraw cycle gives it the same
  // direction again. The sync this change starts begins from the start.
  storeCursor(userId, undefined);
  let failure: unknown;
  try {
    const { response, json } = await post("/api/consent", { source, consents: changes });
    const body = json as { state?: ConsentState; reason?: string; sync?: HealthSyncSummary };
    if (response.ok && body.state) {
      remember(userId, body.state);
      return { state: body.state, sync: body.sync ?? null };
    }
    failure = new ConsentSaveError(response.status, body.reason ?? null);
    // A refusal with a reason (stale version, not withdrawable) is the server
    // saying no, not a timeout: nothing to recover.
    if (body.reason) throw failure;
  } catch (error) {
    failure = error;
    if (error instanceof ConsentSaveError && error.reason) throw error;
  }
  try {
    const state = await readMyConsents(userId, { fresh: true });
    const applied = changes.every((c) => state[c.kind]?.granted === c.granted && state[c.kind]?.version === c.version);
    if (applied) {
      const health = changes.find((c) => c.kind === "health");
      setHealthSyncPending(userId, true);
      return { state, sync: health ? { direction: health.granted ? "restore" : "withhold", complete: false } : null };
    }
  } catch {
    // Cannot tell: say what we know, which is that it did not save.
  }
  throw failure;
}

export async function saveConsents(userId: string, source: ConsentSource, changes: ConsentChange[]): Promise<ConsentState> {
  return (await saveConsentsWithSync(userId, source, changes)).state;
}

/** One pass of POST /api/consent/sync. Null when it could not be reached or the server refused. */
export async function syncHealthOnce(cursor?: HealthSyncCursor): Promise<HealthSyncSummary | null> {
  try {
    const { response, json } = await post("/api/consent/sync", cursor ? { cursor } : undefined);
    const sync = (json as { sync?: HealthSyncSummary }).sync;
    return response.ok && sync ? sync : null;
  } catch {
    return null;
  }
}

/**
 * Calls the sync until it says it is complete, up to `passes` times. True when
 * it finished. With a user id it records whether it did, so a load after one
 * that did not finish tries again (`isHealthSyncPending`).
 *
 * A scan the server's ceiling stopped answers incomplete with a cursor, which
 * is sent back on the next pass (`start` is the one a caller already holds;
 * otherwise the last one stored on this device within the hour). Only a
 * complete answer is ever recorded as clean (round-4 N1).
 */
export async function finishHealthSync(passes = 10, userId?: string, cleanSignature?: string, start?: HealthSyncCursor): Promise<boolean> {
  let cursor = start ?? (userId ? storedCursor(userId) : undefined);
  for (let i = 0; i < passes; i += 1) {
    const sync = await syncHealthOnce(cursor);
    if (!sync) break;
    if (sync.complete) {
      if (userId) {
        setHealthSyncPending(userId, false);
        storeCursor(userId, undefined);
      }
      // Remembered only when the caller says what state it synced for (the
      // once-per-load pass), never after a change the person just made.
      if (userId && cleanSignature) setHealthSyncClean(userId, cleanSignature);
      return true;
    }
    cursor = sync.cursor;
  }
  if (userId) {
    setHealthSyncPending(userId, true);
    storeCursor(userId, cursor);
  }
  return false;
}

export type DeleteHeldOutcome = "deleted" | "nothing" | "incomplete" | "consent-held";

/**
 * "Delete what's held now": calls POST /api/consent/delete-held until it says
 * it is finished, up to `passes` times. Throws when the server could not be
 * reached or refused for any reason but the consent being held (which is an
 * answer, not a failure). Notes parked on this device go with it, so nothing
 * of what was held is left behind in this browser either.
 */
export async function deleteHeldHealth(userId: string, passes = 20): Promise<DeleteHeldOutcome> {
  let removed = false;
  let cursor: HealthSyncCursor | undefined;
  for (let i = 0; i < passes; i += 1) {
    const { response, json } = await post("/api/consent/delete-held", cursor ? { cursor } : undefined);
    if (response.status === 409) return "consent-held";
    const body = json as { status?: string; complete?: boolean; removed?: boolean; cursor?: HealthSyncCursor };
    if (!response.ok || body.status !== "ok") throw new Error(`delete-held answered ${response.status}`);
    removed ||= body.removed === true;
    if (body.complete) {
      clearParked(userId);
      return removed ? "deleted" : "nothing";
    }
    cursor = body.cursor;
  }
  return "incomplete";
}

/** For tests: forget everything this page load has learned. */
export function resetConsentStore(): void {
  known.clear();
  listeners.clear();
}
