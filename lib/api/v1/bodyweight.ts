import { Query } from "appwrite";
import { authenticRows } from "@/appwrite/documents/provenance";
import { AVERAGE_DAYS, dayDate, trend, type BodyweightEntry } from "@/lib/bodyweight/bodyweight";
import { DEFAULT_UNITS } from "@/lib/profile/profile";
import { failure, ok, ownProfile, rowOrNull, type ApiResult, type ReadContext } from "./context";

/**
 * GET /api/v1/bodyweight (F29, Powerlifting HQ ask 4 Dec 2026): the owner's
 * own weigh-ins, as the Bodyweight screen has them.
 *
 * Entries are newest first by the day they refer to (`measured_on`), not by
 * when they were typed, which is how the screen and the chart order them. Each
 * is one day, YYYY-MM-DD, and one weight in kilograms: the app stores
 * kilograms whatever the display preference says.
 *
 * `latest` and `trend` are the app's own `trend()` over the newest weigh-ins,
 * so the seven-day average here is the number the screen shows (a mean of
 * whatever falls in the window, `count` saying how many that was). They
 * ignore `from`/`to`/`cursor`: asking for October does not change what the
 * latest weigh-in is. `trend` is null when the last weigh-in is older than the
 * window, as on the screen.
 *
 * Only weigh-ins the owner wrote, as the app reads them: a forged row moves a
 * DOTS score, so it moves nothing here either.
 */

export const BODYWEIGHT_DEFAULT_LIMIT = 30;
export const BODYWEIGHT_MAX_LIMIT = 100;
/** The query parameters /bodyweight accepts. Also what the audit line keeps. */
export const BODYWEIGHT_PARAMS = ["from", "to", "limit", "cursor"] as const;

/** Newest weigh-ins read for `latest` and `trend`: two seven-day windows of daily weigh-ins, with room to spare. */
const RECENT = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A calendar day that is real ("2026-02-30" is not), or null. */
const day = (value: string): string | null => (dayDate(value) ? value : null);

const nextDay = (value: string): string => new Date(Date.parse(`${value}T00:00:00.000Z`) + DAY_MS).toISOString().slice(0, 10);

export type ListQuery = { from: string | null; to: string | null; limit: number; cursor: string | null };

/** `from` and `to` are days, both included: `to=2026-11-10` has the 10th in it. */
export function parseListQuery(params: URLSearchParams): ListQuery | { error: string } {
  const from = params.get("from");
  const to = params.get("to");
  const limitRaw = params.get("limit");
  const cursor = params.get("cursor");
  if (from !== null && !day(from)) return { error: "invalid_from" };
  if (to !== null && !day(to)) return { error: "invalid_to" };
  if (from && to && from > to) return { error: "invalid_range" };
  let limit = BODYWEIGHT_DEFAULT_LIMIT;
  if (limitRaw !== null) {
    if (!/^\d{1,3}$/.test(limitRaw)) return { error: "invalid_limit" };
    limit = Number(limitRaw);
    if (limit < 1 || limit > BODYWEIGHT_MAX_LIMIT) return { error: "invalid_limit" };
  }
  if (cursor !== null && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(cursor)) return { error: "invalid_cursor" };
  return { from, to, limit, cursor };
}

type Raw = { $id: string } & Record<string, unknown>;

/** A weigh-in the owner wrote, or null: no weight, no day or a day that does not exist cannot be plotted or averaged. */
function toEntry(row: Raw): BodyweightEntry | null {
  const weightKg = typeof row.weight_kg === "number" && Number.isFinite(row.weight_kg) ? row.weight_kg : null;
  const measuredOn = typeof row.measured_on === "string" ? row.measured_on : "";
  if (weightKg === null || !day(measuredOn)) return null;
  return {
    id: row.$id,
    athleteId: typeof row.athlete_id === "string" ? row.athlete_id : "",
    weightKg,
    measuredOn,
    recordedAt: typeof row.recorded_at === "string" ? row.recorded_at : "",
  };
}

/** `recordedAt` as an ISO instant, like every other timestamp this API returns (Appwrite stores it with a +00:00 offset). Null if unreadable. */
const instant = (value: string): string | null => {
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
};

const shape = (entry: BodyweightEntry) => ({
  id: entry.id,
  measuredOn: entry.measuredOn,
  weightKg: entry.weightKg,
  recordedAt: instant(entry.recordedAt),
});

const own = (ctx: ReadContext, rows: Raw[]): BodyweightEntry[] =>
  authenticRows("bodyweight_entries", rows)
    .filter((row) => row.athlete_id === ctx.ownerId)
    .map((row) => toEntry(row as Raw))
    .filter((entry): entry is BodyweightEntry => entry !== null);

export async function listBodyweight(ctx: ReadContext): Promise<ApiResult> {
  const query = parseListQuery(ctx.url.searchParams);
  if ("error" in query) return failure(400, query.error);
  if (query.cursor) {
    // The owner's row, authentic or not: the cursor is the last row read, and
    // a forgery that ends a page must not make the next page a 400.
    const at = await rowOrNull(ctx, "bodyweight_entries", query.cursor);
    if (!at || at.athlete_id !== ctx.ownerId) return failure(400, "invalid_cursor");
  }

  const [page, recent, profile] = await Promise.all([
    ctx.tables.listRows({
      databaseId: ctx.databaseId,
      tableId: "bodyweight_entries",
      queries: [
        Query.equal("athlete_id", ctx.ownerId),
        ...(query.from ? [Query.greaterThanEqual("measured_on", query.from)] : []),
        ...(query.to ? [Query.lessThan("measured_on", nextDay(query.to))] : []),
        Query.orderDesc("measured_on"),
        // One more than asked, to know whether there is a next page without
        // a second round trip.
        Query.limit(query.limit + 1),
        ...(query.cursor ? [Query.cursorAfter(query.cursor)] : []),
      ],
    }),
    ctx.tables.listRows({
      databaseId: ctx.databaseId,
      tableId: "bodyweight_entries",
      queries: [Query.equal("athlete_id", ctx.ownerId), Query.orderDesc("measured_on"), Query.limit(RECENT)],
    }),
    ownProfile(ctx),
  ]);
  const raw = page.rows.slice(0, query.limit);
  // The cursor is the last row read, authentic or not, so a forged row the
  // filter drops can never stall the pages behind it.
  const nextCursor = page.rows.length > query.limit ? (raw.at(-1)?.$id ?? null) : null;

  const entries = own(ctx, raw);
  const newest = own(ctx, recent.rows);
  // The server has no phone, so "today" is the UTC day. A weigh-in dated
  // ahead of it still anchors the window, as `trend` does on the screen.
  const summary = trend(newest, AVERAGE_DAYS, ctx.now.toISOString().slice(0, 10));

  return ok({
    units: profile?.units ?? DEFAULT_UNITS,
    asOf: ctx.now.toISOString(),
    latest: newest[0] ? shape(newest[0]) : null,
    trend: summary
      ? { windowDays: AVERAGE_DAYS, averageKg: summary.average.kg, averageCount: summary.average.count, changeKg: summary.changeKg }
      : null,
    entries: entries.map(shape),
    nextCursor,
  });
}
