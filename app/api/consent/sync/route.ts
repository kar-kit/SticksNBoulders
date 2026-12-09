import { ID } from "node-appwrite";
import { NextResponse } from "next/server";
import { serverAppwriteConfig } from "@/appwrite/env";
import { createServerClient } from "@/appwrite/server-client";
// By path, not through the barrel: these modules construct the server SDK.
import { REQUEST_SYNC, noteFilesLimited, summaryOf } from "@/appwrite/documents/consent-admin";
import { adminHealthSyncStore } from "@/appwrite/documents/health-sync-admin";
import { parseFileScanCursor, syncHealthVisibility } from "@/appwrite/documents/health-sync";
import { createRateLimiter } from "@/lib/auth/rate-limit";
import { consentFlowOn } from "@/lib/legal/flag";
import { callerFrom } from "../../push/caller";

/**
 * Finishes (or re-checks) the health sync for the signed-in user
 * (docs/health-consent-gate.md).
 *
 *   POST  { cursor? }  ->  { status: "ok", sync: { direction, complete, filesLimited?, cursor? } }
 *
 * Why it exists. Changing the health consent through POST /api/consent syncs
 * as far as one request's budget allows. A large account, or a step that
 * failed, answers `complete: false`, and the browser calls this until it is
 * true. It is also what the app calls once per load for a user who does not
 * hold the consent: accounts that predate the gate have bodyweight, notes and
 * video stored with no consent record, and this is what takes them out of the
 * coach's view the first time they open the app with the flag on (the
 * operator script `npm run health:sync` does the same for everyone at once).
 *
 * The user is whoever the JWT says. The only thing read from a body is an
 * optional `cursor`, the file-scan position a previous answer returned: a
 * scan the per-request ceiling stopped answers `complete: false` with the
 * cursor, and the browser sends it back so the next request carries on
 * instead of walking the same first files (round-4 N1). A cursor decides only
 * where the walk starts; it is validated, and ownership is checked on every
 * file. The direction is decided by the consent table, never by the caller,
 * so calling this cannot make anything visible that the latest consent row
 * does not allow.
 *
 * 404 while NEXT_PUBLIC_CONSENT_FLOW is off, every method, so with the flag
 * unset this path answers as it did before it existed.
 */

export const runtime = "nodejs";
/**
 * Seconds this route may run. The health sync moves up to 60 rows per request
 * (a hold, a file re-stamp and a clear each), which is well over the platform's
 * short default when the instance is slow. A request that still runs out of
 * time has already written the consent row, and the browser reports that
 * truthfully (lib/legal/consent-store.ts `saveConsentsWithSync`).
 */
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
    const result = await syncHealthVisibility(store, callerId, { ...REQUEST_SYNC, fileCursor: parseFileScanCursor(body?.cursor) });
    noteFilesLimited("sync", result);
    // Holds left because their row now carries a different value, or is not the
    // athlete's: nothing is overwritten, so a person has to look. Logged, and
    // listed by `npm run health:sync`.
    if (result.kept > 0) console.warn(`[consent] health sync left ${result.kept} hold(s) for review`);
    return NextResponse.json({ status: "ok", sync: summaryOf(result) }, { headers: NO_STORE });
  } catch (error) {
    console.error("[consent] health sync failed", error);
    return NextResponse.json({ error: "failed" }, { status: 500 });
  }
}
