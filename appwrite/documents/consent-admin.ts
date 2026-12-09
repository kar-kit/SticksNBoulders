import { Client, Query, TablesDB } from "node-appwrite";
import { z } from "zod";
import { changesState, holds, stateFromRows, type ConsentChange, type ConsentState } from "@/lib/legal/consent";
import {
  CONSENT_KINDS,
  CONSENT_SOURCES,
  CURRENT_VERSIONS,
  WITHDRAWABLE_KINDS,
  type ConsentKind,
  type ConsentSource,
} from "@/lib/legal/versions";
import { CONSENT_PAGE, CONSENT_TABLE } from "./consent";
import { REQUEST_FILE_PAGES, syncHealthVisibility, type FileScanCursor, type HealthSyncResult, type HealthSyncStore } from "./health-sync";
import type { RowWriter } from "./row-writer";
import { recordConsent, type WriteDeps } from "./write";

/**
 * /api/consent, server side (schema v28, docs/consent.md).
 *
 * The caller is whoever the JWT says; a body names what they agree to, never
 * who they are. `consents` is server-only (policy.ts consentPermissions), so
 * this module is the only writer, and it only ever appends.
 */

export interface ConsentTables {
  listRows(params: { databaseId: string; tableId: string; queries: string[] }): Promise<{ rows: Array<Record<string, unknown>> }>;
  writer: RowWriter;
}

export function adminConsentTables(client: Client): ConsentTables {
  const db = new TablesDB(client);
  return {
    listRows: (params) => db.listRows(params) as unknown as Promise<{ rows: Array<Record<string, unknown>> }>,
    writer: {
      createRow: (params) => db.createRow(params),
      updateRow: (params) => db.updateRow(params),
      deleteRow: (params) => db.deleteRow(params),
    },
  };
}

/**
 * The read helper: one user's current state, latest row per kind.
 *
 * Newest first with a cap, then put back in write order, so a long history
 * still yields its latest rows rather than its oldest.
 */
export async function consentStateFor(tables: ConsentTables, databaseId: string, userId: string): Promise<ConsentState> {
  const page = await tables.listRows({
    databaseId,
    tableId: CONSENT_TABLE,
    queries: [Query.equal("user_id", userId), Query.orderDesc("accepted_at"), Query.limit(CONSENT_PAGE)],
  });
  return stateFromRows(page.rows.filter((row) => row.user_id === userId).reverse());
}

const healthHeld = (state: ConsentState): boolean => holds(state, "health");

const Body = z.object({
  source: z.enum(CONSENT_SOURCES),
  consents: z
    .array(z.object({ kind: z.enum(CONSENT_KINDS), version: z.string().max(32), granted: z.boolean() }))
    .min(1)
    .max(CONSENT_KINDS.length),
});

export type ConsentReason =
  | "malformed"
  | "duplicate-kind"
  | "stale-version"
  | "not-withdrawable"
  | "age-required";

/**
 * What the health sync reports to the browser: whether it finished and which
 * way it went. Counts and ids stay on the server.
 */
export interface HealthSyncSummary {
  direction: HealthSyncResult["direction"];
  /** False when more is left to do (a big account, a step that failed, or a file scan the ceiling stopped): call /api/consent/sync again. */
  complete: boolean;
  /** Present, and true, when the file scan stopped at its ceiling. Never a reason to treat the athlete as clean. */
  filesLimited?: true;
  /** Where the next call carries on; hand it back as the body's `cursor`. Absent when every bucket was read. */
  cursor?: FileScanCursor;
}

export const summaryOf = (result: Pick<HealthSyncResult, "direction" | "complete" | "filesLimited" | "fileCursor">): HealthSyncSummary => ({
  direction: result.direction,
  complete: result.complete,
  ...(result.filesLimited ? { filesLimited: true as const } : {}),
  ...(result.fileCursor ? { cursor: result.fileCursor } : {}),
});

/** Rows one request may move. A route has a time limit; the browser asks again while `complete` is false. */
export const SYNC_BUDGET = 60;

/**
 * What a request may spend: the rows, and a ceiling on the bucket scans
 * (`REQUEST_FILE_PAGES`, round-2 finding 4, shared by the three buckets).
 * Past the ceiling the result says `filesLimited`, is not complete, and
 * carries a cursor, so the browser's next request carries on from where this
 * one stopped (round-4 N1). `noteFilesLimited` logs it.
 */
export const REQUEST_SYNC = { budget: SYNC_BUDGET, maxFilePages: REQUEST_FILE_PAGES } as const;

export function noteFilesLimited(where: string, result: { filesLimited: boolean }): void {
  if (result.filesLimited) console.warn(`[consent] ${where}: the file scan hit its ceiling (${REQUEST_FILE_PAGES} list calls); answering incomplete, the browser carries on from the cursor`);
}

