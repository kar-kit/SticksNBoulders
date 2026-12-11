import { AppwriteException, Client, Query, Storage, TablesDB, Users } from "node-appwrite";
import type { ContentReader, Row } from "@/lib/email/content/reader";

/**
 * The content port's reader, with the API key (PR 4, docs/email-notifications.md).
 *
 * READ ONLY. It wraps `listRows`, `getRow`, `Users.get` and a file's metadata and nothing else, so
 * the flusher can build an email from live rows without a way to change one
 * (the write-helper rule, guard.test.ts, is about mutations; this file has
 * none). Every list carries a limit (the list guard).
 *
 * The address comes from the Appwrite account (`Users.get`), the one place it
 * lives. It is returned to the caller for one send and neither stored nor
 * logged here. A missing user, or an account with no email, is `null`.
 */

export interface ContentTables {
  listRows(params: { databaseId: string; tableId: string; queries: string[] }): Promise<{ rows: Array<Record<string, unknown>> }>;
  getRow(params: { databaseId: string; tableId: string; rowId: string }): Promise<Record<string, unknown>>;
  getUser(userId: string): Promise<{ email?: unknown }>;
  getFile(bucketId: string, fileId: string): Promise<{ $createdAt?: unknown }>;
}

export function adminContentTables(client: Client): ContentTables {
  const db = new TablesDB(client);
  const users = new Users(client);
  const storage = new Storage(client);
  return {
    listRows: (params) => db.listRows(params) as unknown as Promise<{ rows: Array<Record<string, unknown>> }>,
    getRow: (params) => db.getRow(params) as unknown as Promise<Record<string, unknown>>,
    getUser: (userId) => users.get({ userId }) as unknown as Promise<{ email?: unknown }>,
    getFile: (bucketId, fileId) => storage.getFile({ bucketId, fileId }) as unknown as Promise<{ $createdAt?: unknown }>,
  };
}

const isNotFound = (error: unknown): boolean => error instanceof AppwriteException && error.code === 404;

export function adminContentReader(tables: ContentTables, databaseId: string): ContentReader {
  return {
    async getRow(table, id) {
      try {
        return (await tables.getRow({ databaseId, tableId: table, rowId: id })) as Row;
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },

    async listRows(table, where, options) {
      const queries = Object.entries(where).map(([column, value]) => Query.equal(column, typeof value === "string" ? [value] : [...value]));
      if (options.orderAsc) queries.push(Query.orderAsc(options.orderAsc));
      if (options.after) queries.push(Query.cursorAfter(options.after));
      queries.push(Query.limit(options.limit));
      return (await tables.listRows({ databaseId, tableId: table, queries })).rows as Row[];
    },

    async userEmail(userId) {
      try {
        const user = await tables.getUser(userId);
        return typeof user.email === "string" && user.email !== "" ? user.email : null;
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },

    async fileCreatedAt(bucketId, fileId) {
      try {
        const created = (await tables.getFile(bucketId, fileId)).$createdAt;
        const at = typeof created === "string" ? new Date(created) : null;
        return at && !Number.isNaN(at.getTime()) ? at : null;
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
  };
}
