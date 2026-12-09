import { Storage, TablesDB, type Client } from "node-appwrite";
import type { SchemaDriver } from "./driver";
import type { CurrentState, NumericColumnSpec } from "./plan";
import { listAll } from "./list-all";
import type { BucketSpec, ColumnSpec, IndexSpec, TableSpec } from "./types";

const INDEX_TYPE = { key: "key", unique: "unique", fulltext: "fulltext" } as const;

/**
 * Appwrite lists answer 25 items unless asked for more. A table's columns and
 * indexes arrive embedded in the table, and nobody has checked that the server
 * embeds more than a first page of them, so a table at that size is read again
 * through its own paged list rather than trusted. No table is that wide today
 * (the widest has 20 columns, 4 indexes); this is for the day one is.
 */
const DEFAULT_PAGE = 25;

/** Appwrite builds columns in the background; this is how long we wait. */
const COLUMN_READY_TIMEOUT_MS = 30_000;
const COLUMN_POLL_MS = 400;

/**
 * A numeric column's bound as a number. Integer bounds can arrive as a
 * bigint from this SDK, and the unset ones are the 64-bit extremes, which a
 * number holds imprecisely -- harmless, because the planner never compares a
 * bound the schema does not declare.
 */
const bound = (value: unknown): number | undefined =>
  typeof value === "number" ? value : typeof value === "bigint" ? Number(value) : undefined;

