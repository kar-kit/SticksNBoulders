/**
 * Appwrite, faked at the network boundary, for the tests that cross the
 * best-lifts, sex and bodyweight step: /welcome's step, the card on Today and
 * the Me page. Not a test file, so vitest never runs it on its own.
 *
 * What it keeps real: `updatePrefs` REPLACES the stored object, a row stamped
 * with a `team:` role is refused unless the writer is in that team, cursor and
 * limit are honoured (the library read pages until it gets an empty page, so a
 * fake that ignores them never ends), and POST/DELETE /api/reference-max run
 * the real server rules (`setReferenceMax`, `removeReferenceMax`) over the
 * same tables.
 *
 *   vi.mock("@/appwrite/browser-client", async () => (await import("@/components/onboarding/test-kit")).fakeBrowserClient);
 *   beforeEach(() => resetServer());
 *   vi.stubGlobal("fetch", fakeFetch);
 */
import { POLICIES } from "@/appwrite/documents/policy";
import { removeReferenceMax, setReferenceMax } from "@/appwrite/documents/reference-max-admin";
import { HEALTH_CONSENT_VERSION } from "@/lib/legal/versions";

export interface Row {
  $id: string;
  $permissions: string[];
  [key: string]: unknown;
}

export const server = {
  user: { $id: "u1", name: "Joey", email: "joey@example.com" },
  prefs: {} as Record<string, unknown>,
  tables: new Map<string, Map<string, Row>>(),
  circles: new Set<string>(),
  /** Tables whose reads throw, the way a read on a train does. */
  failReads: new Set<string>(),
  /** What POST /api/reference-max answers instead of the real rule, when set. */
  maxRoute: null as null | { status: number; body: unknown },
  posts: [] as Array<Record<string, unknown>>,
  nextId: 0,
};

export const table = (id: string) => {
  if (!server.tables.has(id)) server.tables.set(id, new Map());
  return server.tables.get(id)!;
};

export function matches(row: Row, queries: string[]): boolean {
  return queries.every((raw) => {
    const q = JSON.parse(raw) as { method: string; attribute?: string; values?: unknown[] };
    if (q.method !== "equal") return true;
    return (q.values ?? []).includes(row[q.attribute!]);
  });
}

/** Honours cursor and limit too: the library read pages until it gets an empty page, so a fake that ignores them never ends. */
function page(rows: Row[], queries: string[]): Row[] {
  const parsed = queries.map((raw) => JSON.parse(raw) as { method: string; values?: unknown[] });
  const sorted = [...rows].sort((a, b) => (a.$id < b.$id ? -1 : a.$id > b.$id ? 1 : 0));
  const after = parsed.find((q) => q.method === "cursorAfter")?.values?.[0];
  const from = typeof after === "string" ? sorted.findIndex((r) => r.$id === after) + 1 : 0;
  const limit = parsed.find((q) => q.method === "limit")?.values?.[0];
  const rest = sorted.slice(from);
  return typeof limit === "number" ? rest.slice(0, limit) : rest;
}

