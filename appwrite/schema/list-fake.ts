/**
 * A stand-in for how a real Appwrite list answers, for tests: 25 items unless
 * a limit is asked for, honouring `limit` and `offset`, and reporting the true
 * `total`. The unlimited-call bug cannot be seen against a fake that returns
 * everything, which is what the other fakes in this repo do.
 */

export const FAKE_DEFAULT_LIMIT = 25;

/** Reads one number out of a query string, in either the JSON or the call form. */
function numberFor(queries: readonly string[], method: "limit" | "offset"): number | undefined {
  for (const query of queries) {
    try {
      const parsed = JSON.parse(query) as { method?: string; values?: unknown[] };
      if (parsed.method === method && typeof parsed.values?.[0] === "number") return parsed.values[0];
    } catch {
      const match = new RegExp(`^${method}\\((\\d+)\\)$`).exec(query);
      if (match) return Number(match[1]);
    }
  }
  return undefined;
}

export function fakeListPage<T>(all: readonly T[], queries: readonly string[] = []): { total: number; items: T[] } {
  const limit = numberFor(queries, "limit") ?? FAKE_DEFAULT_LIMIT;
  const offset = numberFor(queries, "offset") ?? 0;
  return { total: all.length, items: all.slice(offset, offset + limit) };
}
