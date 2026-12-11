import { NextResponse } from "next/server";
import { serverAppwriteConfig } from "@/appwrite/env";
import { createServerClient } from "@/appwrite/server-client";
import {
  EmailPrefsBody,
  adminEmailPrefsTables,
  applyEmailPrefsPatch,
  isMissingPrefsTable,
  readEmailPrefs,
} from "@/appwrite/documents/email-prefs-admin";
import { defaultEmailPrefs } from "@/lib/email/prefs";
import { createRateLimiter } from "@/lib/auth/rate-limit";
import { callerFrom } from "../push/caller";

/**
 * A user's email switches (schema v34, docs/email-notifications.md).
 *
 *   GET            the caller's switches (every one on when they never changed one)
 *   PUT { on?, kinds? }   change any subset; answers the whole state
 *
 * The user is whoever the JWT says, never an id from the body. The table is
 * server-only, so this is the only way a session changes it. The unsubscribe
 * link (/unsubscribe) is the other writer, and it names its user in a signed
 * token instead.
 *
 * Until schema v34 is applied the table does not exist: GET answers the
 * defaults with `stored: false`, and PUT answers 503 so Me says it could not
 * save rather than pretending.
 */

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" };
const byUser = createRateLimiter({ limit: 60, windowMs: 10 * 60_000 });

function context() {
  const config = serverAppwriteConfig();
  return { tables: adminEmailPrefsTables(createServerClient(config)), databaseId: config.databaseId, now: () => new Date() };
}

export async function GET(request: Request) {
  const callerId = await callerFrom(request);
  if (!callerId) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  try {
    return NextResponse.json({ prefs: await readEmailPrefs(context(), callerId), stored: true }, { headers: NO_STORE });
  } catch (error) {
    if (isMissingPrefsTable(error)) return NextResponse.json({ prefs: defaultEmailPrefs(), stored: false }, { headers: NO_STORE });
    console.error("[email-prefs] read failed");
    return NextResponse.json({ error: "failed" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const callerId = await callerFrom(request);
  if (!callerId) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (!byUser.check(callerId).allowed) return NextResponse.json({ error: "rate-limited" }, { status: 429 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad-request" }, { status: 400 });
  }
  const parsed = EmailPrefsBody.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
  try {
    const prefs = await applyEmailPrefsPatch(context(), callerId, parsed.data, "settings");
    return NextResponse.json({ prefs, stored: true }, { headers: NO_STORE });
  } catch (error) {
    if (isMissingPrefsTable(error)) return NextResponse.json({ error: "unavailable" }, { status: 503 });
    console.error("[email-prefs] write failed");
    return NextResponse.json({ error: "failed" }, { status: 500 });
  }
}
