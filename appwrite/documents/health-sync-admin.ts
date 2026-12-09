import { Client, Query, Storage, TablesDB } from "node-appwrite";
import { HEALTH_FIELD_COLUMNS, isHealthRow } from "@/lib/legal/health-gate";
import { consentStateFor, adminConsentTables } from "./consent-admin";
import type { HealthPruneStore } from "./health-prune";
import { FileCursorNotFound } from "./health-sync";
import type { Row } from "./provenance";

/**
 * The withdrawal sync's store, over the admin SDK (docs/health-consent-gate.md).
 *
 * Server only: it carries the API key, so it is built by the route handlers
 * behind POST /api/consent and by the operator script, never by a session.
 *
 * Why the set and session pages filter in memory. Appwrite refuses or slows a
 * filter on a column nothing indexes, and a note is a 500 to 1000 character
 * string that no index should hold. The athlete id is indexed on both tables
 * (`idx_athlete_logged`, `idx_athlete_started`), so each page asks for the
 * athlete's rows in order, after a cursor, and keeps the ones that carry a
 * value. A cleared row simply stops matching on the next read.
 */

/** Appwrite's own ceiling on one page of a list. */
const FETCH = 100;
/**
 * Pages read to find `limit` matching rows. 400 pages is 40,000 rows, far past
 * one athlete's. Each call starts at its cursor, so walking a whole table is
 * one pass in total, not one pass per page.
 */
const MAX_PAGES = 400;

const rowsOf = (page: unknown): Row[] =>
  (Array.isArray((page as { rows?: unknown }).rows) ? (page as { rows: Row[] }).rows : []) as Row[];

const isMissing = (error: unknown) => (error as { code?: unknown } | null)?.code === 404;

/**
 * A list cursor naming a document or file that is not there. Appwrite 1.9.6
 * answers a 400 of type `general_cursor_not_found` (live, files and rows, empty
 * bucket or not), not a 404; a missing bucket is a 404 `storage_bucket_not_found`
 * and a missing file by id is a 404 `storage_file_not_found`.
 */
const isCursorNotFound = (error: unknown) => {
  const { code, type } = (error ?? {}) as { code?: unknown; type?: unknown };
  return code === 400 && type === "general_cursor_not_found";
};

