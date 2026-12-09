// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppwriteException, type Storage, type TablesDB, type Teams, type Users } from "node-appwrite";
import type { BackupUser } from "../appwrite/backup/types";
import { restoreBackup } from "../appwrite/backup/restore";
import { BACKUP_FORMAT_VERSION, type Backup } from "../appwrite/backup/types";
import { appwriteBucketSource, appwriteSource, appwriteTarget, idleTimeoutMs, keepDatesFrom, RESTORE_KEEP_DATES, sameInstant } from "./backup-driver";

/**
 * The Appwrite half of backup and restore, against hand-rolled SDK fakes.
 *
 * The backup core is tested on its own; these prove the driver hands it what
 * Appwrite actually holds and writes back what the dump recorded: permissions
 * on every row, blocked accounts kept blocked, and a real failure reported as
 * one rather than as "already existed".
 */

type Q = { method: string; attribute?: string; values?: unknown[] };
const parsed = (queries: string[]) => queries.map((q) => JSON.parse(q) as Q);

function fakes(targetOptions: { keepDates?: boolean } = {}) {
  const db = {
    listRows: vi.fn(),
    createRow: vi.fn(async () => ({})),
  };
  const users = {
    list: vi.fn(),
    listIdentities: vi.fn(async () => ({ total: 0, identities: [] as Array<{ provider: string }> })),
    create: vi.fn(async () => ({})),
    updatePrefs: vi.fn(async () => ({})),
    updateLabels: vi.fn(async () => ({})),
    updateEmailVerification: vi.fn(async () => ({})),
    updateStatus: vi.fn(async () => ({})),
    get: vi.fn(async (params: { userId: string }) => ({ $id: params.userId })),
    delete: vi.fn(async () => ({})),
    updateEmail: vi.fn(async () => ({})),
  };
  const teams = {
    list: vi.fn(),
    listMemberships: vi.fn(),
    create: vi.fn(async () => ({})),
    createMembership: vi.fn(async () => ({})),
  };
  return {
    db,
    users,
    teams,
    source: appwriteSource(db as unknown as TablesDB, users as unknown as Users, teams as unknown as Teams, {
      databaseId: "main",
      tableIds: ["sets"],
    }),
    target: appwriteTarget(db as unknown as TablesDB, users as unknown as Users, teams as unknown as Teams, {
      databaseId: "main",
      upload: { endpoint: "http://127.0.0.1:85/v1", projectId: "snb", apiKey: "k" },
      ...targetOptions,
    }),
  };
}

const conflict = () => new AppwriteException("Row with the requested ID already exists.", 409, "row_already_exists");
const serverError = () => new AppwriteException("Server error", 500, "general_unknown");

const user = (over: Partial<BackupUser> = {}): BackupUser => ({
  $id: "joey",
  email: "joey@example.com",
  name: "Joey",
  labels: [],
  prefs: {},
  emailVerification: false,
  status: true,
  registration: "2026-01-01T00:00:00.000Z",
  providers: [],
  ...over,
});

const tableNotFound = () => new AppwriteException("Table with the requested ID could not be found.", 404, "table_not_found");

describe("appwriteSource and a table schema v30 has but the instance does not yet (B1)", () => {
  const sourceFor = (tableIds: string[]) => {
    const { db, users, teams } = fakes();
    return { db, source: appwriteSource(db as unknown as TablesDB, users as unknown as Users, teams as unknown as Teams, { databaseId: "main", tableIds }) };
  };

  it("reads health_holds as no rows when the table is not there, so a dump, the orphan sweep and a DSAR do not stop", async () => {
    const { db, source } = sourceFor(["sets", "health_holds"]);
    db.listRows.mockRejectedValue(tableNotFound());
    expect(await source.rowPage("health_holds", null, 100)).toEqual({ total: 0, rows: [] });
  });

  it("still fails for any other table that is missing", async () => {
    const { db, source } = sourceFor(["sets", "health_holds"]);
    db.listRows.mockRejectedValue(tableNotFound());
    await expect(source.rowPage("sets", null, 100)).rejects.toMatchObject({ code: 404 });
  });

  it("still fails for health_holds on any other error", async () => {
    const { db, source } = sourceFor(["health_holds"]);
    db.listRows.mockRejectedValue(serverError());
    await expect(source.rowPage("health_holds", null, 100)).rejects.toMatchObject({ code: 500 });
    db.listRows.mockRejectedValue(new AppwriteException("Row with the requested ID could not be found.", 404, "row_not_found"));
    await expect(source.rowPage("health_holds", null, 100)).rejects.toMatchObject({ code: 404 });
  });
});

