import { dumpInstance, pageThrough, type BackupSource, type PageStart } from "./dump";
import { APPWRITE_ID, type BackupRow, type BackupTeam, type BackupUser } from "./types";

const context = {
  endpoint: "https://appwrite.example/v1",
  projectId: "snb",
  databaseId: "sticksnboulders",
  schemaVersion: 1,
  now: () => new Date("2026-09-14T03:00:00.000Z"),
};

const row = (id: string): BackupRow => ({
  $id: id,
  $permissions: [`read("user:joey")`],
  data: { load_kg: 100 },
});

const user = (id: string): BackupUser => ({
  $id: id,
  email: `${id}@example.com`,
  name: id,
  labels: [],
  prefs: {},
  emailVerification: true,
  status: true,
  registration: "2026-09-01T00:00:00.000Z",
  providers: [],
});

/**
 * A source that caps pages at `serverCap` however many are asked for. Appwrite
 * does exactly this, and it is the behaviour that made the old dump-before-
 * reset silently keep 25 rows and call it a backup.
 *
 * It also refuses a cursor the way Appwrite does: `cursorAfter` is validated
 * as a UID, so an id over 36 characters or with a leading underscore is a
 * `general_query_invalid`, not a page. Every start it is asked for is kept,
 * rows in `starts` and users then teams in `accountStarts`, so a test can see
 * which path was taken.
 */
function fakeSource(options: {
  rows?: Record<string, BackupRow[]>;
  users?: BackupUser[];
  teams?: Array<Omit<BackupTeam, "memberships">>;
  memberships?: Record<string, BackupTeam["memberships"]>;
  serverCap?: number;
  /** Lies about the total, to simulate rows vanishing mid-dump. */
  totalOverride?: number;
}): BackupSource & { pages: number; starts: PageStart[]; accountStarts: PageStart[] } {
  const cap = options.serverCap ?? 100;
  const rows = options.rows ?? {};
  const state = { pages: 0, starts: [] as PageStart[], accountStarts: [] as PageStart[] };

  const slice = <T extends { $id: string }>(items: T[], start: PageStart, log: PageStart[]) => {
    state.pages += 1;
    log.push(start);
    let from = 0;
    if (start && "cursorAfter" in start) {
      if (!APPWRITE_ID.test(start.cursorAfter)) {
        throw new Error(
          "Invalid cursor: UID must contain at most 36 chars. Valid chars are a-z, A-Z, 0-9, and underscore. " +
            "Can't start with a leading underscore (general_query_invalid)",
        );
      }
      from = items.findIndex((i) => i.$id === start.cursorAfter) + 1;
    } else if (start && "offset" in start) {
      from = start.offset;
    }
    return items.slice(from, from + cap);
  };

  return {
    get pages() {
      return state.pages;
    },
    starts: state.starts,
    accountStarts: state.accountStarts,
    tableIds: () => Object.keys(rows),
    async rowPage(tableId, start) {
      const all = rows[tableId] ?? [];
      return { total: options.totalOverride ?? all.length, rows: slice(all, start, state.starts) };
    },
    async userPage(start) {
      const all = options.users ?? [];
      return { total: all.length, users: slice(all, start, state.accountStarts) };
    },
    async teamPage(start) {
      const all = options.teams ?? [];
      return { total: all.length, teams: slice(all, start, state.accountStarts) };
    },
    async memberships(teamId) {
      return options.memberships?.[teamId] ?? [];
    },
  };
}

/**
 * A 44-character id, the length the live set_reviews and thread_reads ids
 * came back as on 2026-11-28. Zero-padded so `$id` order is index order.
 */
const longId = (i: number) => `${"c".repeat(20)}_${String(i).padStart(23, "0")}`;
/** A short id Appwrite still refuses as a cursor. */
const underscoreId = (i: number) => `_r${String(i).padStart(4, "0")}`;

const cursorsSent = (starts: PageStart[]) =>
  starts.flatMap((s) => (s && "cursorAfter" in s ? [s.cursorAfter] : []));