export function createAppwriteDriver(client: Client): SchemaDriver {
  const db = new TablesDB(client);
  const storage = new Storage(client);

  /** Buckets live beside the database rather than inside it, so they are read
   *  separately -- and a missing database must not hide an existing bucket. */
  const readBuckets = async () => {
    const buckets = await listAll("buckets", (queries) => storage.listBuckets({ queries }), (r) => r.buckets);
    return buckets.map((b) => ({
      id: b.$id,
      permissions: b.$permissions ?? [],
      fileSecurity: Boolean(b.fileSecurity),
      maximumFileSizeBytes: Number(b.maximumFileSize ?? 0),
      allowedFileExtensions: (b.allowedFileExtensions ?? []) as string[],
      compression: String(b.compression ?? "none"),
      encryption: Boolean(b.encryption),
      antivirus: Boolean(b.antivirus),
    }));
  };

  return {
    async readState(databaseId) {
      const databases = await listAll("databases", (queries) => db.list({ queries }), (r) => r.databases);
      const databaseExists = databases.some((d) => d.$id === databaseId);
      if (!databaseExists) {
        return { databaseExists: false, tables: [], buckets: await readBuckets() };
      }

      const tables = await listAll("tables", (queries) => db.listTables({ databaseId, queries }), (r) => r.tables);
      const buckets = await readBuckets();
      const rows: CurrentState["tables"] = [];
      for (const t of tables) {
        const embeddedColumns = (t.columns ?? []) as Array<Record<string, unknown>>;
        const embeddedIndexes = (t.indexes ?? []) as Array<Record<string, unknown>>;
        const columns =
          embeddedColumns.length < DEFAULT_PAGE
            ? embeddedColumns
            : ((await listAll(
                `columns of ${t.$id}`,
                (queries) => db.listColumns({ databaseId, tableId: t.$id, queries }),
                (r) => r.columns,
              )) as Array<Record<string, unknown>>);
        const indexes =
          embeddedIndexes.length < DEFAULT_PAGE
            ? embeddedIndexes
            : ((await listAll(
                `indexes of ${t.$id}`,
                (queries) => db.listIndexes({ databaseId, tableId: t.$id, queries }),
                (r) => r.indexes,
              )) as Array<Record<string, unknown>>);
        rows.push({
          id: t.$id,
          permissions: t.$permissions ?? [],
          rowSecurity: Boolean(t.rowSecurity),
          columns: columns.map((c) => ({
            key: String(c.key),
            type: String(c.type),
            required: Boolean(c.required),
            size: typeof c.size === "number" ? c.size : undefined,
            elements: Array.isArray(c.elements) ? (c.elements as string[]) : undefined,
            default: c.default,
            min: bound(c.min),
            max: bound(c.max),
          })),
          indexes: indexes.map((i) => ({
            key: String(i.key),
            type: String(i.type),
            columns: (i.columns ?? i.attributes ?? []) as string[],
            orders: (i.orders ?? undefined) as (string | null)[] | undefined,
          })),
        });
      }
      return { databaseExists: true, buckets, tables: rows } satisfies CurrentState;
    },

    async createDatabase(databaseId, name) {
      await db.create({ databaseId, name });
    },

    async createBucket(bucket: BucketSpec) {
      await storage.createBucket({
        bucketId: bucket.id,
        name: bucket.name,
        permissions: [...bucket.permissions],
        fileSecurity: bucket.fileSecurity,
        maximumFileSize: bucket.maximumFileSizeBytes,
        allowedFileExtensions: [...bucket.allowedFileExtensions],
        compression: bucket.compression as never,
        encryption: bucket.encryption,
        antivirus: bucket.antivirus,
      });
    },

    async updateBucket(bucket: BucketSpec) {
      await storage.updateBucket({
        bucketId: bucket.id,
        name: bucket.name,
        permissions: [...bucket.permissions],
        fileSecurity: bucket.fileSecurity,
        maximumFileSize: bucket.maximumFileSizeBytes,
        allowedFileExtensions: [...bucket.allowedFileExtensions],
        compression: bucket.compression as never,
        encryption: bucket.encryption,
        antivirus: bucket.antivirus,
      });
    },

    async createTable(databaseId, table: TableSpec) {
      await db.createTable({
        databaseId,
        tableId: table.id,
        name: table.name,
        permissions: [...table.permissions],
        rowSecurity: table.rowSecurity,
        enabled: true,
      });
    },

    async updateTable(databaseId, table: TableSpec) {
      await db.updateTable({
        databaseId,
        tableId: table.id,
        name: table.name,
        permissions: [...table.permissions],
        rowSecurity: table.rowSecurity,
        enabled: true,
      });
    },

    async createColumn(databaseId, tableId, column: ColumnSpec) {
      const base = { databaseId, tableId, key: column.key, required: column.required };
      switch (column.type) {
        case "string":
          await db.createStringColumn({ ...base, size: column.size, xdefault: column.default });
          return;
        case "enum":
          await db.createEnumColumn({
            ...base,
            elements: [...column.elements],
            xdefault: column.default,
          });
          return;
        case "boolean":
          await db.createBooleanColumn({ ...base, xdefault: column.default });
          return;
        case "integer":
          await db.createIntegerColumn({
            ...base,
            min: column.min,
            max: column.max,
            xdefault: column.default,
          });
          return;
        case "float":
          await db.createFloatColumn({
            ...base,
            min: column.min,
            max: column.max,
            xdefault: column.default,
          });
          return;
        case "datetime":
          await db.createDatetimeColumn({ ...base, xdefault: column.default });
          return;
      }
    },

    async updateColumn(databaseId, tableId, column: NumericColumnSpec) {
      // `xdefault` is typed optional but the SDK throws on undefined
      // ('Missing required parameter: "xdefault"', node-appwrite 28): the
      // server takes null as "no default", so a column without one says so.
      const base = {
        databaseId,
        tableId,
        key: column.key,
        required: column.required,
        xdefault: (column.default ?? null) as number,
        min: column.min,
        max: column.max,
      };
      if (column.type === "float") await db.updateFloatColumn(base);
      else await db.updateIntegerColumn(base);
    },

    async createIndex(databaseId, tableId, index: IndexSpec) {
      await db.createIndex({
        databaseId,
        tableId,
        key: index.key,
        // The SDK types this as its own enum; the wire format is these strings.
        type: INDEX_TYPE[index.type] as never,
        columns: [...index.columns],
        orders: index.orders ? ([...index.orders] as never) : undefined,
      });
    },

    async deleteIndex(databaseId, tableId, key) {
      await db.deleteIndex({ databaseId, tableId, key });
    },

    async waitForColumns(databaseId, tableId, keys) {
      const deadline = Date.now() + COLUMN_READY_TIMEOUT_MS;
      const pending = new Set(keys);
      while (pending.size > 0) {
        const columns = await listAll(
          `columns of ${tableId}`,
          (queries) => db.listColumns({ databaseId, tableId, queries }),
          (r) => r.columns,
        );
        for (const column of columns as Array<Record<string, unknown>>) {
          if (!pending.has(String(column.key))) continue;
          const status = String(column.status);
          if (status === "available") pending.delete(String(column.key));
          if (status === "failed") {
            throw new Error(`Column ${tableId}.${String(column.key)} failed to build: ${String(column.error)}`);
          }
        }
        if (pending.size === 0) return;
        if (Date.now() > deadline) {
          throw new Error(
            `Columns still building after ${COLUMN_READY_TIMEOUT_MS}ms: ${[...pending].join(", ")}`,
          );
        }
        await new Promise((r) => setTimeout(r, COLUMN_POLL_MS));
      }
    },
  };
}