describe("appwriteSource (dump)", () => {
  it("keeps each row's permissions and moves only non-$ fields into data", async () => {
    const { db, source } = fakes();
    db.listRows.mockResolvedValue({
      total: 1,
      rows: [
        {
          $id: "r1",
          $permissions: ['read("user:joey")', 'read("team:circle_joey")'],
          $createdAt: "2026-10-01T00:00:00.000Z",
          $updatedAt: "2026-10-02T00:00:00.000Z",
          $tableId: "sets",
          $databaseId: "main",
          $sequence: 7,
          load_kg: 180,
          reps: 3,
        },
      ],
    });

    const page = await source.rowPage("sets", null, 100);

    expect(page).toEqual({
      total: 1,
      rows: [
        {
          $id: "r1",
          $permissions: ['read("user:joey")', 'read("team:circle_joey")'],
          $createdAt: "2026-10-01T00:00:00.000Z",
          $updatedAt: "2026-10-02T00:00:00.000Z",
          data: { load_kg: 180, reps: 3 },
        },
      ],
    });
  });

  it("orders by $id, sends cursorAfter on every page after the first, and never reads a cached page", async () => {
    const { db, users, teams, source } = fakes();
    db.listRows.mockResolvedValue({ total: 0, rows: [] });
    users.list.mockResolvedValue({ total: 0, users: [] });
    teams.list.mockResolvedValue({ total: 0, teams: [] });

    await source.rowPage("sets", null, 100);
    await source.rowPage("sets", { cursorAfter: "r100" }, 100);
    await source.userPage({ cursorAfter: "u100" }, 50);
    await source.teamPage({ cursorAfter: "t100" }, 50);

    const [first, second] = db.listRows.mock.calls.map((c) => c[0]);
    expect(first.ttl).toBe(0);
    expect(second.ttl).toBe(0);
    expect(parsed(first.queries)).toEqual([
      { method: "orderAsc", attribute: "$id" },
      { method: "limit", values: [100] },
    ]);
    expect(parsed(second.queries)).toContainEqual({ method: "cursorAfter", values: ["r100"] });
    expect(parsed(users.list.mock.calls[0][0].queries)).toContainEqual({ method: "cursorAfter", values: ["u100"] });
    expect(parsed(teams.list.mock.calls[0][0].queries)).toContainEqual({ method: "cursorAfter", values: ["t100"] });
  });

  it("asks for a position with Query.offset, still ordered by $id", async () => {
    const { db, users, teams, source } = fakes();
    db.listRows.mockResolvedValue({ total: 0, rows: [] });
    users.list.mockResolvedValue({ total: 0, users: [] });
    teams.list.mockResolvedValue({ total: 0, teams: [] });

    await source.rowPage("set_reviews", { offset: 100 }, 100);
    await source.userPage({ offset: 200 }, 100);
    await source.teamPage({ offset: 300 }, 100);

    const rowQueries = parsed(db.listRows.mock.calls[0][0].queries);
    expect(rowQueries).toEqual([
      { method: "orderAsc", attribute: "$id" },
      { method: "limit", values: [100] },
      { method: "offset", values: [100] },
    ]);
    expect(rowQueries.some((q) => q.method === "cursorAfter")).toBe(false);
    expect(parsed(users.list.mock.calls[0][0].queries)).toContainEqual({ method: "offset", values: [200] });
    expect(parsed(teams.list.mock.calls[0][0].queries)).toContainEqual({ method: "offset", values: [300] });
  });

  it.each([
    ["44 characters", `${"c".repeat(20)}_${"0".repeat(23)}`],
    ["a leading underscore", "_r0001"],
  ])("refuses a cursor of %s before it reaches Appwrite", async (_label, id) => {
    const { db, source } = fakes();
    db.listRows.mockResolvedValue({ total: 0, rows: [] });

    await expect(source.rowPage("set_reviews", { cursorAfter: id }, 100)).rejects.toThrow(/not an id Appwrite accepts as a cursor/);
    expect(db.listRows).not.toHaveBeenCalled();
  });

  it("dumps a blocked user as blocked, with providers and no credentials", async () => {
    const { users, source } = fakes();
    users.list.mockResolvedValue({
      total: 1,
      users: [
        {
          $id: "brandon",
          email: "b@example.com",
          name: "Brandon",
          labels: ["beta"],
          prefs: { units: "kg" },
          emailVerification: true,
          status: false,
          registration: "2026-02-01T00:00:00.000Z",
          password: "$argon2id$secret-hash",
        },
      ],
    });
    users.listIdentities.mockResolvedValue({
      total: 2,
      identities: [{ provider: "google" }, { provider: "google" }],
    });

    const page = await source.userPage(null, 100);

    expect(page.users).toEqual([
      {
        $id: "brandon",
        email: "b@example.com",
        name: "Brandon",
        labels: ["beta"],
        prefs: { units: "kg" },
        emailVerification: true,
        status: false,
        registration: "2026-02-01T00:00:00.000Z",
        providers: ["google"],
      },
    ]);
  });
});

