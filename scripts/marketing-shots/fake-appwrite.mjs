/**
 * An in-memory Appwrite, answered at the network boundary.
 *
 * Nothing here talks to a real server. Every request the browser makes to the
 * Appwrite host is answered from the fixture tables by `page.route`; a request
 * this file does not explicitly fake is ABORTED (never continued), and the
 * capture script asserts at the end that nothing slipped past.
 *
 * Marketing screenshots only. Nothing in the app imports this.
 */

const DEFAULT_LIMIT = 25;

const cmp = (a, b) => {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  return a < b ? -1 : 1;
};

function matches(row, q) {
  if (q.method === "and") return (q.values ?? []).every((sub) => matches(row, sub));
  if (q.method === "or") return (q.values ?? []).some((sub) => matches(row, sub));
  const value = row[q.attribute];
  const operand = q.values?.[0];
  const has = value !== null && value !== undefined;
  switch (q.method) {
    case "equal":
      return q.values.includes(value);
    case "notEqual":
      return !q.values.includes(value);
    case "isNotNull":
      return has;
    case "isNull":
      return !has;
    case "greaterThan":
      return has && cmp(value, operand) > 0;
    case "greaterThanEqual":
      return has && cmp(value, operand) >= 0;
    case "lessThan":
      return has && cmp(value, operand) < 0;
    case "lessThanEqual":
      return has && cmp(value, operand) <= 0;
    case "between":
      return has && cmp(value, q.values[0]) >= 0 && cmp(value, q.values[1]) <= 0;
    case "startsWith":
      return typeof value === "string" && value.startsWith(String(operand));
    case "contains":
      return Array.isArray(value) ? value.includes(operand) : typeof value === "string" && value.includes(String(operand));
    case "search":
      return typeof value === "string" && String(operand).toLowerCase().split(/\s+/).every((w) => value.toLowerCase().includes(w));
    default:
      throw new Error(`fake-appwrite: unsupported filter ${q.method}`);
  }
}

const CONTROL = new Set(["orderAsc", "orderDesc", "limit", "offset", "cursorAfter", "cursorBefore", "select"]);
const FILTERS = new Set([
  "equal", "notEqual", "isNotNull", "isNull", "greaterThan", "greaterThanEqual", "lessThan",
  "lessThanEqual", "between", "startsWith", "contains", "search", "and", "or",
]);

export function runQuery(all, parsed) {
  let rows = [...all];
  for (const q of parsed) {
    if (FILTERS.has(q.method)) rows = rows.filter((row) => matches(row, q));
    else if (!CONTROL.has(q.method)) throw new Error(`fake-appwrite: unsupported query ${q.method}`);
  }
  const orders = parsed.filter((q) => q.method === "orderAsc" || q.method === "orderDesc");
  rows.sort((a, b) => {
    for (const o of orders) {
      const c = cmp(a[o.attribute], b[o.attribute]);
      if (c !== 0) return o.method === "orderAsc" ? c : -c;
    }
    return cmp(a.$id, b.$id);
  });
  const total = rows.length;
  const cursor = parsed.find((q) => q.method === "cursorAfter")?.values?.[0];
  if (cursor !== undefined) {
    const at = rows.findIndex((r) => r.$id === cursor);
    rows = at < 0 ? [] : rows.slice(at + 1);
  }
  const offset = Number(parsed.find((q) => q.method === "offset")?.values?.[0] ?? 0);
  if (offset) rows = rows.slice(offset);
  const limit = Number(parsed.find((q) => q.method === "limit")?.values?.[0] ?? DEFAULT_LIMIT);
  rows = rows.slice(0, limit);
  const select = parsed.find((q) => q.method === "select")?.values;
  if (select) {
    rows = rows.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => k.startsWith("$") || select.includes(k))));
  }
  return { total, rows };
}

const json = (route, status, body, cors) =>
  route.fulfill({ status, contentType: "application/json", headers: cors, body: JSON.stringify(body) });

/**
 * Installs the fake on a browser context.
 *
 * @param context   Playwright BrowserContext
 * @param opts.appwriteHost  e.g. "appwrite.jp-homelab.work"
 * @param opts.appOrigin     e.g. "http://127.0.0.1:3101"
 * @param opts.db            { tableId: [row, ...] }  rows carry $id and columns
 * @param opts.user          the signed-in account (with prefs)
 * @param opts.posterPng     Buffer served for storage views (clip posters)
 * @param opts.apiRoutes     { "/api/clip": (req) => ({status, json}) } fakes for the app's own routes
 * @param opts.onWrite       optional hook (tableId, op, row)
 */
