// @vitest-environment node
import type { Client } from "node-appwrite";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * readState against a server whose lists return 25 items unless asked for
 * more, which is what Appwrite 1.9.6 does. The live instance has 26 tables;
 * an unlimited listTables showed 25 and `appwrite:setup --dry-run` kept
 * saying "would create table early_access_requests" after it had been created,
 * where a real re-run would have tried to create it again (409).
 */
const state = vi.hoisted(() => ({
  databases: [] as Array<{ $id: string }>,
  tables: [] as Array<Record<string, unknown>>,
  buckets: [] as Array<Record<string, unknown>>,
  columnCalls: [] as string[],
  indexCalls: [] as string[],
}));

vi.mock("node-appwrite", async (importOriginal) => {
  const real = await importOriginal<typeof import("node-appwrite")>();
  const { fakeListPage: page } = await import("./list-fake");
  return {
    ...real,
    TablesDB: class {
      async list(p: { queries?: string[] } = {}) {
        const r = page(state.databases, p.queries);
        return { total: r.total, databases: r.items };
      }
      async listTables(p: { queries?: string[] }) {
        const r = page(state.tables, p.queries);
        // The worst case [Unverified]: a table's embedded columns/indexes are only a first page.
        const embedded = r.items.map((t) => ({
          ...t,
          columns: (t.columns as unknown[]).slice(0, 25),
          indexes: (t.indexes as unknown[]).slice(0, 25),
        }));
        return { total: r.total, tables: embedded };
      }
      async listColumns(p: { tableId: string; queries?: string[] }) {
        state.columnCalls.push(p.tableId);
        const table = state.tables.find((t) => t.$id === p.tableId)!;
        const r = page(table.columns as unknown[], p.queries);
        return { total: r.total, columns: r.items };
      }
      async listIndexes(p: { tableId: string; queries?: string[] }) {
        state.indexCalls.push(p.tableId);
        const table = state.tables.find((t) => t.$id === p.tableId)!;
        const r = page(table.indexes as unknown[], p.queries);
        return { total: r.total, indexes: r.items };
      }
    },
    Storage: class {
      async listBuckets(p: { queries?: string[] } = {}) {
        const r = page(state.buckets, p.queries);
        return { total: r.total, buckets: r.items };
      }
    },
  };
});

const { createAppwriteDriver } = await import("./appwrite-driver");

const table = (id: string, columns = 2, indexes = 1) => ({
  $id: id,
  $permissions: [],
  rowSecurity: true,
  columns: Array.from({ length: columns }, (_, i) => ({ key: `c${i}`, type: "string", required: false, status: "available" })),
  indexes: Array.from({ length: indexes }, (_, i) => ({ key: `i${i}`, type: "key", columns: ["c0"] })),
});

beforeEach(() => {
  state.databases = [{ $id: "main" }];
  state.tables = [];
  state.buckets = [];
  state.columnCalls = [];
  state.indexCalls = [];
});

describe("readState with lists that return 25 by default", () => {
  it("sees all 26 tables, including the 26th", async () => {
    state.tables = Array.from({ length: 26 }, (_, i) => table(`table_${String(i + 1).padStart(2, "0")}`));
    const current = await createAppwriteDriver({} as Client).readState("main");
    expect(current.tables).toHaveLength(26);
    expect(current.tables.at(-1)?.id).toBe("table_26");
  });

  it("sees a database that is beyond the first 25", async () => {
    state.databases = [...Array.from({ length: 25 }, (_, i) => ({ $id: `other_${i}` })), { $id: "main" }];
    state.tables = [table("t1")];
    const current = await createAppwriteDriver({} as Client).readState("main");
    expect(current.databaseExists).toBe(true);
    expect(current.tables).toHaveLength(1);
  });

  it("sees buckets beyond the first 25", async () => {
    state.buckets = Array.from({ length: 27 }, (_, i) => ({ $id: `b${i}`, $permissions: [], fileSecurity: true, maximumFileSize: 1 }));
    const current = await createAppwriteDriver({} as Client).readState("main");
    expect(current.buckets).toHaveLength(27);
  });

  it("reads a table with 25 or more columns and indexes in full when the embedded copy is only a first page", async () => {
    state.tables = [table("wide", 40, 30)];
    const current = await createAppwriteDriver({} as Client).readState("main");
    expect(current.tables[0].columns).toHaveLength(40);
    expect(current.tables[0].indexes).toHaveLength(30);
    expect(state.columnCalls).toEqual(["wide"]);
    expect(state.indexCalls).toEqual(["wide"]);
  });

  it("leaves a small table's embedded columns alone and makes no per-table calls for it", async () => {
    state.tables = [table("small", 20, 4)];
    const current = await createAppwriteDriver({} as Client).readState("main");
    expect(current.tables[0].columns).toHaveLength(20);
    expect(state.columnCalls).toEqual([]);
    expect(state.indexCalls).toEqual([]);
  });

  it("waitForColumns finds a column that is beyond the first 25", async () => {
    state.tables = [
      {
        ...table("wide", 0, 0),
        columns: Array.from({ length: 30 }, (_, i) => ({ key: `c${i}`, type: "string", status: "available" })),
      },
    ];
    await expect(createAppwriteDriver({} as Client).waitForColumns("main", "wide", ["c29"])).resolves.toBeUndefined();
  });
});
