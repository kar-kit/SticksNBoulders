import { ID } from "node-appwrite";
import { NextResponse } from "next/server";
import { serverAppwriteConfig } from "@/appwrite/env";
import { createServerClient } from "@/appwrite/server-client";
// By path, not through the barrel: these modules construct the server SDK.
import { REQUEST_SYNC, noteFilesLimited } from "@/appwrite/documents/consent-admin";
import { adminHealthSyncStore } from "@/appwrite/documents/health-sync-admin";
import { pruneHeldHealth } from "@/appwrite/documents/health-prune";
import { parseFileScanCursor, syncHealthVisibility, type FileScanCursor } from "@/appwrite/documents/health-sync";
import { createRateLimiter } from "@/lib/auth/rate-limit";
import { consentFlowOn } from "@/lib/legal/flag";
import { callerFrom } from "../../push/caller";

/**
 * "Delete what's held now" (docs/health-consent-gate.md, the hold limit).
 *
 *   POST  { cursor? }  ->  { status: "ok", complete, removed, cursor? }   |   409 { error: "consent-held" }
 *
 * Permanently deletes the signed-in athlete's held bodyweight, notes, sick-day
 * notes, replies and clips without waiting for the 90 days. Only while they do
 * not hold the health consent: with it held nothing is held, and the route
 * refuses rather than delete live data.
 *
 * The withhold pass runs first, every call, and `complete` stays false until
 * it has finished. Deleting only what is already withheld is what makes this
 * safe, so an account the sync has not reached (a note or weigh-in still
 * shared with the coach) must be withheld before anything is deleted; if this
 * answered "done" without that, the athlete would be told their data was gone
 * while the coach could still read it. The user is whoever the JWT says, and nothing in a body is
 * read. One request deletes up to REQUEST_SYNC.budget items; the browser calls again
 * while `complete` is false. A file scan the per-request ceiling stopped is
 * not complete either: the answer carries a `cursor` (the withhold pass's, or
 * the delete pass's) and the browser sends it back, so each call carries on
 * rather than walking the same first files again. A call that carries a
 * delete cursor skips the withhold pass's file scan (it finished earlier in
 * the same run, and the delete only touches what is withheld).
 *
 * 404 while NEXT_PUBLIC_CONSENT_FLOW is off, every method, as the sync route.
 */

export const runtime = "nodejs";
/** Seconds this route may run; see app/api/consent/sync/route.ts. */
export const maxDuration = 60;

const byUser = createRateLimiter({ limit: 30, windowMs: 10 * 60_000 });
const byIp = createRateLimiter({ limit: 120, windowMs: 60_000 });

const NO_STORE = { "Cache-Control": "no-store" };

const absent = () => new NextResponse(null, { status: 404 });
export { absent as GET, absent as PUT, absent as PATCH, absent as DELETE, absent as OPTIONS };

function callerKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
}

export async function POST(request: Request) {
  if (!consentFlowOn()) return absent();

  const callerId = await callerFrom(request);
  if (!callerId) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });

  for (const [limiter, key] of [
    [byUser, callerId],
    [byIp, callerKey(request)],
  ] as const) {
    const verdict = limiter.check(key);
    if (!verdict.allowed) {
      return NextResponse.json(
        { error: "too-many-requests" },
        { status: 429, headers: { "Retry-After": String(verdict.retryAfterSeconds) } },
      );
    }
  }

  const config = serverAppwriteConfig();
  try {
    const store = adminHealthSyncStore(createServerClient(config), config, { newId: () => ID.unique(), now: () => new Date() });
    const body = (await request.json().catch(() => null)) as { cursor?: unknown } | null;
    const cursor = parseFileScanCursor(body?.cursor);
    const deleting = cursor?.direction === "prune";
    // An empty withhold cursor means "every bucket already read": the rows are
    // still checked, the file scan is not repeated.
    const withholdFrom: FileScanCursor | null = deleting ? { direction: "withhold", buckets: {} } : cursor;
    const sync = await syncHealthVisibility(store, callerId, { ...REQUEST_SYNC, fileCursor: withholdFrom });
    noteFilesLimited("delete-held sync", sync);
    if (sync.consentHeld) return NextResponse.json({ error: "consent-held" }, { status: 409, headers: NO_STORE });
    if (!sync.complete) {
      // Not everything is withheld yet: delete nothing, and say there is more to do.
      console.info(`[consent] athlete asked to delete held health data; withholding first, not finished (${sync.failures} failure(s))`);
      return NextResponse.json({ status: "ok", complete: false, removed: false, ...(sync.fileCursor ? { cursor: sync.fileCursor } : {}) }, { headers: NO_STORE });
    }
    const result = await pruneHeldHealth(store, callerId, { now: new Date(), force: true, budget: REQUEST_SYNC.budget, maxFilePages: REQUEST_SYNC.maxFilePages, fileCursor: deleting ? cursor : null });
    noteFilesLimited("delete-held", result);
    if (result.refused === "consent-held") return NextResponse.json({ error: "consent-held" }, { status: 409, headers: NO_STORE });
    // Counts go to the log; the browser is told only whether anything went.
    console.info(`[consent] athlete deleted held health data: ${result.holds} hold(s), ${result.bodyweight} weigh-in(s), ${result.comments} reply(ies), ${result.files} file(s)${result.complete ? "" : " (not finished)"}`);
    const removed = result.holds + result.bodyweight + result.comments + result.files > 0;
    return NextResponse.json({ status: "ok", complete: result.complete, removed, ...(result.fileCursor ? { cursor: result.fileCursor } : {}) }, { headers: NO_STORE });
  } catch (error) {
    console.error("[consent] deleting held health data failed", error);
    return NextResponse.json({ error: "failed" }, { status: 500 });
  }
}
