import { NextResponse } from "next/server";
import { createRateLimiter } from "@/lib/auth/rate-limit";
import { publicSiteOn } from "@/lib/marketing/flag";
import { storeLead } from "@/lib/marketing/lead-sink";
import { parseLead } from "@/lib/marketing/leads";

/**
 * POST /api/request-access: the public page's sign-up.
 *
 * Unauthenticated by design, so it is stingy: validated before it spends any
 * rate-limit budget, limited per caller, a hidden field that traps scripts,
 * and it never echoes what it stored. A duplicate address is stored again
 * rather than reported, so the form cannot be used to ask "is this person
 * already on the list". The limiter is in-memory, which holds for one instance
 * (see lib/auth/rate-limit.ts).
 */

export const runtime = "nodejs";

const byIp = createRateLimiter({ limit: 5, windowMs: 10 * 60_000 });

function callerKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
}

export async function POST(request: Request) {
  if (!publicSiteOn()) return new NextResponse(null, { status: 404 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid" }, { status: 400 });
  }

  const parsed = parseLead(body);
  if (parsed.kind === "invalid") return NextResponse.json({ error: parsed.field }, { status: 400 });
  // Looks like a success to the script, costs it nothing, stores nothing.
  if (parsed.kind === "bot") return NextResponse.json({ ok: true });

  const limit = byIp.check(callerKey(request));
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "rate-limited" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  try {
    const result = await storeLead(parsed.lead);
    if (result === "unconfigured") return NextResponse.json({ error: "unavailable" }, { status: 503 });
  } catch (error) {
    console.error("request-access: could not store a lead", error);
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}
