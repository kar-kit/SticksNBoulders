/**
 * A fake of the two things the consent screens talk to: Appwrite's browser
 * client (the owner's read of their own rows) and POST /api/consent. Not a
 * test file, so vitest never runs it on its own.
 *
 * The fake route keeps the real one's two behaviours the screens depend on:
 * an identical repeated grant writes nothing, and the answer is the state the
 * server now holds, latest row per kind (lib/legal/consent.ts does the
 * deriving here too, so the screens and the fake cannot disagree about it).
 *
 *   vi.mock("@/appwrite/browser-client", async () => (await import("@/components/consent/test-kit")).fakeBrowserClient);
 *   beforeEach(() => resetConsentServer());
 */
import { changesState, stateFromRows, type ConsentChange } from "@/lib/legal/consent";

export interface FakeRow {
  $id: string;
  user_id: string;
  kind: string;
  version: string;
  granted: boolean;
  source: string;
  accepted_at: string;
  [key: string]: unknown;
}

interface ConsentServer {
  rows: FakeRow[];
  reachable: boolean;
  readFails: boolean;
  refuse: null | { status: number; reason: string };
  reads: number;
  posts: Array<{ source: string; consents: ConsentChange[] }>;
  clock: number;
  /**
   * B1: what the server's health sync answers. Null (the default) means the
   * route answers as it did before B1, with no `sync` in the body. Each entry
   * is used once, in order, by POST /api/consent (when health changes) and
   * POST /api/consent/sync; the last repeats.
   */
  syncScript: Array<{ direction: "withhold" | "restore"; complete: boolean; filesLimited?: boolean; cursor?: unknown } | "fail"> | null;
  /** Bodies POSTed to /api/consent/sync and /api/consent/delete-held (undefined when none was sent). */
  syncBodies: unknown[];
  deleteBodies: unknown[];
  /** Calls to POST /api/consent/sync. */
  syncCalls: number;
  /** Rows the athlete's browser wrote (B1's gate wraps these). */
  rowWrites: Array<{ op: "create" | "update" | "delete"; tableId: string; data?: Record<string, unknown> }>;
  /** B1: rows a point read finds, keyed `table/id`. A key that is not here is a 404. */
  rowStore: Record<string, Record<string, unknown>>;
  /** B1: a point read that fails with this code instead (offline is a thrown TypeError). */
  getRowFails: number | null;
  /** B1: files the browser deleted, `bucket/id`. */
  fileDeletes: string[];
  /** B1: files that are not there: deleting them is a 404. */
  filesGone: string[];
  /** B1: the server saves a consent change and then the answer is lost (a 504 with no body). */
  dropAnswer: boolean;
  /** B1: how many rows the athlete's own read of `health_holds` finds. */
  holds: number;
  /**
   * B1: what POST /api/consent/delete-held answers, each used once in order,
   * the last repeating. "held" is the 409 for a consent that is held.
   */
  deleteScript: Array<{ complete: boolean; removed: boolean; cursor?: unknown } | "held" | "fail"> | null;
  /** Calls to POST /api/consent/delete-held. */
  deleteCalls: number;
}

/**
 * One instance per test file even across `vi.resetModules()`, which the flag
 * tests use to re-read the env: a re-imported kit must see the same server.
 */
const holder = globalThis as typeof globalThis & { __snbConsentServer?: ConsentServer };

export const consentServer: ConsentServer = (holder.__snbConsentServer ??= {
  rows: [] as FakeRow[],
  /** False: every request fails the way a phone with no signal does. */
  reachable: true,
  /** Reads of the table fail, as they would before v28 is applied. */
  readFails: false,
  /** The route refuses with this status and reason. */
  refuse: null as null | { status: number; reason: string },
  reads: 0,
  posts: [] as Array<{ source: string; consents: ConsentChange[] }>,
  clock: Date.parse("2026-11-28T09:00:00.000Z"),
  syncScript: null as ConsentServer["syncScript"],
  syncCalls: 0,
  syncBodies: [] as unknown[],
  deleteBodies: [] as unknown[],
  rowWrites: [] as ConsentServer["rowWrites"],
  rowStore: {} as ConsentServer["rowStore"],
  getRowFails: null as number | null,
  fileDeletes: [] as string[],
  filesGone: [] as string[],
  dropAnswer: false,
  holds: 0,
  deleteScript: null as ConsentServer["deleteScript"],
  deleteCalls: 0,
});

export function resetConsentServer(): void {
  consentServer.rows = [];
  consentServer.reachable = true;
  consentServer.readFails = false;
  consentServer.refuse = null;
  consentServer.reads = 0;
  consentServer.posts = [];
  consentServer.clock = Date.parse("2026-11-28T09:00:00.000Z");
  consentServer.syncScript = null;
  consentServer.syncCalls = 0;
  consentServer.syncBodies = [];
  consentServer.deleteBodies = [];
  consentServer.rowWrites = [];
  consentServer.rowStore = {};
  consentServer.getRowFails = null;
  consentServer.fileDeletes = [];
  consentServer.filesGone = [];
  consentServer.dropAnswer = false;
  consentServer.holds = 0;
  consentServer.deleteScript = null;
  consentServer.deleteCalls = 0;
  syncStep = 0;
  deleteStep = 0;
}

let syncStep = 0;
let deleteStep = 0;
const nextDelete = () => {
  const script = consentServer.deleteScript;
  if (!script || script.length === 0) return "fail" as const;
  return script[Math.min(deleteStep++, script.length - 1)];
};
const nextSync = () => {
  const script = consentServer.syncScript;
  if (!script || script.length === 0) return null;
  return script[Math.min(syncStep++, script.length - 1)];
};

