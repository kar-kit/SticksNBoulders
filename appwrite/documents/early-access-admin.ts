import { createHash } from "node:crypto";
import { Query, TablesDB, type Client } from "node-appwrite";
import type { RowWriter } from "./row-writer";
import {
  createEarlyAccessRequest,
  deleteEarlyAccessRequest,
  setEarlyAccessEmailState,
  type EarlyAccessEmailPatch,
  type EarlyAccessEmailStatus,
  type WriteDeps,
} from "./write";

/**
 * Early-access requests, server side: storing one, reading the list, recording
 * where its emails got to, deleting one (schema v30, docs/early-access.md).
 *
 * Here rather than in a route for the reason access-code-admin.ts exists:
 * `early_access_requests` is a server-only table, the write helper is the only
 * thing allowed to stamp permissions, and a caller that reached for TablesDB
 * itself would be a write path outside the helper. Two callers share this file:
 * POST /api/request-access (store, count, record) and the tailnet dashboard in
 * admin/ (list, record, delete).
 *
 * Deliberately NOT re-exported from ./index. It constructs node-appwrite, and
 * the barrel is imported by client code. Callers import it by path.
 *
 * Reads name their columns (`Query.select`), so a column added later is not
 * fetched until someone adds it here on purpose.
 */

export const EARLY_ACCESS_TABLE = "early_access_requests";

/** The most rows one dashboard read returns. A waiting list for a private beta, not an export. */
export const LEAD_LIST_CAP = 500;

const SELECT = [
  "$id",
  "email",
  "athletes",
  "source",
  "created_at",
  "consent_version",
  "reply_status",
  "reply_at",
  "notify_status",
  "notify_at",
  "email_error",
  "email_attempts",
];

type RawRow = { $id: string } & Record<string, unknown>;

export interface EarlyAccessTables {
  getRow(params: { databaseId: string; tableId: string; rowId: string; queries?: string[] }): Promise<RawRow>;
  listRows(params: {
    databaseId: string;
    tableId: string;
    queries: string[];
  }): Promise<{ rows: Array<Record<string, unknown>>; total: number }>;
  writer: RowWriter;
}

export function adminEarlyAccessTables(client: Client): EarlyAccessTables {
  const db = new TablesDB(client);
  return {
    getRow: (params) => db.getRow(params) as unknown as Promise<RawRow>,
    listRows: (params) =>
      db.listRows(params) as unknown as Promise<{ rows: Array<Record<string, unknown>>; total: number }>,
    writer: {
      createRow: (params) => db.createRow(params),
      updateRow: (params) => db.updateRow(params),
      deleteRow: (params) => db.deleteRow(params),
    },
  };
}

/**
 * One address, one row id: `ea_` and 32 hex characters of the address's sha256
 * (35 characters, inside Appwrite's 36). The address is the lower-cased form
 * parseLead produces, so "A@b.co" and "a@b.co" are one row. Uniqueness comes
 * from the primary key rather than a unique index or a read-then-write, so two
 * simultaneous requests for one address cannot both create it.
 */
export function earlyAccessRowId(email: string): string {
  return `ea_${createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 32)}`;
}

export const LEAD_ID = /^ea_[0-9a-f]{32}$/;

