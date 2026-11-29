/**
 * An in-memory Appwrite for the DSAR tests. Never used outside them.
 *
 * Holds rows, files, accounts and teams; records every mutation in order; and
 * can be told to fail a particular call, so a partial failure and its re-run
 * are tested as they would happen. Its `rowReader` understands the handful of
 * query methods the in-app CSV export sends, so the export's CSV is produced
 * by the real export code.
 */
import type { RowReader } from "../../lib/export/training-log-store";
import { cursorSafe, pageAll, pageQueries, type PageResult } from "./paging";
import type {
  DsarStore,
  Removal,
  StoredAccount,
  StoredFile,
  StoredMembership,
  StoredRow,
} from "./store";

type Q = { method: string; attribute?: string; values?: unknown[] };

export interface FakeFile {
  meta: StoredFile;
  bytes: Uint8Array;
}

export class FakeStore implements DsarStore {
  readonly databaseId = "sticksnboulders";
  readonly rows = new Map<string, Map<string, StoredRow>>();
  readonly files = new Map<string, Map<string, FakeFile>>();
  /** Accounts as the SDK would hold them, password hash included, to prove it never leaks. */
  readonly accounts = new Map<string, StoredAccount & { password?: string; hash?: string }>();
  readonly teams = new Map<string, StoredMembership[]>();
  readonly mutations: string[] = [];
  /** Return true to make that mutation throw, as a 500 would. */
  failWhen: (op: string) => boolean = () => false;
  /** The page size the DSAR code asks for, as the driver's PAGE_LIMIT. */
  pageLimit = 100;
  /** The most Appwrite will return in one page, whatever was asked for. */
  pageCap = 100;
  /** Every simulated list call's queries, to see which paging mode ran. */
  readonly listCalls: string[][] = [];
  private nextMembership = 1;

  // --- building the world ---------------------------------------------------

  addRow(tableId: string, row: StoredRow): this {
    const table = this.rows.get(tableId) ?? new Map<string, StoredRow>();
    table.set(row.$id, { $createdAt: "2026-10-01T08:00:00.000Z", $updatedAt: "2026-10-01T08:00:00.000Z", ...row });
    this.rows.set(tableId, table);
    return this;
  }

  addFile(meta: Omit<StoredFile, "$createdAt" | "$updatedAt" | "sizeOriginal" | "chunksTotal" | "chunksUploaded"> & Partial<StoredFile>, bytes: Uint8Array): this {
    const bucket = this.files.get(meta.bucketId) ?? new Map<string, FakeFile>();
    bucket.set(meta.$id, {
      meta: {
        $createdAt: "2026-10-01T08:00:00.000Z",
        $updatedAt: "2026-10-01T08:00:00.000Z",
        sizeOriginal: bytes.byteLength,
        chunksTotal: 1,
        chunksUploaded: 1,
        ...meta,
      },
      bytes,
    });
    this.files.set(meta.bucketId, bucket);
    return this;
  }

  addAccount(id: string, name: string, email: string): this {
    this.accounts.set(id, {
      $id: id,
      $createdAt: "2026-09-20T08:00:00.000Z",
      $updatedAt: "2026-09-20T08:00:00.000Z",
      name,
      email,
      phone: "",
      emailVerification: true,
      phoneVerification: false,
      status: true,
      labels: [],
      prefs: {},
      registration: "2026-09-20T08:00:00.000Z",
      passwordUpdate: "2026-09-20T08:00:00.000Z",
      accessedAt: "2026-11-27T08:00:00.000Z",
      mfa: false,
      identities: [{ provider: "google", providerEmail: email }],
      password: "$argon2id$v=19$m=65536,t=4,p=3$SECRETHASH",
      hash: "argon2",
    });
    return this;
  }

  addMember(teamId: string, userId: string, role: string): this {
    const members = this.teams.get(teamId) ?? [];
    members.push({
      $id: `m${this.nextMembership++}`,
      teamId,
      userId,
      userName: this.accounts.get(userId)?.name ?? "",
      roles: [role],
      joined: "2026-10-01T08:00:00.000Z",
      confirmed: true,
    });
    this.teams.set(teamId, members);
    return this;
  }

  /** Everything, deep-copied, for before/after comparisons. */
  snapshot() {
    return structuredClone({
      rows: [...this.rows].map(([t, m]) => [t, [...m.values()]] as const),
      files: [...this.files].map(([b, m]) => [b, [...m.keys()].sort()] as const),
      accounts: [...this.accounts.keys()].sort(),
      teams: [...this.teams].map(([t, m]) => [t, m.map((x) => x.userId).sort()] as const),
    });
  }

  // --- reader ---------------------------------------------------------------

  async account(userId: string) {
    const found = this.accounts.get(userId);
    return found ? structuredClone(found) : null;
  }

  async displayName(userId: string) {
    return this.accounts.get(userId)?.name.trim() || null;
  }