export async function installFakeAppwrite(context, opts) {
  const { appwriteHost, appOrigin, db, user } = opts;
  const stats = { fulfilled: 0, aborted: 0, abortedList: [], appApiFulfilled: 0, appApiAborted: [], external: [], seenAppwrite: 0, ws: 0, writes: 0 };
  const now = () => new Date().toISOString();
  const cors = (origin) => ({
    "access-control-allow-origin": origin || appOrigin,
    "access-control-allow-credentials": "true",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "access-control-expose-headers": "x-fallback-cookies",
  });
  const sys = (tableId, row) => ({
    $sequence: 1,
    $tableId: tableId,
    $databaseId: "sticksnboulders",
    $createdAt: row.$createdAt ?? now(),
    $updatedAt: row.$updatedAt ?? now(),
    $permissions: [],
    ...row,
  });

  // 1. Catch-all, registered FIRST so it is consulted LAST: anything that is
  //    neither the app origin nor the Appwrite host is aborted and recorded.
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === appOrigin || url.protocol === "data:" || url.protocol === "blob:") return route.fallback();
    stats.external.push(url.origin + url.pathname);
    return route.abort("blockedbyclient");
  });

  // 2. The app's own API routes. They run server-side against the real
  //    Appwrite, so none may reach the server: each is faked or aborted.
  await context.route(`${appOrigin}/api/**`, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const fake = opts.apiRoutes?.[path];
    if (!fake) {
      stats.appApiAborted.push(`${req.method()} ${path}${process.env.SNB_DEBUG ? " " + (req.postData() ?? "").slice(0, 200) : ""}`);
      return route.abort("blockedbyclient");
    }
    stats.appApiFulfilled += 1;
    const out = await fake(req);
    return route.fulfill({ status: out.status ?? 200, contentType: "application/json", body: JSON.stringify(out.json ?? {}) });
  });

  // 3. The Appwrite host.
  await context.route(`https://${appwriteHost}/**`, async (route) => {
    const req = route.request();
    stats.seenAppwrite += 1;
    const url = new URL(req.url());
    const method = req.method();
    const origin = req.headers()["origin"];
    const headers = cors(origin);
    const path = url.pathname.replace(/^\/v1/, "");
    const abort = () => {
      stats.aborted += 1;
      stats.abortedList.push(`${method} ${path}`);
      return route.abort("blockedbyclient");
    };
    const ok = (status, body) => {
      stats.fulfilled += 1;
      return json(route, status, body, headers);
    };

    if (method === "OPTIONS") {
      stats.fulfilled += 1;
      return route.fulfill({ status: 204, headers });
    }

    try {
      if (method === "GET" && path === "/account") return ok(200, user);
      if (method === "GET" && path === "/account/prefs") return ok(200, user.prefs);
      if (method === "PATCH" && path === "/account/prefs") {
        const body = req.postDataJSON?.() ?? {};
        user.prefs = { ...user.prefs, ...(body.prefs ?? {}) };
        return ok(200, user);
      }
      if (method === "POST" && path === "/account/jwts") return ok(201, { jwt: "marketing-fixture-jwt" });

      let m = path.match(/^\/teams\/([^/]+)$/);
      if (method === "GET" && m) return ok(200, { $id: m[1], name: m[1], total: 2, $createdAt: now(), $updatedAt: now(), prefs: {} });

      m = path.match(/^\/tablesdb\/[^/]+\/tables\/([^/]+)\/rows$/);
      if (m && method === "GET") {
        const tableId = m[1];
        if (!(tableId in db)) return abort();
        const raw = [...url.searchParams.entries()].filter(([k]) => k.startsWith("queries"));
        const parsed = raw.map(([, v]) => JSON.parse(v));
        const { total, rows } = runQuery(db[tableId], parsed);
        return ok(200, { total, rows: rows.map((r) => sys(tableId, r)) });
      }
      m = path.match(/^\/tablesdb\/[^/]+\/tables\/([^/]+)\/rows\/([^/]+)$/);
      if (m && method === "GET") {
        const row = db[m[1]]?.find((r) => r.$id === m[2]);
        if (!row) return ok(404, { message: "Row not found", code: 404, type: "row_not_found" });
        return ok(200, sys(m[1], row));
      }
      // Writes the offline queue makes while a session is on screen. Kept in
      // memory so the optimistic view matches; never leaves the page.
      m = path.match(/^\/tablesdb\/[^/]+\/tables\/([^/]+)\/rows(?:\/([^/]+))?$/);
      if (m && (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE")) {
        const [, tableId, rowId] = m;
        if (!(tableId in db)) return abort();
        const body = req.postDataJSON?.() ?? {};
        stats.writes += 1;
        if (method === "DELETE") {
          db[tableId] = db[tableId].filter((r) => r.$id !== rowId);
          stats.fulfilled += 1;
          return route.fulfill({ status: 204, headers });
        }
        const id = rowId ?? body.rowId;
        const existing = db[tableId].find((r) => r.$id === id);
        const next = { ...(existing ?? { $id: id }), ...(body.data ?? {}), ...(body.permissions ? { $permissions: body.permissions } : {}) };
        db[tableId] = [...db[tableId].filter((r) => r.$id !== id), next];
        return ok(method === "POST" ? 201 : 200, sys(tableId, next));
      }

      // Storage: clip posters and avatars. Both are faked with the one neutral frame.
      if (method === "GET" && /^\/storage\/buckets\/[^/]+\/files\/[^/]+\/(view|preview|download)$/.test(path)) {
        if (!opts.posterPng) return abort();
        stats.fulfilled += 1;
        return route.fulfill({ status: 200, contentType: "image/png", headers, body: opts.posterPng });
      }
    } catch (error) {
      console.error("fake-appwrite error:", error.message, method, path);
    }
    return abort();
  });

  // 4. Realtime. The socket is mocked end to end: it opens, nothing is ever
  //    delivered, and no connection is made to any server.
  await context.routeWebSocket(new RegExp(`^wss://${appwriteHost.replace(/\./g, "\\.")}/`), () => {
    stats.ws += 1;
  });

  return stats;
}