describe("dumping an instance", () => {
  it("pages past the server's cap instead of keeping the first page", async () => {
    const sets = Array.from({ length: 250 }, (_, i) => row(`set${String(i).padStart(3, "0")}`));
    const source = fakeSource({ rows: { sets }, serverCap: 25 });

    const backup = await dumpInstance(source, context);

    expect(backup.tables[0].rows).toHaveLength(250);
    expect(backup.manifest.tables[0]).toEqual({ id: "sets", rows: 250, expectedRows: 250 });
  });

  it("keeps paging when a page comes back shorter than asked for", async () => {
    // The trap in "stop when the page is short": the cap is below our page
    // size, so every page is short and a naive loop stops after one.
    const sets = Array.from({ length: 30 }, (_, i) => row(`set${i}`));
    const source = fakeSource({ rows: { sets }, serverCap: 10 });

    const backup = await dumpInstance(source, context);

    expect(backup.tables[0].rows).toHaveLength(30);
    // Three short pages, and no fourth: the third brings the count home.
    expect(source.starts).toHaveLength(3);
  });

  it("refuses to write a short backup", async () => {
    const source = fakeSource({ rows: { sets: [row("a"), row("b")] }, totalOverride: 9 });
    await expect(dumpInstance(source, context)).rejects.toThrow(/collected 2 of 9/);
  });

  it("accepts more rows than reported, because a set can be logged mid-dump", async () => {
    const source = fakeSource({ rows: { sets: [row("a"), row("b"), row("c")] }, totalOverride: 2 });

    const backup = await dumpInstance(source, context);

    expect(backup.tables[0].rows).toHaveLength(3);
    expect(backup.manifest.tables[0].expectedRows).toBe(2);
  });

  it("refuses to loop when the cursor fails to advance", async () => {
    const stuck: BackupSource = {
      tableIds: () => ["sets"],
      async rowPage() {
        return { total: 99, rows: [row("same")] };
      },
      async userPage() {
        return { total: 0, users: [] };
      },
      async teamPage() {
        return { total: 0, teams: [] };
      },
      async memberships() {
        return [];
      },
    };
    await expect(dumpInstance(stuck, context)).rejects.toThrow(/cursor is not advancing/);
  });

  it("carries permissions, not just data", async () => {
    const source = fakeSource({ rows: { sets: [row("a")] } });
    const backup = await dumpInstance(source, context);
    expect(backup.tables[0].rows[0].$permissions).toEqual([`read("user:joey")`]);
  });

  it("collects teams with their memberships", async () => {
    const source = fakeSource({
      users: [user("joey"), user("ruairi")],
      teams: [{ $id: "circle_joey", name: "Joey — circle" }],
      memberships: {
        circle_joey: [
          { userId: "joey", roles: ["athlete"], confirmed: true },
          { userId: "ruairi", roles: ["coach"], confirmed: true },
        ],
      },
    });

    const backup = await dumpInstance(source, context);

    expect(backup.teams[0].memberships).toHaveLength(2);
    expect(backup.manifest.memberships).toBe(2);
    expect(backup.manifest.users).toBe(2);
  });

  it("states what it does not contain, in the file itself", async () => {
    const backup = await dumpInstance(fakeSource({}), context);
    expect(backup.manifest.omits.join(" ")).toMatch(/password hashes/);
    expect(backup.manifest.takenAt).toBe("2026-09-14T03:00:00.000Z");
    expect(backup.manifest.schemaVersion).toBe(1);
  });

  it("leaves files to dumpBuckets, so a rows-only dump is still a valid one", async () => {
    const backup = await dumpInstance(fakeSource({}), context);
    expect(backup.files).toEqual([]);
    expect(backup.manifest.buckets).toEqual([]);
    expect(backup.manifest.formatVersion).toBe(2);
  });
});

