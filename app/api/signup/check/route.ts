import { Users } from "node-appwrite";
import { NextResponse } from "next/server";
import { serverAppwriteConfig } from "@/appwrite/env";
import { createServerClient } from "@/appwrite/server-client";
// By path, not through the barrel: see access-code-admin.ts.
import { adminAccessTables, checkAccessCode } from "@/appwrite/documents/access-code-admin";
import { normaliseAccessCode } from "@/lib/access/access-code";
import { accessCodeGateOn } from "@/lib/access/flag";
import { createRateLimiter } from "@/lib/auth/rate-limit";
import { callerKey } from "../caller-key";

/**
 * Whether an early-access code looks usable, for the sign-up popup
 * (docs/access-codes.md).
 *
 *   POST { code }
 *     -> 200 { valid: boolean }
 *      | 400 { error: "bad request" }   the body is not usable
 *      | 429 { error }                  too many attempts
 *      | 500 { error: "failed" }
 *
 * UX, never the gate. It lets the popup refuse a wrong code before somebody
 * fills in a form. A `valid: true` reserves nothing: the code is only spent by
 * POST /api/signup, which claims it atomically and is what refuses everyone
 * without one. A client that never calls this endpoint still cannot make an
 * account.
 *
 * Read-only by construction. It goes through `checkAccessCode`, which does one
 * point read and no write, so it cannot claim, release or record anything.
 *
 * Uniform refusal, like the signup route. Unknown, malformed, expired, revoked
 * and already claimed all answer `{ valid: false }`; the body does not say
 * which. This is an oracle for "is this exact code live", which is what
 * guessing a code is, so it is rate limited per caller address with the same
 * budget as the signup route (20 per ten minutes, in memory, so per instance).
 * Guesses through the two routes add up to at most 40 per address per window
 * per instance, against a keyspace of 6.6 * 10^11.
 *
 * What costs nothing is not counted: a body that is not usable is a 400, and a
 * code that cannot possibly be one (wrong length, characters outside the
 * alphabet) is `{ valid: false }` without a database read.
 *
 * 404 while the kill switch is on (NEXT_PUBLIC_ACCESS_CODE_GATE=off), so the
 * path answers as if it did not exist. Every other method answers 404 too.
 */

export const runtime = "nodejs";

const byIp = createRateLimiter({ limit: 20, windowMs: 10 * 60_000 });

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * The limiter is keyed by a caller-chosen address, so past this many keys each
 * request sweeps the expired ones, as lib/api/v1/serve.ts does. The limit is
 * untouched.
 */
const SWEEP_ABOVE = 1000;

/** Longer than any code a person could paste with its spaces. A longer string is not a code and is not read. */
const MAX_CODE_INPUT = 64;

const absent = () => new NextResponse(null, { status: 404 });
export { absent as GET, absent as PUT, absent as PATCH, absent as DELETE, absent as OPTIONS };

const bad = () => NextResponse.json({ error: "bad request" }, { status: 400, headers: NO_STORE });

export async function POST(request: Request) {
  if (!accessCodeGateOn()) return absent();

  let body: { code?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return bad();
  }
  if (typeof body !== "object" || body === null) return bad();
  if (typeof body.code !== "string" || body.code.length > MAX_CODE_INPUT) return bad();

  // Free to answer, so not counted: nothing is looked up for it.
  const code = normaliseAccessCode(body.code);
  if (!code) return NextResponse.json({ valid: false }, { headers: NO_STORE });

  if (byIp.size > SWEEP_ABOVE) byIp.sweep();
  const verdict = byIp.check(callerKey(request));
  if (!verdict.allowed) {
    return NextResponse.json(
      { error: "too many attempts" },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(verdict.retryAfterSeconds) } },
    );
  }

  try {
    const config = serverAppwriteConfig();
    const admin = createServerClient(config);
    const access = adminAccessTables(admin, new Users(admin));
    const valid = await checkAccessCode(access, config.databaseId, code);
    return NextResponse.json({ valid }, { headers: NO_STORE });
  } catch (error) {
    // Logged without the code. An outage is a 500, never `valid: false`: a
    // real code must not be called wrong because the database is down.
    console.error("[signup/check] could not check a code", error);
    return NextResponse.json({ error: "failed" }, { status: 500, headers: NO_STORE });
  }
}
