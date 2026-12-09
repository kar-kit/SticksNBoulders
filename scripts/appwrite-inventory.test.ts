// @vitest-environment node
import { describe, expect, it } from "vitest";
import { fakeListPage } from "../appwrite/schema/list-fake";
import { readResetInventory } from "./appwrite-inventory";

const named = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ $id: `${prefix}${String(i + 1).padStart(2, "0")}` }));

function fakes(opts: { tables: number; buckets?: number; functions?: number; databases?: Array<{ $id: string }> }) {
  const tables = named("table_", opts.tables);
  const buckets = named("bucket_", opts.buckets ?? 4);
  const fns = named("fn_", opts.functions ?? 2);
  const databases = opts.databases ?? [{ $id: "main" }];
  return {
    db: {
      list: async (p: { queries?: string[] } = {}) => {
        const r = fakeListPage(databases, p.queries);
        return { total: r.total, databases: r.items };
      },
      listTables: async (p: { queries?: string[] }) => {
        const r = fakeListPage(tables, p.queries);
        return { total: r.total, tables: r.items };
      },
    },
    storage: {
      listBuckets: async (p: { queries?: string[] } = {}) => {
        const r = fakeListPage(buckets, p.queries);
        return { total: r.total, buckets: r.items };
      },
    },
    functions: {
      list: async (p: { queries?: string[] } = {}) => {
        const r = fakeListPage(fns, p.queries);
        return { total: r.total, functions: r.items };
      },
    },
  };
}

describe("readResetInventory", () => {
  it("includes the 26th table, so it is in the delete plan and in the backup's table list", async () => {
    const f = fakes({ tables: 26 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inv = await readResetInventory(f.db as any, f.storage as any, f.functions as any, "main");
    expect(inv.tables).toHaveLength(26);
    expect(inv.tables.at(-1)?.$id).toBe("table_26");
  });

  it("reads buckets and functions past 25 as well", async () => {
    const f = fakes({ tables: 3, buckets: 30, functions: 28 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inv = await readResetInventory(f.db as any, f.storage as any, f.functions as any, "main");
    expect(inv.buckets).toHaveLength(30);
    expect(inv.fns).toHaveLength(28);
  });

  it("finds the database even when it is beyond the first 25, and reports a missing one as having no tables", async () => {
    const many = [...named("other_", 25), { $id: "main" }];
    const f = fakes({ tables: 2, databases: many });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const found = await readResetInventory(f.db as any, f.storage as any, f.functions as any, "main");
    expect(found.exists).toBe(true);
    expect(found.tables).toHaveLength(2);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const missing = await readResetInventory(f.db as any, f.storage as any, f.functions as any, "absent");
    expect(missing.exists).toBe(false);
    expect(missing.tables).toEqual([]);
  });
});