describe("row ids Appwrite will not take as a cursor", () => {
  it("is 44 characters long in the fixture, as on the live instance", () => {
    expect(longId(0)).toHaveLength(44);
    expect(APPWRITE_ID.test(longId(0))).toBe(false);
    expect(APPWRITE_ID.test(underscoreId(0))).toBe(false);
  });

  it("dumps a table of long ids smaller than a page in one request, with no cursor", async () => {
    const reviews = Array.from({ length: 31 }, (_, i) => row(longId(i)));
    const source = fakeSource({ rows: { set_reviews: reviews } });

    const backup = await dumpInstance(source, context);

    expect(backup.tables[0].rows.map((r) => r.$id)).toEqual(reviews.map((r) => r.$id));
    expect(source.starts).toEqual([null]);
  });

  it("dumps exactly one page of long ids, confirming the end by offset rather than cursor", async () => {
    const reviews = Array.from({ length: 100 }, (_, i) => row(longId(i)));
    const source = fakeSource({ rows: { set_reviews: reviews } });

    const backup = await dumpInstance(source, context);

    expect(backup.tables[0].rows).toHaveLength(100);
    expect(source.starts).toEqual([null, { offset: 100 }]);
  });

  it("falls back to offset for every page after a long id", async () => {
    const reviews = Array.from({ length: 250 }, (_, i) => row(longId(i)));
    const source = fakeSource({ rows: { set_reviews: reviews } });

    const backup = await dumpInstance(source, context);

    expect(backup.tables[0].rows.map((r) => r.$id)).toEqual(reviews.map((r) => r.$id));
    expect(backup.manifest.tables[0]).toEqual({ id: "set_reviews", rows: 250, expectedRows: 250 });
    expect(source.starts).toEqual([null, { offset: 100 }, { offset: 200 }]);
    expect(cursorsSent(source.starts)).toEqual([]);
  });

  it("falls back to offset under a server cap below the page size too", async () => {
    const reads = Array.from({ length: 30 }, (_, i) => row(longId(i)));
    const source = fakeSource({ rows: { thread_reads: reads }, serverCap: 10 });

    const backup = await dumpInstance(source, context);

    expect(backup.tables[0].rows).toHaveLength(30);
    expect(source.starts).toEqual([null, { offset: 10 }, { offset: 20 }]);
  });

  it("treats a leading underscore like a long id", async () => {
    const rows = Array.from({ length: 150 }, (_, i) => row(underscoreId(i)));
    const source = fakeSource({ rows: { sets: rows } });

    const backup = await dumpInstance(source, context);

    expect(backup.tables[0].rows).toHaveLength(150);
    expect(cursorsSent(source.starts)).toEqual([]);
  });

  it("keeps the cursor path for ordinary ids", async () => {
    const sets = Array.from({ length: 150 }, (_, i) => row(`set${String(i).padStart(3, "0")}`));
    const source = fakeSource({ rows: { sets } });

    await dumpInstance(source, context);

    expect(source.starts).toEqual([null, { cursorAfter: "set099" }]);
  });

  it("uses whichever the last id of each page allows, across one table", async () => {
    // Pages ending on an ordinary id take the cursor; one ending on a long id
    // takes the offset. Both name the same next row because both order by $id.
    const ids = [
      ...Array.from({ length: 100 }, (_, i) => `a${String(i).padStart(3, "0")}`),
      ...Array.from({ length: 100 }, (_, i) => longId(i)),
      ...Array.from({ length: 20 }, (_, i) => `z${String(i).padStart(3, "0")}`),
    ];
    const source = fakeSource({ rows: { mixed: ids.map(row) } });

    const backup = await dumpInstance(source, context);

    expect(backup.tables[0].rows.map((r) => r.$id)).toEqual(ids);
    expect(source.starts).toEqual([null, { cursorAfter: "a099" }, { offset: 200 }]);
  });

  it("still refuses a short backup of long ids", async () => {
    const reviews = Array.from({ length: 120 }, (_, i) => row(longId(i)));
    const source = fakeSource({ rows: { set_reviews: reviews }, totalOverride: 150 });

    await expect(dumpInstance(source, context)).rejects.toThrow(/collected 120 of 150/);
  });

  it("still accepts more long-id rows than reported", async () => {
    const reviews = Array.from({ length: 32 }, (_, i) => row(longId(i)));
    const source = fakeSource({ rows: { set_reviews: reviews }, totalOverride: 31 });

    const backup = await dumpInstance(source, context);

    expect(backup.tables[0].rows).toHaveLength(32);
    expect(source.starts).toEqual([null]);
  });

  it("refuses to loop when offset paging sees a row twice", async () => {
    const stuck: BackupSource = {
      tableIds: () => ["set_reviews"],
      async rowPage(_tableId, start) {
        const page = Array.from({ length: 100 }, (_, i) => row(longId(i)));
        // Ignores the offset: every page is the first one.
        void start;
        return { total: 500, rows: page };
      },
      async userPage() {
        return { total: 0, users: [] };
      },
      async teamPage() {
        return { total: 0, teams: [] };
      },
      async memberships() {
        return [];
      },
    };
    await expect(dumpInstance(stuck, context)).rejects.toThrow(/saw .* twice.*offset paging/);
  });

  it("pages users and teams with unsafe ids by offset as well", async () => {
    const users = Array.from({ length: 150 }, (_, i) => user(longId(i)));
    const teams = Array.from({ length: 120 }, (_, i) => ({ $id: underscoreId(i), name: `circle ${i}` }));
    const source = fakeSource({ users, teams });

    const backup = await dumpInstance(source, context);

    expect(backup.users).toHaveLength(150);
    expect(backup.teams).toHaveLength(120);
    expect(source.accountStarts).toEqual([null, { offset: 100 }, null, { offset: 100 }]);
  });
});

describe("pageThrough on its own", () => {
  it("stops on a short page once it holds the reported count, without another request", async () => {
    const fetch = vi.fn(async () => ({ total: 3, items: ["a", "b", "c"] }));
    const result = await pageThrough(fetch, (x) => x, "letters", 10);
    expect(result).toEqual({ items: ["a", "b", "c"], expected: 3 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("asks again after a full page even when the count is reached, in case the count is capped", async () => {
    const pages = [["a", "b"], ["c"]];
    const fetch = vi.fn(async (start: PageStart) => ({ total: 2, items: start === null ? pages[0] : pages[1] }));
    const result = await pageThrough(fetch, (x) => x, "letters", 2);
    expect(result.items).toEqual(["a", "b", "c"]);
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([null, { cursorAfter: "b" }]);
  });
});