describe("appwriteTarget (restore)", () => {
  it("putRow creates the row with its id, data and stored permissions", async () => {
    const { db, target } = fakes();
    const permissions = ['read("user:joey")', 'update("user:joey")', 'read("team:circle_joey")'];

    await expect(
      target.putRow("sets", { $id: "r1", $permissions: permissions, data: { load_kg: 180 } }),
    ).resolves.toBe("created");

    expect(db.createRow).toHaveBeenCalledWith({
      databaseId: "main",
      tableId: "sets",
      rowId: "r1",
      data: { load_kg: 180 },
      permissions,
    });
  });

  it("putRow sends the dump's own dates only when SNB_RESTORE_KEEP_DATES=yes, so a restored row is not created today (round-2 finding 5, round-4 N4)", async () => {
    const { db, target } = fakes({ keepDates: true });
    await target.putRow("bodyweight_entries", {
      $id: "w1",
      $permissions: [],
      $createdAt: "2026-09-01T08:00:00.000Z",
      $updatedAt: "2026-09-02T08:00:00.000Z",
      data: { weight_kg: 80 },
    });
    expect(db.createRow).toHaveBeenCalledWith(
      expect.objectContaining({ data: { weight_kg: 80, $createdAt: "2026-09-01T08:00:00.000Z", $updatedAt: "2026-09-02T08:00:00.000Z" } }),
    );
  });

  it("putRow sends no dates by default, so a server that refuses them cannot break a disaster-recovery restore (round-4 N4)", async () => {
    const { db, target } = fakes();
    await target.putRow("bodyweight_entries", {
      $id: "w1",
      $permissions: [],
      $createdAt: "2026-09-01T08:00:00.000Z",
      $updatedAt: "2026-09-02T08:00:00.000Z",
      data: { weight_kg: 80 },
    });
    expect(db.createRow).toHaveBeenCalledWith(expect.objectContaining({ data: { weight_kg: 80 } }));
    // Not even when the dump carries them, and not for a keepDates that is anything but true.
    const off = fakes({ keepDates: false });
    await off.target.putRow("sets", { $id: "s1", $permissions: [], $createdAt: "2026-09-01T08:00:00.000Z", data: { reps: 5 } });
    expect(off.db.createRow).toHaveBeenCalledWith(expect.objectContaining({ data: { reps: 5 } }));
  });

  it("keepDatesFrom is on only for exactly SNB_RESTORE_KEEP_DATES=yes", () => {
    expect(keepDatesFrom({ [RESTORE_KEEP_DATES]: "yes" })).toBe(true);
    for (const v of [undefined, "", "1", "true", "YES", " yes", "on"]) expect(keepDatesFrom({ [RESTORE_KEEP_DATES]: v })).toBe(false);
    expect(keepDatesFrom({})).toBe(false);
  });

  it("with the dates on, a 400 from the server names them as the likely cause and says how to restore without", async () => {
    const { db, target } = fakes({ keepDates: true });
    db.createRow.mockRejectedValueOnce(new AppwriteException("Invalid document structure: Unknown attribute: $createdAt", 400, "document_invalid_structure"));
    await expect(
      target.putRow("sets", { $id: "s1", $permissions: [], $createdAt: "2026-09-01T08:00:00.000Z", data: { reps: 5 } }),
    ).rejects.toThrow(/SNB_RESTORE_KEEP_DATES=yes sends[\s\S]*Unset SNB_RESTORE_KEEP_DATES/);
  });

  it("a 400 without the dates in play is rethrown untouched (it is about the row, not the dates)", async () => {
    const { db, target } = fakes();
    db.createRow.mockRejectedValueOnce(new AppwriteException("Invalid document structure", 400, "document_invalid_structure"));
    await expect(target.putRow("sets", { $id: "s1", $permissions: [], $createdAt: "2026-09-01T08:00:00.000Z", data: { reps: 5 } })).rejects.toThrow(
      /^Invalid document structure$/,
    );
  });

  it("with the dates on, a 409 is still just existed", async () => {
    const { db, target } = fakes({ keepDates: true });
    db.createRow.mockRejectedValueOnce(conflict());
    await expect(target.putRow("sets", { $id: "s1", $permissions: [], $createdAt: "2026-09-01T08:00:00.000Z", data: {} })).resolves.toBe("existed");
  });

  it("counts a 409 as existed, and rethrows anything else rather than calling it existed", async () => {
    const { db, target } = fakes();
    const row = { $id: "r1", $permissions: [], data: {} };

    db.createRow.mockRejectedValueOnce(conflict());
    await expect(target.putRow("sets", row)).resolves.toBe("existed");

    db.createRow.mockRejectedValueOnce(serverError());
    await expect(target.putRow("sets", row)).rejects.toThrow("Server error");

    db.createRow.mockRejectedValueOnce(new AppwriteException("Unauthorized", 401));
    await expect(target.putRow("sets", row)).rejects.toThrow("Unauthorized");

    db.createRow.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(target.putRow("sets", row)).rejects.toThrow("fetch failed");
  });

  it("ensureUser re-blocks a user dumped as blocked, and leaves an active one alone", async () => {
    const { users, target } = fakes();

    await expect(target.ensureUser(user({ $id: "blocked", status: false }))).resolves.toBe("created");
    await expect(target.ensureUser(user({ $id: "active", status: true }))).resolves.toBe("created");

    expect(users.updateStatus).toHaveBeenCalledTimes(1);
    expect(users.updateStatus).toHaveBeenCalledWith({ userId: "blocked", status: false });
  });

  it("re-blocks a blocked user who already exists, so a retried restore cannot leave them active", async () => {
    // A restore aborts on the first error. If it died between creating a
    // blocked user and blocking them, the re-run meets a 409 for that user.
    const { users, target } = fakes();
    users.create.mockRejectedValue(new AppwriteException("User already exists", 409, "user_already_exists"));

    await expect(target.ensureUser(user({ $id: "blocked", status: false }))).resolves.toBe("existed");
    await expect(target.ensureUser(user({ $id: "active", status: true }))).resolves.toBe("existed");

    expect(users.updateStatus).toHaveBeenCalledTimes(1);
    expect(users.updateStatus).toHaveBeenCalledWith({ userId: "blocked", status: false });
    // Prefs, labels and verification are only set on a fresh account: an
    // existing one may have moved on since the dump.
    expect(users.updatePrefs).not.toHaveBeenCalled();
  });

  it("a 409 for a user whose id exists is the same account, so it counts as existed", async () => {
    const { users, target } = fakes();
    users.create.mockRejectedValue(new AppwriteException("User already exists", 409, "user_already_exists"));

    await expect(target.ensureUser(user({ $id: "joey" }))).resolves.toBe("existed");
    expect(users.get).toHaveBeenCalledWith({ userId: "joey" });
  });

  describe("when another account already holds the dumped user's email", () => {
    const clash = () =>
      new AppwriteException("A user with the same email already exists.", 409, "user_email_already_exists");
    const notFound = () => new AppwriteException("User not found", 404, "user_not_found");

    function clashFakes() {
      const f = fakes();
      f.users.create.mockRejectedValue(clash());
      f.users.get.mockRejectedValue(notFound());
      f.users.list.mockResolvedValue({ total: 1, users: [{ $id: "someone-else" }] });
      return f;
    }

    it("fails loudly, naming the dumped id, the email and the account holding it", async () => {
      const { target } = clashFakes();

      const failure = target.ensureUser(user({ $id: "joey", email: "joey@example.com", status: false }));
      await expect(failure).rejects.toThrow(/joey\b[\s\S]*joey@example\.com[\s\S]*someone-else/);
    });

    it("still fails when the clashing account cannot be looked up", async () => {
      const { users, target } = clashFakes();
      users.list.mockRejectedValue(serverError());

      await expect(target.ensureUser(user({ $id: "joey" }))).rejects.toThrow(/joey/);
    });

    it("looks the clash up by email, and never writes to or deletes that account", async () => {
      const { users, target } = clashFakes();

      await expect(target.ensureUser(user({ $id: "joey", status: false }))).rejects.toThrow();

      const queries = parsed((users.list.mock.calls[0][0] as { queries: string[] }).queries);
      expect(queries).toContainEqual(expect.objectContaining({ method: "equal", attribute: "email", values: ["joey@example.com"] }));
      expect(users.updateStatus).not.toHaveBeenCalled();
      expect(users.updatePrefs).not.toHaveBeenCalled();
      expect(users.updateLabels).not.toHaveBeenCalled();
      expect(users.updateEmailVerification).not.toHaveBeenCalled();
      expect(users.updateEmail).not.toHaveBeenCalled();
      expect(users.delete).not.toHaveBeenCalled();
    });

    it("stops the restore there: no later user, team or row is written", async () => {
      const { db, users, teams, target } = clashFakes();
      const backup: Backup = {
        manifest: {
          formatVersion: BACKUP_FORMAT_VERSION,
          takenAt: "2026-10-11T03:00:00.000Z",
          endpoint: "https://appwrite.example/v1",
          projectId: "snb",
          databaseId: "main",
          schemaVersion: 1,
          tables: [{ id: "sets", rows: 1, expectedRows: 1 }],
          users: 2,
          teams: 1,
          memberships: 1,
          buckets: [],
          omits: [],
        },
        tables: [
          {
            id: "sets",
            expectedRows: 1,
            rows: [{ $id: "r1", $permissions: ['read("user:joey")'], data: { athlete_id: "joey" } }],
          },
        ],
        users: [user({ $id: "joey" }), user({ $id: "ruairi", email: "ruairi@example.com" })],
        teams: [
          { $id: "circle_joey", name: "Circle", memberships: [{ userId: "joey", roles: ["athlete"], confirmed: true }] },
        ],
        files: [],
      };

      await expect(restoreBackup(target, backup)).rejects.toThrow(/joey/);

      expect(users.create).toHaveBeenCalledTimes(1);
      expect(teams.create).not.toHaveBeenCalled();
      expect(teams.createMembership).not.toHaveBeenCalled();
      expect(db.createRow).not.toHaveBeenCalled();
    });

    it("does not mistake an unreadable users.get for a clash", async () => {
      const { users, target } = fakes();
      users.create.mockRejectedValue(clash());
      users.get.mockRejectedValue(serverError());

      await expect(target.ensureUser(user())).rejects.toThrow("Server error");
    });
  });

  it("ensureUser restores prefs, labels and verification on a new account", async () => {
    const { users, target } = fakes();

    await target.ensureUser(
      user({ prefs: { units: "lb" }, labels: ["coach"], emailVerification: true }),
    );

    expect(users.create).toHaveBeenCalledWith({ userId: "joey", email: "joey@example.com", name: "Joey" });
    expect(users.updatePrefs).toHaveBeenCalledWith({ userId: "joey", prefs: { units: "lb" } });
    expect(users.updateLabels).toHaveBeenCalledWith({ userId: "joey", labels: ["coach"] });
    expect(users.updateEmailVerification).toHaveBeenCalledWith({ userId: "joey", emailVerification: true });
  });

  it("ensureUser fails a user with no email instead of reporting it existed", async () => {
    const { users, target } = fakes();
    await expect(target.ensureUser(user({ email: null }))).rejects.toThrow("has no email");
    expect(users.create).not.toHaveBeenCalled();
  });

  it("ensureUser rethrows a non-409 failure", async () => {
    const { users, target } = fakes();
    users.create.mockRejectedValue(serverError());
    await expect(target.ensureUser(user())).rejects.toThrow("Server error");
    expect(users.updateStatus).not.toHaveBeenCalled();
  });

  it("ensureMembership adds the member directly with their roles, and rethrows a non-409", async () => {
    const { teams, target } = fakes();

    await expect(
      target.ensureMembership("circle_joey", { userId: "ruairi", roles: ["coach"], confirmed: true }),
    ).resolves.toBe("created");
    expect(teams.createMembership).toHaveBeenCalledWith({
      teamId: "circle_joey",
      userId: "ruairi",
      roles: ["coach"],
    });

    teams.createMembership.mockRejectedValueOnce(serverError());
    await expect(
      target.ensureMembership("circle_joey", { userId: "louis", roles: ["coach"], confirmed: true }),
    ).rejects.toThrow("Server error");
  });
});

