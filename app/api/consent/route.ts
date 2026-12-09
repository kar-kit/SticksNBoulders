import { ID } from "node-appwrite";
import { NextResponse } from "next/server";
import { serverAppwriteConfig } from "@/appwrite/env";
import { createServerClient } from "@/appwrite/server-client";
// By path, not through the barrel: this module constructs the server SDK.
import { adminConsentTables, saveConsents } from "@/appwrite/documents/consent-admin";
import { adminHealthSyncStore } from "@/appwrite/documents/health-sync-admin";
import { createRateLimiter } from "@/lib/auth/rate-limit";
import { consentFlowOn } from "@/lib/legal/flag";
import { callerFrom } from "../push/caller";

/**
 * Records consent evidence (schema v28, docs/consent.md).
 *
 *   POST { source, consents: [{ kind, version, granted }] }
 *
 * The user is whoever the JWT says, never an id from the body. Kind and
 * version are checked against lib/legal/versions.ts here, not trusted from
 * the screen; `accepted_at` is the server's clock. A repeated identical grant
 * writes nothing and answers the same state, so a retry on gym wifi is safe.
 *
 * Reads do not come through here: each row is stamped readable by its owner,
 * so the gate and Me read their own rows straight from Appwrite.
 *
 * 404 while NEXT_PUBLIC_CONSENT_FLOW is off, so with the flag unset this path
 * answers exactly as it did before it existed.
 *
 * A change to the `health` consent also runs the health sync before
 * answering: withdrawing hides the athlete's stored bodyweight, notes and
 * video from their coach, granting brings them back, and the answer carries
 * `sync: { direction, complete }`. When `complete` is false the browser calls
 * POST /api/consent/sync until it is true. Deletes nothing.
 *
 * Rate limited per user and per address. Nothing here is guessable, but every
 * accepted request is a row kept for years, and an unbounded loop of
 * grant/withdraw would fill the table with noise the evidence has to be read
 * through. One person needs a handful of writes, ever.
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

const byUser = createRateLimiter({ limit: 20, windowMs: 10 * 60_000 });
const byIp = createRateLimiter({ limit: 60, windowMs: 60_000 });

const NO_STORE = { "Cache-Control": "no-store" };

function callerKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
}

/**
 * Every other method answers 404, flag on or off. Without these, Next would
 * answer a GET with 405 and an OPTIONS with 204 just because the file exists,
 * and with the flag unset this path must answer as it did before it existed.
 * A bare 404 with no body, as app/api/request-access does.
 */
const absent = () => new NextResponse(null, { status: 404 });
export { absent as GET, absent as PUT, absent as PATCH, absent as DELETE, absent as OPTIONS };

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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad-request" }, { status: 400 });
  }

  const config = serverAppwriteConfig();
  try {
    const client = createServerClient(config);
    const result = await saveConsents(
      {
        tables: adminConsentTables(client),
        databaseId: config.databaseId,
        callerId,
        now: () => new Date(),
        newId: () => ID.unique(),
        // B1: a change to the health consent also moves the athlete's stored
        // health data in or out of the coach's view (docs/health-consent-gate.md).
        health: adminHealthSyncStore(client, config, { newId: () => ID.unique(), now: () => new Date() }),
      },
      body,
    );
    if (result.status === "invalid") {
      return NextResponse.json({ error: "invalid", reason: result.reason }, { status: 400 });
    }
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) {
    // Logged rather than swallowed: a consent that silently failed to record
    // looks, to the person, exactly like one that worked.
    console.error("[consent] could not record", error);
    return NextResponse.json({ error: "failed" }, { status: 500 });
  }
}
