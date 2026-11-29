// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reviewPermissions, threadReadPermissions } from "../../appwrite/documents/policy";
import { applyErasure, planErasure } from "./erase";
import { writeExport } from "./export";
import { A, C, mentions, world } from "./fixtures";
import { cursorSafe, pageAll, pageQueries } from "./paging";

/**
 * Found live on 29 Nov 2026: set_reviews and thread_reads ids are
 * `<coach>_<set>`, 41 to 44 characters, and Appwrite refuses those as a
 * cursor. These run the export and the erasure plan over such rows through
 * the fake, which refuses them exactly as Appwrite does.
 */

const PAGE = 5;
const long = (prefix: string, i: number) => `${prefix}${String(i).padStart(4, "0")}`.padEnd(44, "x");

function withLongIds(count: number, prefix: string, cap = PAGE) {
  const store = world();
  store.pageLimit = PAGE;
  store.pageCap = cap;
  for (let i = 0; i < count; i += 1) {
    const id = long(prefix, i);
    store.addRow("set_reviews", { $id: id, $permissions: reviewPermissions({ athleteId: A, coachId: C }), coach_id: C, athlete_id: A, set_id: `set${i}`, reviewed_at: "2026-10-03T00:00:00.000Z", client_review_id: id, video_file_id: null });
    store.addRow("thread_reads", { $id: id, $permissions: threadReadPermissions({ coachId: C }), coach_id: C, athlete_id: A, set_id: `set${i}`, last_read_at: "2026-10-03T00:00:00.000Z" });
  }
  return store;
}

describe("pageAll", () => {
  it("knows which ids Appwrite takes as a cursor", () => {
    expect(cursorSafe("a".repeat(36))).toBe(true);
    expect(cursorSafe("a".repeat(37))).toBe(false);
    expect(cursorSafe("_abc")).toBe(false);
    expect(cursorSafe(long("c", 1))).toBe(false);
  });

  it("the fake refuses a long cursor, so the tests below are not vacuous", () => {
    const store = world();
    const rows = [{ $id: long("c", 1) }, { $id: long("c", 2) }];
    expect(() => store.simulateList(rows, pageQueries({ cursor: long("c", 1), offset: 0, limit: 5 }, true))).toThrow(/Invalid cursor/);
  });

  it("does not stop on a short page while it holds less than total", async () => {
    const all = Array.from({ length: 7 }, (_, i) => ({ $id: `r${i}` }));
    const seen: number[] = [];
    const got = await pageAll(
      async (request) => {
        const start = request.cursor ? all.findIndex((r) => r.$id === request.cursor) + 1 : request.offset;
        const items = all.slice(start, start + 2); // server cap 2, asked for 100
        seen.push(items.length);
        return { total: all.length, items };
      },
      (r) => r.$id,
      "t",
    );
    expect(got.map((r) => r.$id)).toEqual(all.map((r) => r.$id));
    expect(seen).toEqual([2, 2, 2, 1]);
  });

  it("refuses a page that repeats an id instead of looping", async () => {
    await expect(
      pageAll(async () => ({ total: 10, items: [{ $id: "same" }] }), (r) => r.$id, "t"),
    ).rejects.toThrow(/twice/);
  });
});

describe.each([
  ["fewer than a page", PAGE - 2],
  ["exactly one page", PAGE],
  ["more than a page", PAGE * 2 + 3],
])("44-character row ids, %s", (_label, count) => {
  it.each([
    ["coach-prefixed", "coachCxxxxxxxxxxxxxxx_set"],
    ["leading underscore", "_"],
  ])("%s ids: the erasure plan finds every row and the erasure removes them", async (_kind, prefix) => {
    const store = withLongIds(count, prefix);
    const plan = await planErasure(store, A);
    const reviews = plan.rows.filter((r) => r.tableId === "set_reviews").length;
    const reads = plan.rows.filter((r) => r.tableId === "thread_reads").length;
    expect(reviews).toBe(count + 1); // plus revA from the fixture world
    expect(reads).toBe(count + 1);
    const result = await applyErasure(store, plan);
    expect(result.errors).toEqual([]);
    expect(result.stoppedAt).toBe("done");
    expect(mentions(store, A)).toEqual([]);
  });

  it.each([
    ["coach-prefixed", "coachCxxxxxxxxxxxxxxx_set"],
    ["leading underscore", "_"],
  ])("%s ids: the export holds every row", async (_kind, prefix) => {
    const root = await mkdtemp(join(tmpdir(), "dsar-paging-"));
    try {
      const store = withLongIds(count, prefix);
      const result = await writeExport(store, A, { outDir: join(root, "out") });
      expect(result.rows.set_reviews).toBe(count + 1);
      expect(result.rows.thread_reads).toBe(count + 1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("server cap below the page asked for", () => {
  it("still reads every row, switching to offset after a long id", async () => {
    const store = withLongIds(PAGE * 2 + 3, "coachCxxxxxxxxxxxxxxx_set", 3);
    const plan = await planErasure(store, A);
    expect(plan.rows.filter((r) => r.tableId === "set_reviews")).toHaveLength(PAGE * 2 + 4);
    const usedOffset = store.listCalls.some((queries) => queries.some((q) => JSON.parse(q).method === "offset"));
    expect(usedOffset).toBe(true);
  });

  it("long file ids page too", async () => {
    const store = world();
    store.pageLimit = 2;
    store.pageCap = 2;
    for (let i = 0; i < 5; i += 1) {
      store.addFile({ $id: long("_clip", i), bucketId: "set_videos", $permissions: [`read("user:${A}")`, `delete("user:${A}")`], name: "x.mp4", mimeType: "video/mp4" }, new TextEncoder().encode(`c${i}`));
    }
    const plan = await planErasure(store, A);
    expect(plan.files.filter((f) => f.$id.startsWith("_clip"))).toHaveLength(5);
  });
});
