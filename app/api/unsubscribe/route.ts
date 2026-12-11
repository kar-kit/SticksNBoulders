import { serverAppwriteConfig } from "@/appwrite/env";
import { createServerClient } from "@/appwrite/server-client";
import {
  adminEmailPrefsTables,
  applyEmailPrefsPatch,
  isMissingPrefsTable,
  readEmailPrefs,
} from "@/appwrite/documents/email-prefs-admin";
import { patchForTarget, type EmailPrefs, type PrefTarget } from "@/lib/email/prefs";
import { unsubscribeKeysFromEnv, verifyUnsubscribeToken, type UnsubscribeKey } from "@/lib/email/unsubscribe-token";
import { confirmPage, donePage, invalidPage, unavailablePage } from "@/lib/email/unsubscribe-page";
import { createRateLimiter } from "@/lib/auth/rate-limit";

/**
 * /unsubscribe (served from here; app/unsubscribe/route.ts re-exports it), the one address behind every notification email's one-click
 * link (design E3, G5; RFC 8058).
 *
 *   GET  ?t=TOKEN   a page with a button. Changes nothing, ever: mail scanners
 *                   and link previews open links, and a link that unsubscribes
 *                   on GET would unsubscribe people who never clicked.
 *   POST ?t=TOKEN   switches the token's one kind off (or the master switch,
 *                   for "all"), once. A mail provider's one-click POST
 *                   (body `List-Unsubscribe=One-Click`) and the page's own
 *                   button both land here.
 *
 * The token (lib/email/unsubscribe-token.ts) names the user and the target and
 * is signed, so nothing in the request but the token decides who or what
 * changes. Replaying a token is harmless: a switch already off is not written
 * again. Every failure to verify answers the same page, so the response says
 * nothing about why.
 *
 * It is a route handler returning HTML rather than a page, because one address
 * has to answer both GET and POST and an App Router page cannot take a POST.
 * It carries no script, sets no cookie and tells the browser not to send the
 * address on as a Referer (the token is in it).
 */

export const runtime = "nodejs";

const byAddress = createRateLimiter({ limit: 60, windowMs: 10 * 60_000 });

const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

const html = (body: string, status: number) => new Response(body, { status, headers: HEADERS });

function callerKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
}

function keys(): UnsubscribeKey[] | null {
  try {
    const found = unsubscribeKeysFromEnv();
    return found.length > 0 ? found : null;
  } catch {
    // A malformed list is a deploy mistake. Say nothing about it to a visitor.
    console.error("[unsubscribe] the signing keys are not configured correctly");
    return null;
  }
}

/** Whether the token's target is already off, so a replay writes nothing. */
function alreadyOff(prefs: EmailPrefs, target: PrefTarget): boolean {
  return target === "all" ? !prefs.on : !prefs.kinds[target];
}

export async function GET(request: Request) {
  const configured = keys();
  if (!configured) return html(unavailablePage(), 503);
  const token = new URL(request.url).searchParams.get("t");
  const verdict = verifyUnsubscribeToken(configured, token);
  if (!verdict.ok) return html(invalidPage(), 400);
  // The button posts to this same address, token included. Nothing is read or written.
  return html(confirmPage(verdict.target, `/unsubscribe?t=${token}`), 200);
}

export async function POST(request: Request) {
  if (!byAddress.check(callerKey(request)).allowed) return html(unavailablePage(), 429);
  const configured = keys();
  if (!configured) return html(unavailablePage(), 503);
  const token = new URL(request.url).searchParams.get("t");
  const verdict = verifyUnsubscribeToken(configured, token);
  if (!verdict.ok) return html(invalidPage(), 400);

  // A provider's one-click POST sends exactly this body. It gets a bare 200,
  // as the RFC asks; the page's own button gets a page.
  const oneClick = (await request.text().catch(() => "")).includes("List-Unsubscribe=One-Click");

  const config = serverAppwriteConfig();
  const ctx = { tables: adminEmailPrefsTables(createServerClient(config)), databaseId: config.databaseId, now: () => new Date() };
  try {
    const current = await readEmailPrefs(ctx, verdict.userId);
    const already = alreadyOff(current, verdict.target);
    if (!already) await applyEmailPrefsPatch(ctx, verdict.userId, patchForTarget(verdict.target), "link");
    if (oneClick) return new Response("Unsubscribed", { status: 200, headers: { ...HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
    return html(donePage(verdict.target, already), 200);
  } catch (error) {
    // Fixed lines only: no token, user id or address in a log.
    console.error(isMissingPrefsTable(error) ? "[unsubscribe] email_prefs is not applied yet" : "[unsubscribe] write failed");
    return html(unavailablePage(), 503);
  }
}