export function adminHealthSyncStore(
  client: Client,
  config: { databaseId: string },
  clock: { newId: () => string; now: () => Date } = { newId: () => "", now: () => new Date() },
): HealthPruneStore {
  const db = new TablesDB(client);
  const storage = new Storage(client);
  const consentTables = adminConsentTables(client);
  const { databaseId } = config;

  /** The athlete's rows in `tableId`, after `after`, keeping those `keep` accepts, up to `limit`. */
  async function scan(
    tableId: string,
    athleteId: string,
    after: string | null,
    limit: number,
    keep: (row: Row) => boolean,
    order: "asc" | "desc" = "asc",
  ): Promise<Row[]> {
    const out: Row[] = [];
    let cursor = after;
    for (let pages = 0; pages < MAX_PAGES && out.length < limit; pages += 1) {
      const queries = [
        Query.equal("athlete_id", athleteId),
        order === "asc" ? Query.orderAsc("$id") : Query.orderDesc("$id"),
        Query.limit(FETCH),
        ...(cursor ? [Query.cursorAfter(cursor)] : []),
      ];
      const page = rowsOf(await db.listRows({ databaseId, tableId, queries }));
      for (const row of page) {
        // Belt and braces over the query: only this athlete's rows.
        if (row.athlete_id === athleteId && keep(row)) out.push(row);
        if (out.length >= limit) break;
      }
      if (page.length < FETCH) break;
      cursor = String(page[page.length - 1].$id);
    }
    return out;
  }

  const hasValue = (row: Row, columns: readonly string[]) =>
    columns.some((column) => typeof row[column] === "string" && (row[column] as string).trim() !== "");

  return {
    consentState: (athleteId) => consentStateFor(consentTables, databaseId, athleteId),
    bodyweightPage: (athleteId, after, limit) => scan("bodyweight_entries", athleteId, after, limit, () => true),
    // Every gated column, not just the first two: a row left with only a poster
    // or proxy pointer (a detach that did not clear them) is still held data.
    setsPage: (athleteId, after, limit) =>
      scan("sets", athleteId, after, limit, (row) => hasValue(row, HEALTH_FIELD_COLUMNS.sets)),
    sessionsPage: (athleteId, after, limit) =>
      scan("sessions", athleteId, after, limit, (row) => hasValue(row, HEALTH_FIELD_COLUMNS.sessions)),
    sickDaysPage: (athleteId, after, limit) =>
      scan("sick_days", athleteId, after, limit, (row) => hasValue(row, HEALTH_FIELD_COLUMNS.sick_days)),
    commentsPage: (athleteId, after, limit) =>
      scan("set_comments", athleteId, after, limit, (row) => isHealthRow("set_comments", row)),
    holdsPage: (athleteId, after, limit) => scan("health_holds", athleteId, after, limit, () => true),
    async filesPage(bucketId, after, limit) {
      const out: Array<{ $id: string; $permissions: string[]; $updatedAt?: string }> = [];
      let cursor = after;
      for (let pages = 0; pages < MAX_PAGES && out.length < limit; pages += 1) {
        const queries = [Query.orderAsc("$id"), Query.limit(FETCH), ...(cursor ? [Query.cursorAfter(cursor)] : [])];
        let files: Array<{ $id: string; $permissions?: string[]; $updatedAt?: string }>;
        try {
          files = (await storage.listFiles({ bucketId, queries })).files as Array<{ $id: string; $permissions?: string[]; $updatedAt?: string }>;
        } catch (error) {
          // The answer a 1.9.6 server gives for a cursor file that is gone. Only
          // a list that sent a cursor can mean it; without one it is not ours.
          if (cursor !== null && isCursorNotFound(error)) throw new FileCursorNotFound(bucketId, cursor);
          if (!isMissing(error)) throw error;
          // A 404 is two different answers (an older server, or a bucket that is
          // not there). Without a cursor it is a bucket the instance does not
          // have: no files. With one it may be the cursor (a file deleted since
          // it was written), and that must never read as an empty, finished
          // bucket: ask whether the bucket answers at all.
          if (cursor === null) return out;
          const bucketThere = await storage.listFiles({ bucketId, queries: [Query.limit(1)] }).then(
            () => true,
            (probe: unknown) => {
              if (isMissing(probe)) return false;
              throw probe;
            },
          );
          if (!bucketThere) return out;
          throw new FileCursorNotFound(bucketId, cursor);
        }
        for (const file of files) {
          out.push({ $id: file.$id, $permissions: Array.isArray(file.$permissions) ? file.$permissions : [], $updatedAt: file.$updatedAt });
          if (out.length >= limit) break;
        }
        if (files.length < FETCH) break;
        cursor = files[files.length - 1].$id;
      }
      return out;
    },
    async getRow(tableId, rowId) {
      try {
        return (await db.getRow({ databaseId, tableId, rowId })) as unknown as Row;
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    async deleteFile(bucketId, fileId) {
      try {
        await storage.deleteFile({ bucketId, fileId });
      } catch (error) {
        // Already gone (a poster or proxy never made, or an earlier run): fine.
        if (!isMissing(error)) throw error;
      }
    },
    async getFilePermissions(bucketId, fileId) {
      try {
        const file = await storage.getFile({ bucketId, fileId });
        return Array.isArray(file.$permissions) ? file.$permissions : [];
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    async setFilePermissions(bucketId, fileId, permissions) {
      try {
        await storage.updateFile({ bucketId, fileId, permissions });
        return "ok";
      } catch (error) {
        // A poster or proxy that was never made, or a clip already removed.
        if (isMissing(error)) return "missing";
        throw error;
      }
    },
    deps: { writer: consentTables.writer, databaseId, newId: clock.newId, now: clock.now },
  };
}
