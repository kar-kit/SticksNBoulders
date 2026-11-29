// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "node-appwrite";
import { reviewPermissions, threadReadPermissions } from "../appwrite/documents/policy";
import { PAGE_LIMIT } from "./dsar/paging";
import { formatReport, purgeFixtureUsers } from "./e2e-purge";

/**
 * Found live on 29 Nov 2026: an e2e:athlete-view teardown printed
 * `ERROR list thread_reads.athlete_id: ... Invalid cursor: UID must contain at
 * most 36 chars` and kept the account, stranding its rows. set_reviews and
 * thread_reads ids are `<coach>_<set>`, 41 to 44 characters.
 *
 * node-appwrite's services are replaced by an in-memory Appwrite that pages
 * the way the real one does: it refuses a cursor Appwrite would refuse, caps
 * the page size, and reports the whole match as `total`.
 */

type Row = Record<string, unknown> & { $id: string; $permissions: string[] };
type Q = { method: string; attribute?: string; values?: unknown[] };

const world = vi.hoisted(() => ({
  rows: new Map<string, Map<string, Record<string, unknown> & { $id: string }>>(),
  files: new Map<string, Map<string, { $id: string; $permissions: string[] }>>(),
  users: new Map<string, { $id: string; email: string }>(),
  teams: new Set<string>(),
  /** The most one page returns, whatever was asked for. */
  pageCap: 100,
  /** Every list call: table or bucket, then its queries. */
  lists: [] as Array<{ where: string; queries: string[] }>,
}));

vi.mock("node-appwrite", async (importOriginal) => {
  const real = await importOriginal<typeof import("node-appwrite")>();
  const missing = (what: string) => new real.AppwriteException(`${what} not found`, 404, "not_found", "");
  const CURSOR_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/;

  function page<T extends { $id: string }>(where: string, all: T[], queries: string[] = []) {
    world.lists.push({ where, queries });
    const parsed = queries.map((q) => JSON.parse(q) as Q);
    let items = [...all];
    for (const q of parsed) {
      if (q.method === "equal") {
        const want = new Set((q.values ?? []).map(String));
        items = items.filter((item) => want.has(String((item as Record<string, unknown>)[q.attribute ?? ""])));
      }
    }
    const total = items.length;
    if (parsed.some((q) => q.method === "orderAsc" && q.attribute === "$id")) {
      items.sort((a, b) => (a.$id < b.$id ? -1 : a.$id > b.$id ? 1 : 0));
    }
    const cursor = parsed.find((q) => q.method === "cursorAfter")?.values?.[0];
    if (cursor !== undefined) {
      if (typeof cursor !== "string" || !CURSOR_ID.test(cursor)) {
        throw new real.AppwriteException(
          "Invalid query: Invalid cursor: UID must contain at most 36 chars. Valid chars are a-z, A-Z, 0-9, period, hyphen, and underscore. Can't start with a special char",
          400,
          "general_query_invalid",
          "",
        );
      }
      items = items.slice(items.findIndex((item) => item.$id === cursor) + 1);
    }
    const offset = parsed.find((q) => q.method === "offset")?.values?.[0];
    if (typeof offset === "number") items = items.slice(offset);
    const limit = parsed.find((q) => q.method === "limit")?.values?.[0];
    const size = Math.min(typeof limit === "number" ? limit : 25, world.pageCap);
    return { total, items: items.slice(0, size).map((item) => structuredClone(item)) };
  }

  class TablesDB {
    async listRows({ tableId, queries }: { tableId: string; queries?: string[] }) {
      const { total, items } = page(tableId, [...(world.rows.get(tableId)?.values() ?? [])], queries);
      return { total, rows: items };
    }
    async deleteRow({ tableId, rowId }: { tableId: string; rowId: string }) {
      if (!world.rows.get(tableId)?.delete(rowId)) throw missing(`row ${tableId}/${rowId}`);
      return {};
    }
  }
  class Storage {
    async listFiles({ bucketId, queries }: { bucketId: string; queries?: string[] }) {
      const { total, items } = page(bucketId, [...(world.files.get(bucketId)?.values() ?? [])], queries);
      return { total, files: items };
    }
    async getFile({ bucketId, fileId }: { bucketId: string; fileId: string }) {
      const file = world.files.get(bucketId)?.get(fileId);
      if (!file) throw missing(`file ${bucketId}/${fileId}`);
      return structuredClone(file);
    }
    async deleteFile({ bucketId, fileId }: { bucketId: string; fileId: string }) {
      if (!world.files.get(bucketId)?.delete(fileId)) throw missing(`file ${bucketId}/${fileId}`);
      return {};
    }
  }
  class Teams {
    async delete({ teamId }: { teamId: string }) {
      if (!world.teams.delete(teamId)) throw missing(`team ${teamId}`);
      return {};
    }
  }
  class Users {
    async get({ userId }: { userId: string }) {
      const user = world.users.get(userId);
      if (!user) throw missing(`user ${userId}`);
      return structuredClone(user);
    }
    async delete({ userId }: { userId: string }) {
      if (!world.users.delete(userId)) throw missing(`user ${userId}`);
      return {};
    }
  }
  return { ...real, TablesDB, Storage, Teams, Users };
});