describe("appwriteTarget ensureFile", () => {
  const file = {
    $id: "clip1",
    bucketId: "set_videos",
    $permissions: ['read("user:joey")'],
    $createdAt: "2026-01-01T00:00:00.000Z",
    $updatedAt: "2026-01-01T00:00:00.000Z",
    name: "clip.mp4",
    mimeType: "video/mp4",
    sizeOriginal: 3,
    sha256: "unused",
  };

  it("uploads the store's copy with the dumped permissions, and counts a 409 as existed", async () => {
    const store = await mkdtemp(join(tmpdir(), "snb-store-"));
    try {
      await mkdir(join(store, "set_videos"));
      await writeFile(join(store, "set_videos", "clip1"), "abc");
      const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
        const form = init.body as FormData;
        expect(form.get("fileId")).toBe("clip1");
        expect(form.getAll("permissions[]")).toEqual(['read("user:joey")']);
        expect(Buffer.from(await (form.get("file") as File).arrayBuffer()).toString()).toBe("abc");
        return Response.json({ $id: "clip1", chunksTotal: 1, chunksUploaded: 1 });
      });
      const { db, users, teams } = fakes();
      const target = appwriteTarget(db as unknown as TablesDB, users as unknown as Users, teams as unknown as Teams, {
        databaseId: "main",
        fileStore: store,
        upload: { endpoint: "http://127.0.0.1:85/v1", projectId: "snb", apiKey: "k", fetch: fetchMock as unknown as typeof fetch },
      });

      await expect(target.ensureFile(file)).resolves.toBe("created");
      fetchMock.mockResolvedValueOnce(new Response("{}", { status: 409 }));
      await expect(target.ensureFile(file)).resolves.toBe("existed");
    } finally {
      await rm(store, { recursive: true, force: true });
    }
  });

  it("refuses without upload credentials or a file store", async () => {
    const { target } = fakes();
    await expect(target.ensureFile(file)).rejects.toThrow(/needs upload credentials and a file store/);
  });
});