export interface LeadRecord {
  id: string;
  email: string;
  athletes: string | null;
  source: string;
  createdAt: string;
  consentVersion: string;
  replyStatus: EarlyAccessEmailStatus;
  replyAt: string | null;
  notifyStatus: EarlyAccessEmailStatus;
  notifyAt: string | null;
  /** A short class of the last failure, never a provider message. */
  emailError: string | null;
  attempts: number;
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const orNull = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const status = (value: unknown): EarlyAccessEmailStatus =>
  value === "sent" || value === "failed" ? value : "pending";

export function toLeadRecord(row: Record<string, unknown>): LeadRecord {
  return {
    id: str(row.$id),
    email: str(row.email),
    athletes: orNull(row.athletes),
    source: str(row.source),
    createdAt: str(row.created_at),
    consentVersion: str(row.consent_version),
    replyStatus: status(row.reply_status),
    replyAt: orNull(row.reply_at),
    notifyStatus: status(row.notify_status),
    notifyAt: orNull(row.notify_at),
    emailError: orNull(row.email_error),
    attempts: typeof row.email_attempts === "number" ? row.email_attempts : 0,
  };
}

const errorCode = (error: unknown): number | null => {
  const code = (error as { code?: unknown })?.code;
  return typeof code === "number" ? code : null;
};
const errorType = (error: unknown): string | null => {
  const type = (error as { type?: unknown })?.type;
  return typeof type === "string" ? type : null;
};
/** Only `row_not_found` is "no such request": a missing table or database throws, so an unapplied schema is a 5xx in the log. */
const isRowNotFound = (error: unknown) => errorType(error) === "row_not_found";

export interface NewEarlyAccessRequest {
  email: string;
  athletes: "1-5" | "6-15" | "16-30" | "30+" | null;
  source: string;
  consentVersion: string;
  consentText: string;
}

export interface StoreDeps {
  now?: () => Date;
}

export type StoreOutcome = { created: true; record: LeadRecord } | { created: false; record: LeadRecord };

/**
 * Stores a request, or finds the one this address already made.
 *
 * A duplicate is not an error and not reported to the person: the route
 * answers the same either way, so the form cannot be used to ask whether
 * someone is already on the list. The existing row comes back so the caller can
 * retry an email that did not go, and only that.
 */
export async function recordEarlyAccessRequest(
  tables: EarlyAccessTables,
  databaseId: string,
  input: NewEarlyAccessRequest,
  deps: StoreDeps = {},
): Promise<StoreOutcome> {
  const now = deps.now ?? (() => new Date());
  const rowId = earlyAccessRowId(input.email);
  const writeDeps: WriteDeps = { writer: tables.writer, databaseId, newId: () => rowId, now };
  try {
    await createEarlyAccessRequest(writeDeps, { rowId, ...input });
  } catch (error) {
    // The address is the row id, so a 409 means it is already here.
    if (errorCode(error) !== 409) throw error;
    const existing = await tables.getRow({ databaseId, tableId: EARLY_ACCESS_TABLE, rowId, queries: [Query.select(SELECT)] });
    return { created: false, record: toLeadRecord(existing) };
  }
  return {
    created: true,
    record: {
      id: rowId,
      email: input.email,
      athletes: input.athletes,
      source: input.source,
      createdAt: now().toISOString(),
      consentVersion: input.consentVersion,
      replyStatus: "pending",
      replyAt: null,
      notifyStatus: "pending",
      notifyAt: null,
      emailError: null,
      attempts: 0,
    },
  };
}

/** A point read of one request, or null when there is none. */
export async function getEarlyAccessRequest(
  tables: EarlyAccessTables,
  databaseId: string,
  id: string,
): Promise<LeadRecord | null> {
  if (!LEAD_ID.test(id)) return null;
  try {
    const row = await tables.getRow({ databaseId, tableId: EARLY_ACCESS_TABLE, rowId: id, queries: [Query.select(SELECT)] });
    return toLeadRecord(row);
  } catch (error) {
    if (isRowNotFound(error)) return null;
    throw error;
  }
}

/** Newest first, capped. What the dashboard shows. */
export async function listEarlyAccessRequests(
  tables: EarlyAccessTables,
  databaseId: string,
  options: { limit?: number } = {},
): Promise<{ leads: LeadRecord[]; total: number }> {
  const limit = Math.min(Math.max(1, options.limit ?? 200), LEAD_LIST_CAP);
  const page = await tables.listRows({
    databaseId,
    tableId: EARLY_ACCESS_TABLE,
    queries: [Query.select(SELECT), Query.orderDesc("created_at"), Query.limit(limit)],
  });
  return { leads: page.rows.map(toLeadRecord), total: page.total };
}

/**
 * How many requests arrived since `sinceIso`. One row is asked for and only the
 * total is read, so this costs a count, not a page. It is the cap that still
 * holds when the in-memory per-caller limiter does not (several serverless
 * instances each have their own).
 */
export async function countEarlyAccessSince(
  tables: EarlyAccessTables,
  databaseId: string,
  sinceIso: string,
): Promise<number> {
  const page = await tables.listRows({
    databaseId,
    tableId: EARLY_ACCESS_TABLE,
    queries: [Query.select(["$id"]), Query.greaterThanEqual("created_at", sinceIso), Query.limit(1)],
  });
  return page.total;
}

/** Records where the emails got to. Failures here are the caller's to log; the request is already stored. */
export async function recordEmailState(
  tables: EarlyAccessTables,
  databaseId: string,
  id: string,
  patch: EarlyAccessEmailPatch,
  deps: StoreDeps = {},
): Promise<void> {
  const now = deps.now ?? (() => new Date());
  await setEarlyAccessEmailState({ writer: tables.writer, databaseId, newId: () => id, now }, id, patch);
}

/** Deletes a request. "not-found" when there is none, so the dashboard can say so. */
export async function removeEarlyAccessRequest(
  tables: EarlyAccessTables,
  databaseId: string,
  id: string,
  deps: StoreDeps = {},
): Promise<"deleted" | "not-found"> {
  if (!LEAD_ID.test(id)) return "not-found";
  const now = deps.now ?? (() => new Date());
  try {
    await deleteEarlyAccessRequest({ writer: tables.writer, databaseId, newId: () => id, now }, id);
    return "deleted";
  } catch (error) {
    if (isRowNotFound(error)) return "not-found";
    throw error;
  }
}