const STAMP = 1764400000000;
// Twenty characters, as Appwrite's ID.unique() writes them.
const C = "fixturecoach00000001";
const A = "fixtureathlete000001";
const REAL = "realathlete000000001";
const coach = { $id: C, email: `athleteview-coach-${STAMP}@example.com` };
const athlete = { $id: A, email: `athleteview-athlete-${STAMP}@example.com` };
const client = {} as Client;

/** `<coach>_<set>`, padded to the 44 characters seen live. */
const longId = (i: number) => `${C}_set${String(i).padStart(4, "0")}`.padEnd(44, "x");

function addRow(tableId: string, row: Row) {
  const table = world.rows.get(tableId) ?? new Map();
  table.set(row.$id, row);
  world.rows.set(tableId, table);
}

function seed(count: number, athleteId = A) {
  for (let i = 0; i < count; i += 1) {
    const id = longId(i);
    addRow("set_reviews", { $id: id, $permissions: reviewPermissions({ athleteId, coachId: C }), coach_id: C, athlete_id: athleteId, set_id: `set${i}`, reviewed_at: "2026-11-29T00:00:00.000Z", client_review_id: id, video_file_id: null });
    addRow("thread_reads", { $id: id, $permissions: threadReadPermissions({ coachId: C }), coach_id: C, athlete_id: athleteId, set_id: `set${i}`, last_read_at: "2026-11-29T00:00:00.000Z" });
  }
}

const left = (tableId: string) => world.rows.get(tableId)?.size ?? 0;
const removed = (reports: Awaited<ReturnType<typeof purgeFixtureUsers>>, key: string) =>
  reports.reduce((n, r) => n + (r.removed[key] ?? 0), 0);

beforeEach(() => {
  world.rows.clear();
  world.files.clear();
  world.users.clear();
  world.teams.clear();
  world.lists.length = 0;
  world.pageCap = 100;
  world.users.set(C, { ...coach });
  world.users.set(A, { ...athlete });
});

describe("the fake", () => {
  it("refuses a 44-character cursor the way Appwrite does, so the tests below are not vacuous", async () => {
    const { TablesDB, Query } = await import("node-appwrite");
    seed(1);
    const db = new TablesDB(client);
    await expect(
      db.listRows({ databaseId: "d", tableId: "thread_reads", queries: [Query.limit(1), Query.cursorAfter(longId(0))] }),
    ).rejects.toThrow(/general_query_invalid|at most 36 chars/);
  });
});