describe("appwriteBucketSource downloads", () => {
  const encoder = new TextEncoder();
  const opts = { endpoint: "http://127.0.0.1:85/v1", projectId: "snb", apiKey: "k", bucketIds: ["set_videos"] };

  /** A body that sends `chunks` and then, if `stall`, never another byte. */
  function stream(chunks: string[], stall = false) {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(encoder.encode(c));
        if (!stall) controller.close();
      },
    });
  }

  async function text(body: AsyncIterable<Uint8Array>) {
    let out = "";
    for await (const chunk of body) out += new TextDecoder().decode(chunk);
    return out;
  }

  function source(fetchImpl: (url: string, init: RequestInit) => Promise<Response>, idle = 1000) {
    const fetchMock = vi.fn(fetchImpl);
    return {
      fetchMock,
      source: appwriteBucketSource({} as Storage, { ...opts, idleTimeoutMs: idle, fetch: fetchMock as unknown as typeof fetch }),
    };
  }

  it("asks for a range when resuming and reports where a 206 body starts", async () => {
    const { fetchMock, source: s } = source(async () =>
      new Response(stream(["efgh"]), { status: 206, headers: { "content-range": "bytes 4-7/8" } }),
    );

    const got = await s.downloadFrom("set_videos", "a", 4);

    expect(got?.start).toBe(4);
    expect(await text(got!.body)).toBe("efgh");
    const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
    expect(headers.range).toBe("bytes=4-");
    expect(headers["x-appwrite-key"]).toBe("k");
  });

  it("reports a 200 to a range request as starting at zero", async () => {
    const { source: s } = source(async () => new Response(stream(["abcdefgh"]), { status: 200 }));
    expect((await s.downloadFrom("set_videos", "a", 4))?.start).toBe(0);
  });

  it("sends no range on a first attempt", async () => {
    const { fetchMock, source: s } = source(async () => new Response(stream(["ab"]), { status: 200 }));
    await s.downloadFrom("set_videos", "a", 0);
    expect((fetchMock.mock.calls[0][1].headers as Record<string, string>).range).toBeUndefined();
  });

  it("returns null on a 404", async () => {
    const { source: s } = source(async () => new Response("gone", { status: 404 }));
    expect(await s.downloadFrom("set_videos", "a", 0)).toBeNull();
  });

  it.each([500, 502, 503, 524])("treats HTTP %i as transient", async (status) => {
    const { source: s } = source(async () => new Response("", { status }));
    await expect(s.downloadFrom("set_videos", "a", 0)).rejects.toMatchObject({
      transient: true,
      message: expect.stringContaining(`HTTP ${status}`),
    });
  });

  it("treats a 401 as fatal, not transient", async () => {
    const { source: s } = source(async () => new Response("", { status: 401 }));
    const error = await s.downloadFrom("set_videos", "a", 0).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as { transient?: boolean }).transient).toBeUndefined();
  });

  it("treats a connection failure as transient", async () => {
    const { source: s } = source(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(s.downloadFrom("set_videos", "a", 0)).rejects.toMatchObject({ transient: true });
  });

  it("aborts a body that goes quiet past the idle timeout, as transient", async () => {
    // The fake ignores the signal entirely, so only the driver's own timer
    // can end this read.
    const { source: s } = source(async () => new Response(stream(["ab"], true), { status: 200 }), 30);

    const got = await s.downloadFrom("set_videos", "a", 0);
    const started = Date.now();
    await expect(text(got!.body)).rejects.toMatchObject({
      transient: true,
      message: expect.stringMatching(/stalled or dropped mid-body: .*no bytes for 30ms/),
    });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("aborts a request whose headers never come, as transient", async () => {
    const { source: s } = source(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
      30,
    );
    await expect(s.downloadFrom("set_videos", "a", 0)).rejects.toMatchObject({
      transient: true,
      message: expect.stringMatching(/before a response: .*no bytes for 30ms/),
    });
  });

  it("reads the idle timeout from SNB_BACKUP_IDLE_TIMEOUT_MS, 60s by default", () => {
    expect(idleTimeoutMs({})).toBe(60_000);
    expect(idleTimeoutMs({ SNB_BACKUP_IDLE_TIMEOUT_MS: "15000" })).toBe(15_000);
    expect(() => idleTimeoutMs({ SNB_BACKUP_IDLE_TIMEOUT_MS: "soon" })).toThrow(/whole number/);
    expect(() => idleTimeoutMs({ SNB_BACKUP_IDLE_TIMEOUT_MS: "0" })).toThrow(/whole number/);
  });
});

describe("sameInstant (the e2e:backup dated-restore verdict)", () => {
  it("reads the offset form Appwrite 1.9.6 returns as the same instant as the Z form that was sent", () => {
    expect(sameInstant("2026-01-02T03:04:05.000+00:00", "2026-01-02T03:04:05.000Z")).toBe(true);
    expect(sameInstant("2026-01-02T03:04:05.000Z", "2026-01-02T03:04:05.000Z")).toBe(true);
  });

  it("reads another offset for the same moment as the same instant", () => {
    expect(sameInstant("2026-01-02T04:04:05.000+01:00", "2026-01-02T03:04:05.000Z")).toBe(true);
  });

  it("a different instant is not the same, down to the millisecond", () => {
    expect(sameInstant("2026-01-02T03:04:05.001+00:00", "2026-01-02T03:04:05.000Z")).toBe(false);
    expect(sameInstant("2026-01-03T03:04:05.000+00:00", "2026-01-02T03:04:05.000Z")).toBe(false);
  });

  it("a value that is not a date is never the same instant, even as itself", () => {
    expect(sameInstant(undefined, "2026-01-02T03:04:05.000Z")).toBe(false);
    expect(sameInstant(null, null)).toBe(false);
    expect(sameInstant("not a date", "not a date")).toBe(false);
    expect(sameInstant("2026-01-02T03:04:05.000Z", 1767323045000)).toBe(false);
  });
});

describe("memberships", () => {
  it("reads every member of a team, not just the first page of 100", async () => {
    const all = Array.from({ length: 230 }, (_, i) => ({ userId: `u${i}`, roles: ["athlete"], confirm: true }));
    const { teams, source } = fakes();
    teams.listMemberships.mockImplementation(async (params: { queries?: string[] }) => {
      const q = parsed(params.queries ?? []);
      const limit = Number(q.find((x) => x.method === "limit")?.values?.[0] ?? 25);
      const offset = Number(q.find((x) => x.method === "offset")?.values?.[0] ?? 0);
      return { total: all.length, memberships: all.slice(offset, offset + limit) };
    });
    const got = await source.memberships("circle_big");
    expect(got).toHaveLength(230);
    expect(got.at(-1)?.userId).toBe("u229");
  });
});