/** Seeds a row as if it had been written earlier. */
export function seedConsent(row: Partial<FakeRow> & Pick<FakeRow, "user_id" | "kind" | "version">): void {
  consentServer.clock += 1000;
  consentServer.rows.push({
    $id: `seed${consentServer.rows.length}`,
    granted: true,
    source: "welcome",
    accepted_at: new Date(consentServer.clock).toISOString(),
    ...row,
  });
}

const unreachable = () => {
  throw new TypeError("Failed to fetch");
};

const userOf = (queries: string[]) => {
  for (const raw of queries) {
    const q = JSON.parse(raw) as { method: string; attribute?: string; values?: unknown[] };
    if (q.method === "equal" && q.attribute === "user_id") return String(q.values?.[0]);
  }
  return "";
};

export const fakeBrowserClient = {
  browserAppwrite: () => ({
    databaseId: "db",
    client: { subscribe: () => () => {} },
    account: {
      createJWT: async () => {
        if (!consentServer.reachable) unreachable();
        return { jwt: "jwt-u1" };
      },
    },
    storage: {
      deleteFile: async ({ bucketId, fileId }: { bucketId: string; fileId: string }) => {
        if (!consentServer.reachable) unreachable();
        consentServer.fileDeletes.push(`${bucketId}/${fileId}`);
        if (consentServer.filesGone.includes(`${bucketId}/${fileId}`)) throw Object.assign(new Error("File not found"), { code: 404 });
        return {};
      },
    },
    tables: {
      createRow: async ({ tableId, rowId, data }: { tableId: string; rowId: string; data: Record<string, unknown> }) => {
        consentServer.rowWrites.push({ op: "create", tableId, data });
        return { $id: rowId };
      },
      updateRow: async ({ tableId, rowId, data }: { tableId: string; rowId: string; data?: Record<string, unknown> }) => {
        consentServer.rowWrites.push({ op: "update", tableId, data });
        return { $id: rowId };
      },
      deleteRow: async ({ tableId }: { tableId: string }) => {
        consentServer.rowWrites.push({ op: "delete", tableId });
        return {};
      },
      getRow: async ({ tableId, rowId }: { tableId: string; rowId: string }) => {
        if (!consentServer.reachable) unreachable();
        if (consentServer.getRowFails) throw Object.assign(new Error("refused"), { code: consentServer.getRowFails });
        const row = consentServer.rowStore[`${tableId}/${rowId}`];
        if (!row) throw Object.assign(new Error("Row with the requested ID could not be found."), { code: 404 });
        return { $id: rowId, ...row };
      },
      listRows: async ({ tableId, queries = [] }: { tableId: string; queries?: string[] }) => {
        if (!consentServer.reachable) unreachable();
        if (tableId === "health_holds") {
          const rows = Array.from({ length: consentServer.holds }, (_, i) => ({ $id: `h${i}` }));
          return { total: rows.length, rows };
        }
        if (tableId !== "consents") return { total: 0, rows: [] };
        consentServer.reads += 1;
        if (consentServer.readFails) throw Object.assign(new Error("Table with the requested ID could not be found."), { code: 404 });
        const user = userOf(queries);
        const rows = consentServer.rows.filter((r) => r.user_id === user).reverse();
        return { total: rows.length, rows };
      },
    },
  }),
};

/** Install as `globalThis.fetch`. Answers POST /api/consent for user "u1" only. */
export const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
  if (!consentServer.reachable) unreachable();
  if (url === "/api/consent/sync" && init?.method === "POST") {
    consentServer.syncCalls += 1;
    consentServer.syncBodies.push(init.body ? JSON.parse(String(init.body)) : undefined);
    const step = nextSync();
    if (step === "fail" || step === null) return new Response(JSON.stringify({ error: "failed" }), { status: 500 });
    return new Response(JSON.stringify({ status: "ok", sync: step }), { status: 200 });
  }
  if (url === "/api/consent/delete-held" && init?.method === "POST") {
    consentServer.deleteCalls += 1;
    consentServer.deleteBodies.push(init.body ? JSON.parse(String(init.body)) : undefined);
    const step = nextDelete();
    if (step === "fail") return new Response(JSON.stringify({ error: "failed" }), { status: 500 });
    if (step === "held") return new Response(JSON.stringify({ error: "consent-held" }), { status: 409 });
    return new Response(JSON.stringify({ status: "ok", ...step }), { status: 200 });
  }
  if (url !== "/api/consent" || init?.method !== "POST") return new Response("{}", { status: 404 });
  if (consentServer.refuse) {
    return new Response(JSON.stringify({ error: "invalid", reason: consentServer.refuse.reason }), { status: consentServer.refuse.status });
  }
  const body = JSON.parse(String(init.body)) as { source: string; consents: ConsentChange[] };
  consentServer.posts.push(body);
  const user = "u1";
  let written = 0;
  for (const change of body.consents) {
    const state = stateFromRows(consentServer.rows.filter((r) => r.user_id === user));
    if (!changesState(state, change)) continue;
    consentServer.clock += 1000;
    consentServer.rows.push({
      $id: `row${consentServer.rows.length}`,
      user_id: user,
      ...change,
      source: body.source,
      accepted_at: new Date(consentServer.clock).toISOString(),
    });
    written += 1;
  }
  const state = stateFromRows(consentServer.rows.filter((r) => r.user_id === user));
  if (consentServer.dropAnswer) return new Response("", { status: 504 });
  const healthChanged = written > 0 && body.consents.some((c) => c.kind === "health");
  const step = healthChanged ? nextSync() : null;
  const sync = step === null ? undefined : step === "fail" ? { direction: "withhold", complete: false } : step;
  return new Response(JSON.stringify({ status: "saved", written, state, ...(sync && { sync }) }), { status: 200 });
};