describe.each([
  ["fewer than a page", PAGE_LIMIT - 60],
  ["exactly one page", PAGE_LIMIT],
  ["more than a page", PAGE_LIMIT * 2 + 30],
])("purge over 44-character row ids, %s", (_label, count) => {
  it("removes every thread_reads and set_reviews row, reports no errors, and removes both accounts", async () => {
    seed(count);
    const reports = await purgeFixtureUsers(client, "d", [coach, athlete], { apply: true });

    for (const report of reports) {
      expect(report.errors).toEqual([]);
      expect(report.skipped).toEqual([]);
      expect(report.accountRemoved).toBe(true);
      expect(formatReport(report).join("\n")).not.toMatch(/ERROR|account kept/);
    }
    expect(removed(reports, "thread_reads")).toBe(count);
    expect(removed(reports, "set_reviews")).toBe(count);
    expect(left("thread_reads")).toBe(0);
    expect(left("set_reviews")).toBe(0);
    expect(world.users.size).toBe(0);

    // No list ever sent a cursor Appwrite would refuse; past the first page
    // the long-id tables were read by offset.
    const cursors = world.lists.flatMap((l) =>
      l.queries.map((q) => JSON.parse(q) as Q).filter((q) => q.method === "cursorAfter").map((q) => String(q.values?.[0])),
    );
    expect(cursors.filter((c) => c.length > 36)).toEqual([]);
    const offsets = world.lists.filter((l) => l.where === "thread_reads" && l.queries.some((q) => q.includes('"offset"')));
    expect(offsets.length > 0).toBe(count > PAGE_LIMIT);
  });

  it("reports the same count in report mode and deletes nothing", async () => {
    seed(count);
    const reports = await purgeFixtureUsers(client, "d", [coach, athlete], { apply: false });
    expect(reports.flatMap((r) => r.errors)).toEqual([]);
    // Each row names both fixtures, so each account's report counts it.
    expect(removed(reports, "thread_reads")).toBe(count * 2);
    expect(left("thread_reads")).toBe(count);
    expect(left("set_reviews")).toBe(count);
    expect(world.users.size).toBe(2);
  });
});

describe("purge paging", () => {
  it("does not stop on a short page while it holds less than total", async () => {
    world.pageCap = 7; // a server cap below the 100 asked for
    seed(30);
    const reports = await purgeFixtureUsers(client, "d", [coach, athlete], { apply: true });
    expect(reports.flatMap((r) => r.errors)).toEqual([]);
    expect(left("thread_reads")).toBe(0);
    expect(left("set_reviews")).toBe(0);
  });

  it("pages the avatars bucket past a long file id without a refused cursor", async () => {
    const bucket = new Map<string, { $id: string; $permissions: string[] }>();
    for (let i = 0; i < PAGE_LIMIT + 5; i += 1) {
      const id = `_someone${i}`.padEnd(40, "x");
      bucket.set(id, { $id: id, $permissions: [] });
    }
    world.files.set("avatars", bucket);
    const reports = await purgeFixtureUsers(client, "d", [coach, athlete], { apply: true });
    expect(reports.flatMap((r) => r.errors)).toEqual([]);
    expect(world.lists.filter((l) => l.where === "avatars")).toHaveLength(2);
  });
});

describe("fixture scope is unchanged", () => {
  it("never touches an account without a fixture address, even when asked to", async () => {
    world.users.set(REAL, { $id: REAL, email: "joey@gmail.com" });
    addRow("thread_reads", { $id: longId(1), $permissions: [], coach_id: REAL, athlete_id: REAL, set_id: "s", last_read_at: "x" });
    const reports = await purgeFixtureUsers(client, "d", [{ $id: REAL, email: "joey@gmail.com" }], { apply: true });
    expect(reports).toEqual([]);
    expect(world.users.has(REAL)).toBe(true);
    expect(left("thread_reads")).toBe(1);
    expect(world.lists).toEqual([]);
  });

  it("keeps a long-id row that also names a real athlete, and keeps the coach's account", async () => {
    seed(PAGE_LIMIT + 3, REAL);
    const reports = await purgeFixtureUsers(client, "d", [coach], { apply: true });
    const [report] = reports;
    expect(report.errors).toEqual([]);
    expect(report.skipped).toHaveLength((PAGE_LIMIT + 3) * 2);
    expect(report.skipped.every((s) => s.includes("athlete_id names a non-fixture"))).toBe(true);
    expect(report.accountRemoved).toBe(false);
    expect(left("thread_reads")).toBe(PAGE_LIMIT + 3);
    expect(left("set_reviews")).toBe(PAGE_LIMIT + 3);
    expect(world.users.has(C)).toBe(true);
  });
});
