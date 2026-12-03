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
  syncScript: Array<{ direction: "withhold" | "restore"; complete: boolean } | "fail"> | null;
  /** Calls to POST /api/consent/sync. */
  syncCalls: number;
  /** Rows the athlete's browser wrote (B1's gate wraps these). */
  rowWrites: Array<{ op: "create" | "update" | "delete"; tableId: string; data?: Record<string, unknown> }>;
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
  rowWrites: [] as ConsentServer["rowWrites"],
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
  consentServer.rowWrites = [];
  syncStep = 0;
}

let syncStep = 0;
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
      listRows: async ({ tableId, queries = [] }: { tableId: string; queries?: string[] }) => {
        if (!consentServer.reachable) unreachable();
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
    const step = nextSync();
    if (step === "fail" || step === null) return new Response(JSON.stringify({ error: "failed" }), { status: 500 });
    return new Response(JSON.stringify({ status: "ok", sync: step }), { status: 200 });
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
  const healthChanged = written > 0 && body.consents.some((c) => c.kind === "health");
  const step = healthChanged ? nextSync() : null;
  const sync = step === null ? undefined : step === "fail" ? { direction: "withhold", complete: false } : step;
  return new Response(JSON.stringify({ status: "saved", written, state, ...(sync && { sync }) }), { status: 200 });
};