export type SaveConsentResult =
  | { status: "invalid"; reason: ConsentReason }
  | { status: "saved"; written: number; state: ConsentState; sync?: HealthSyncSummary };

/**
 * Validates a submission against lib/legal/versions.ts. Pure, so every rule
 * is a unit test.
 *
 * - every kind once;
 * - the version must be today's, so nobody can be recorded as agreeing to
 *   wording that is no longer, or not yet, the wording (a stale tab gets
 *   "stale-version" and reloads);
 * - only health can be withdrawn here; the others end by closing the account;
 * - a terms or privacy acceptance must carry an 18+ confirmation in the same
 *   request, so there is never a row saying someone accepted the Terms
 *   without saying they are old enough to.
 */
export function readSubmission(
  body: unknown,
): { ok: true; source: ConsentSource; changes: ConsentChange[] } | { ok: false; reason: ConsentReason } {
  const parsed = Body.safeParse(body);
  if (!parsed.success) return { ok: false, reason: "malformed" };
  const { source, consents } = parsed.data;
  const kinds = new Set<ConsentKind>();
  for (const change of consents) {
    if (kinds.has(change.kind)) return { ok: false, reason: "duplicate-kind" };
    kinds.add(change.kind);
    if (change.version !== CURRENT_VERSIONS[change.kind]) return { ok: false, reason: "stale-version" };
    if (!change.granted && !WITHDRAWABLE_KINDS.includes(change.kind)) return { ok: false, reason: "not-withdrawable" };
  }
  const grantsDocuments = consents.some((c) => (c.kind === "terms" || c.kind === "privacy") && c.granted);
  const confirmsAge = consents.some((c) => c.kind === "age18" && c.granted);
  if (grantsDocuments && !confirmsAge) return { ok: false, reason: "age-required" };
  return { ok: true, source, changes: consents };
}

/** Age first, so a request that dies halfway never leaves terms without 18+. */
const WRITE_ORDER: readonly ConsentKind[] = ["age18", "terms", "privacy", "health"];

type Ctx = {
  tables: ConsentTables;
  databaseId: string;
  callerId: string;
  now: () => Date;
  newId: () => string;
  /**
   * The health-consent sync's store (docs/health-consent-gate.md). Given by
   * the route, which only exists while NEXT_PUBLIC_CONSENT_FLOW is on. Absent
   * in every caller that predates B1, and then a health change records
   * evidence and does nothing else, exactly as it did.
   */
  health?: HealthSyncStore;
};

export async function saveConsents(ctx: Ctx, body: unknown): Promise<SaveConsentResult> {
  const submission = readSubmission(body);
  if (!submission.ok) return { status: "invalid", reason: submission.reason };

  let state = await consentStateFor(ctx.tables, ctx.databaseId, ctx.callerId);
  const deps: WriteDeps = { writer: ctx.tables.writer, databaseId: ctx.databaseId, newId: ctx.newId, now: ctx.now };
  const ordered = [...submission.changes].sort((a, b) => WRITE_ORDER.indexOf(a.kind) - WRITE_ORDER.indexOf(b.kind));
  // The current state is "latest accepted_at per kind", so two rows of one
  // kind must never share an instant: a grant and a withdrawal tapped inside
  // the same millisecond would otherwise tie, and the tie would be broken by
  // whatever order Appwrite happens to return. Each write is stamped at least
  // a millisecond after everything already recorded for this user.
  let last = Math.max(0, ...Object.values(state).map((r) => (r ? Date.parse(r.acceptedAt) : 0)));
  const stamp = () => {
    last = Math.max(ctx.now().getTime(), last + 1);
    return new Date(last);
  };
  let written = 0;
  let healthChanged = false;
  for (const change of ordered) {
    // A repeated identical grant is a no-op: a double tap or a retry must not
    // pad the evidence with rows that say nothing new.
    if (!changesState(state, change)) continue;
    await recordConsent({ ...deps, now: stamp }, { userId: ctx.callerId }, { ...change, source: submission.source });
    written += 1;
    if (change.kind === "health") healthChanged = true;
  }
  if (written > 0) state = await consentStateFor(ctx.tables, ctx.databaseId, ctx.callerId);
  if (!(healthChanged && ctx.health)) return { status: "saved", written, state };

  // The evidence is written; now make the product agree with it. A failure
  // here never undoes the consent row (that is the athlete's word, and the
  // evidence of it): it answers "not complete" and the browser asks again.
  try {
    const result = await syncHealthVisibility(ctx.health, ctx.callerId, REQUEST_SYNC);
    noteFilesLimited("consent change", result);
    return { status: "saved", written, state, sync: summaryOf(result) };
  } catch (error) {
    console.error("[consent] health sync failed", error);
    return { status: "saved", written, state, sync: { direction: healthHeld(state) ? "restore" : "withhold", complete: false } };
  }
}