  /**
   * One page, the way Appwrite answers: a cursor longer than 36 characters or
   * starting with "_" is refused, the page is capped at `pageCap`, and `total`
   * is the whole match. Ordered by `$id` when asked, else insertion order.
   */
  simulateList<T extends { $id: string }>(all: readonly T[], queries: string[]): PageResult<T> {
    this.listCalls.push(queries);
    const parsed = queries.map((q) => JSON.parse(q) as Q);
    let items = parsed.some((q) => q.method === "orderAsc" && q.attribute === "$id")
      ? [...all].sort((a, b) => (a.$id < b.$id ? -1 : a.$id > b.$id ? 1 : 0))
      : [...all];
    const cursor = parsed.find((q) => q.method === "cursorAfter")?.values?.[0];
    if (cursor !== undefined) {
      if (typeof cursor !== "string" || !cursorSafe(cursor)) {
        throw new Error("Invalid cursor: UID must contain at most 36 chars (general_query_invalid)");
      }
      const at = items.findIndex((item) => item.$id === cursor);
      if (at === -1) throw new Error(`Cursor ${cursor} not found`);
      items = items.slice(at + 1);
    }
    const offset = parsed.find((q) => q.method === "offset")?.values?.[0];
    if (typeof offset === "number") items = items.slice(offset);
    const limit = parsed.find((q) => q.method === "limit")?.values?.[0];
    const size = Math.min(typeof limit === "number" ? limit : 25, this.pageCap);
    return { total: all.length, items: items.slice(0, size).map((item) => structuredClone(item)) };
  }

  async rowsWhere(tableId: string, column: string, values: readonly string[]) {
    const want = new Set(values);
    const matching = [...(this.rows.get(tableId)?.values() ?? [])].filter((row) => want.has(String(row[column])));
    return pageAll(
      async (request) => this.simulateList(matching, pageQueries(request, true)),
      (row) => row.$id,
      `${tableId}.${column}`,
      this.pageLimit,
    );
  }

  async filesIn(bucketId: string) {
    const all = [...(this.files.get(bucketId)?.values() ?? [])].map((f) => f.meta);
    return pageAll(
      async (request) => this.simulateList(all, pageQueries(request, false)),
      (file) => file.$id,
      `bucket ${bucketId}`,
      this.pageLimit,
    );
  }

  async download(bucketId: string, fileId: string) {
    const file = this.files.get(bucketId)?.get(fileId);
    if (!file) return null;
    const bytes = file.bytes;
    return (async function* () {
      // Two chunks, so the hashing loop is exercised across a boundary.
      const mid = Math.floor(bytes.byteLength / 2);
      yield bytes.slice(0, mid);
      yield bytes.slice(mid);
    })();
  }

  async membershipsOfUser(userId: string) {
    return [...this.teams.values()].flat().filter((m) => m.userId === userId).map((m) => ({ ...m }));
  }

  async membersOfTeam(teamId: string) {
    const members = this.teams.get(teamId);
    return members ? members.map((m) => ({ ...m })) : null;
  }

  readonly rowReader: RowReader = {
    listRows: async ({ tableId, queries = [] }) => {
      const parsed = queries.map((q) => JSON.parse(q) as Q);
      let rows = [...(this.rows.get(tableId)?.values() ?? [])].sort((a, b) => a.$id.localeCompare(b.$id));
      for (const q of parsed) {
        if (q.method === "equal") {
          const values = new Set((q.values ?? []).map(String));
          rows = rows.filter((row) => values.has(String(q.attribute === "$id" ? row.$id : row[q.attribute ?? ""])));
        }
      }
      const cursor = parsed.find((q) => q.method === "cursorAfter")?.values?.[0];
      if (typeof cursor === "string") rows = rows.filter((row) => row.$id > cursor);
      const limit = parsed.find((q) => q.method === "limit")?.values?.[0];
      if (typeof limit === "number") rows = rows.slice(0, limit);
      return { rows: rows.map((row) => structuredClone(row)) };
    },
  };

  // --- writer ---------------------------------------------------------------

  private mutate(op: string): void {
    if (this.failWhen(op)) throw new Error(`injected failure on ${op}`);
    this.mutations.push(op);
  }

  async removeRow(tableId: string, rowId: string): Promise<Removal> {
    this.mutate(`removeRow ${tableId}/${rowId}`);
    return this.rows.get(tableId)?.delete(rowId) ? "removed" : "absent";
  }

  async patchRow(tableId: string, rowId: string, data: Record<string, unknown>, permissions: string[]): Promise<Removal> {
    this.mutate(`patchRow ${tableId}/${rowId}`);
    const row = this.rows.get(tableId)?.get(rowId);
    if (!row) return "absent";
    Object.assign(row, data, { $permissions: permissions });
    return "removed";
  }

  async removeFile(bucketId: string, fileId: string): Promise<Removal> {
    this.mutate(`removeFile ${bucketId}/${fileId}`);
    return this.files.get(bucketId)?.delete(fileId) ? "removed" : "absent";
  }

  async removeMembership(teamId: string, membershipId: string): Promise<Removal> {
    this.mutate(`removeMembership ${teamId}/${membershipId}`);
    const members = this.teams.get(teamId);
    const at = members?.findIndex((m) => m.$id === membershipId) ?? -1;
    if (!members || at === -1) return "absent";
    members.splice(at, 1);
    return "removed";
  }

  async removeTeam(teamId: string): Promise<Removal> {
    this.mutate(`removeTeam ${teamId}`);
    return this.teams.delete(teamId) ? "removed" : "absent";
  }

  async removeAccount(userId: string): Promise<Removal> {
    this.mutate(`removeAccount ${userId}`);
    // Appwrite removes a deleted user's memberships with them.
    for (const [teamId, members] of this.teams) this.teams.set(teamId, members.filter((m) => m.userId !== userId));
    return this.accounts.delete(userId) ? "removed" : "absent";
  }
}