function refuseForeignTeams(permissions: string[] = []) {
  for (const permission of permissions) {
    const team = /team:([^")/]+)/.exec(permission)?.[1];
    if (team && team !== "library" && !server.circles.has(team)) {
      throw Object.assign(new Error("Permissions must be one of (any, users, user:u1...)"), { code: 401 });
    }
  }
}

function createRowIn(tableId: string, rowId: string, data: Record<string, unknown>, permissions: string[] = []) {
  refuseForeignTeams(permissions);
  if (table(tableId).has(rowId)) throw Object.assign(new Error("Row already exists"), { code: 409 });
  const row: Row = { ...data, $id: rowId, $permissions: permissions };
  table(tableId).set(rowId, row);
  return row;
}

export const fakeBrowserClient = {
  browserAppwrite: () => ({
    databaseId: "db",
    client: { subscribe: () => () => {} },
    account: {
      get: async () => ({ ...server.user, prefs: { ...server.prefs } }),
      getPrefs: async () => ({ ...server.prefs }),
      updatePrefs: async ({ prefs }: { prefs: Record<string, unknown> }) => {
        // Appwrite's own words: "stored as is, and replaces any previous value".
        server.prefs = { ...prefs };
        return { ...server.user, prefs: server.prefs };
      },
      createJWT: async () => ({ jwt: "jwt" }),
    },
    tables: {
      getRow: async ({ tableId, rowId }: { tableId: string; rowId: string }) => {
        const row = table(tableId).get(rowId);
        if (!row) throw Object.assign(new Error("Row not found"), { code: 404 });
        return row;
      },
      listRows: async ({ tableId, queries = [] }: { tableId: string; queries?: string[] }) => {
        if (server.failReads.has(tableId)) throw new TypeError("Failed to fetch");
        const rows = page([...table(tableId).values()].filter((row) => matches(row, queries)), queries);
        return { total: rows.length, rows };
      },
      createRow: async (p: { tableId: string; rowId: string; data: Record<string, unknown>; permissions?: string[] }) =>
        createRowIn(p.tableId, p.rowId, p.data, p.permissions),
      updateRow: async (p: { tableId: string; rowId: string; data?: Record<string, unknown>; permissions?: string[] }) => {
        refuseForeignTeams(p.permissions);
        const row = table(p.tableId).get(p.rowId);
        if (!row) throw Object.assign(new Error("Row not found"), { code: 404 });
        const next = { ...row, ...p.data, $permissions: p.permissions ?? row.$permissions };
        table(p.tableId).set(p.rowId, next);
        return next;
      },
      deleteRow: async ({ tableId, rowId }: { tableId: string; rowId: string }) => {
        table(tableId).delete(rowId);
        return {};
      },
    },
    storage: {},
  }),
};

/** The route's tables, over the same fake, so the real server rules run. */
const adminTables = () => ({
  listRows: async ({ tableId, queries }: { tableId: string; queries: string[] }) => ({
    rows: [...table(tableId).values()].filter((row) => matches(row, queries)),
  }),
  getRow: async ({ tableId, rowId }: { tableId: string; rowId: string }) => {
    const row = table(tableId).get(rowId);
    if (!row) throw Object.assign(new Error("not found"), { code: 404 });
    return row as never;
  },
  writer: {
    createRow: async (p: { tableId: string; rowId: string; data: Record<string, unknown>; permissions?: string[] }) =>
      createRowIn(p.tableId, p.rowId, p.data, p.permissions) as never,
    updateRow: async () => {
      throw new Error("append-only");
    },
    deleteRow: async ({ tableId, rowId }: { tableId: string; rowId: string }) => {
      table(tableId).delete(rowId);
      return {} as never;
    },
  },
});

export async function referenceMaxRoute(method: string, url: string, body?: Record<string, unknown>): Promise<Response> {
  if (server.maxRoute) return new Response(JSON.stringify(server.maxRoute.body), { status: server.maxRoute.status });
  const caller = server.user.$id;
  if (method === "DELETE") {
    const rowId = new URL(url, "http://x").searchParams.get("id") ?? "";
    const result = await removeReferenceMax(adminTables() as never, "db", caller, rowId);
    return new Response(JSON.stringify(result), { status: result.status === "not-allowed" ? 403 : 200 });
  }
  server.posts.push(body ?? {});
  const result = await setReferenceMax(
    adminTables() as never,
    "db",
    caller,
    {
      athleteId: String(body?.athleteId ?? caller),
      exerciseId: String(body?.exerciseId ?? ""),
      kind: body?.kind as "tested" | "training",
      valueKg: Number(body?.valueKg),
      effectiveFrom: typeof body?.effectiveFrom === "string" ? body.effectiveFrom : undefined,
      ...(body?.source === "self_reported" ? { source: "self_reported" as const } : {}),
    },
    { newId: () => `max_${++server.nextId}`, now: () => new Date() },
  );
  if (result.status === "not-allowed") return new Response("{}", { status: 403 });
  if (result.status === "invalid") return new Response(JSON.stringify({ error: "invalid", reason: result.reason }), { status: 400 });
  if (result.status === "exists") return new Response(JSON.stringify({ error: "exists" }), { status: 409 });
  return new Response(JSON.stringify(result), { status: 200 });
}

const LIBRARY_PERMS = POLICIES.exercises({ athleteId: "library", isGlobal: true });
export const seedLibrary = () => {
  for (const [id, name, normalised] of [
    ["ex_squat", "Squat", "squat"],
    ["ex_bench", "Bench Press", "bench press"],
    ["ex_dead", "Deadlift", "deadlift"],
  ]) {
    table("exercises").set(id, { $id: id, $permissions: LIBRARY_PERMS, name, normalised_name: normalised, is_global: true });
  }
};

/** A max a coach or an earlier session wrote, stamped as the server stamps them. */
export const seedMax = (id: string, exercise: string, kind: string, valueKg: number, extra: Record<string, unknown> = {}) =>
  table("reference_maxes").set(id, {
    $id: id,
    $permissions: POLICIES.reference_maxes({ athleteId: "u1" }),
    athlete_id: "u1",
    exercise_id: exercise,
    kind,
    value_kg: valueKg,
    effective_from: "2026-10-01T00:00:00.000Z",
    recorded_by: "coach_ruairi",
    created_at: "2026-10-01T00:00:00.000Z",
    ...extra,
  });

export const seedHealth = (granted: boolean) =>
  table("consents").set("c1", {
    $id: "c1",
    $permissions: [],
    user_id: "u1",
    kind: "health",
    version: HEALTH_CONSENT_VERSION,
    granted,
    source: "welcome",
    accepted_at: "2026-12-10T10:00:00.000Z",
  });

export function resetServer(): void {
  server.user = { $id: "u1", name: "Joey", email: "joey@example.com" };
  server.prefs = { theme: "dark" };
  server.tables = new Map();
  server.circles = new Set();
  server.failReads = new Set();
  server.maxRoute = null;
  server.posts = [];
  server.nextId = 0;
  seedLibrary();
}

/** What `fetch` answers: the circle route and the reference-max route, the two this step uses. */
export async function fakeFetch(url: string, init?: { method?: string; body?: string }): Promise<Response> {
  if (url === "/api/circle") {
    server.circles.add(`circle_${server.user.$id}`);
    return new Response(JSON.stringify({ teamId: `circle_${server.user.$id}` }), { status: 200 });
  }
  if (url.startsWith("/api/reference-max")) {
    return referenceMaxRoute(init?.method ?? "GET", url, init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined);
  }
  return new Response("{}", { status: 404 });
}
