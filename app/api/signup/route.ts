import { ID, Query, Users } from "node-appwrite";
import { NextResponse } from "next/server";
import { serverAppwriteConfig } from "@/appwrite/env";
import { createServerClient } from "@/appwrite/server-client";
// By path, not through the barrel: these modules construct the server SDK and
// the barrel is imported by client code. See access-code-admin.ts.
import {
  adminAccessTables,
  claimAccessCode,
  recordClaimant,
  releaseAccessCode,
} from "@/appwrite/documents/access-code-admin";
import { adminLinkTables, linkAthleteToCoach } from "@/appwrite/documents/link-admin";
import { normaliseAccessCode } from "@/lib/access/access-code";
import { accessCodeGateOn } from "@/lib/access/flag";
import { createRateLimiter } from "@/lib/auth/rate-limit";
import { looksLikeEmail, normaliseEmail } from "@/lib/auth/method-hint";
import { MINIMUM_PASSWORD_LENGTH } from "@/lib/auth/errors";
import { afterResponse } from "@/lib/email/producers/after";
import { adminEmailOutbox } from "@/appwrite/documents/email-outbox-producer-admin";
import { emailProducersOn } from "@/lib/email/producers/flag";
import { enqueueSignupEmails } from "@/lib/email/producers/signup-events";
import { callerKey } from "./caller-key";
import { performSignup, type SignupDeps } from "./signup";

/**
 * Creates an account for someone holding an early-access code (docs/access-codes.md).
 *
 *   POST { code, email, password, name }
 *     -> 200 { status: "created", linked }
 *      | 200 { status: "invalid-code" | "email-taken" | "weak-password" }
 *      | 400 { error }            the body is not usable (an unusable or over-long email, or an unusable name, included)
 *      | 429 { error }            too many attempts
 *      | 500 { error: "failed" }
 *
 * Why a server route at all. The Appwrite project's Auth "Limit users" cap
 * refuses every PUBLIC sign-up, the browser's `account.create` and OAuth
 * included, and does not apply to the admin `Users.create`. So the cap is the
 * gate, and this route is the only door through it: it spends a code, then
 * makes the user with the API key. See signup.ts for the order and what
 * happens when a step fails.
 *
 * The only thing this route does not do is sign the person in. The password
 * passes through here once, on its way to `Users.create`, and is neither kept
 * nor logged; the client then creates its own session with
 * `createEmailPasswordSession`, as it does after the old browser sign-up.
 *
 * Unauthenticated by nature, so it is rate limited twice: per caller address,
 * which bounds code guessing, and per email, which bounds hammering one
 * address. A code is 8 characters of a 30-letter alphabet (6.6 * 10^11), so 20
 * guesses per address per ten minutes is not a search.
 *
 * Every refusal to do with the code is the same `invalid-code`: unknown,
 * malformed, expired, revoked and already claimed are indistinguishable from
 * outside.
 *
 * The gate is on by default (lib/access/flag.ts). This path answers 404 only
 * while the emergency kill switch, NEXT_PUBLIC_ACCESS_CODE_GATE=off, is set, so
 * with it set the path answers exactly as it did before it existed.
 *
 * The sign-up popup (POST /api/signup/check) is UX only. This route is the
 * enforcement: a client that never opened the popup still has to hold a code the
 * claim accepts.
 */

export const runtime = "nodejs";

const byIp = createRateLimiter({ limit: 20, windowMs: 10 * 60_000 });
const byEmail = createRateLimiter({ limit: 5, windowMs: 10 * 60_000 });

const NO_STORE = { "Cache-Control": "no-store" };

/** Appwrite's own ceilings, so an oversize value is a 400 here and not an SDK error. */
const MAX_PASSWORD_LENGTH = 256;
const MAX_NAME_LENGTH = 128;
/** The longest address SMTP allows (RFC 5321). Longer is not an address, and Appwrite refuses it with a type that reads like a weak password. */
const MAX_EMAIL_LENGTH = 254;

/**
 * The limiters are keyed by caller address and by email, both chosen by the
 * caller, so an unbounded run of distinct ones would grow the maps for the life
 * of the process. Past this many keys each request sweeps the expired ones, as
 * lib/api/v1/serve.ts does. The limits themselves are untouched.
 */
const SWEEP_ABOVE = 1000;

/**
 * Every other method answers 404, flag on or off, so the path looks absent.
 * A bare 404 with no body, as app/api/consent and app/api/request-access do.
 */
const absent = () => new NextResponse(null, { status: 404 });
export { absent as GET, absent as PUT, absent as PATCH, absent as DELETE, absent as OPTIONS };

const bad = (error: string) => NextResponse.json({ error }, { status: 400, headers: NO_STORE });

export async function POST(request: Request) {
  if (!accessCodeGateOn()) return absent();

  let body: { code?: unknown; email?: unknown; password?: unknown; name?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return bad("bad request");
  }
  if (typeof body !== "object" || body === null) return bad("bad request");
  if (typeof body.code !== "string" || typeof body.email !== "string" || typeof body.password !== "string") {
    return bad("bad request");
  }
  if (typeof body.name !== "string") return bad("invalid-name");

  // A real name, not the part of the address before the @. Appwrite's own
  // fallback for a nameless account is that local part, and the name is shown
  // to the coach and on the dashboard, so an address must never end up there.
  // Refused before anything is counted or looked up, like every shape check.
  // NFKC first, because "@" has look-alikes that fold to it ("＠", "﹫") and
  // would otherwise slip an address into the name. The folded form is the one
  // stored, so what was checked is what is kept.
  const name = body.name.normalize("NFKC").trim();
  if (name === "" || name.includes("@")) return bad("invalid-name");

  const email = normaliseEmail(body.email);
  if (email.length > MAX_EMAIL_LENGTH || !looksLikeEmail(email)) return bad("invalid-email");
  if (body.password.length > MAX_PASSWORD_LENGTH) return bad("bad request");

  // Rate limited before the code is judged. What failed the shape checks
  // above cost nothing to answer and is not counted; everything from here on
  // can reach the database, so it is.
  for (const [limiter, key] of [
    [byIp, callerKey(request)],
    [byEmail, email],
  ] as const) {
    if (limiter.size > SWEEP_ABOVE) limiter.sweep();
    const verdict = limiter.check(key);
    if (!verdict.allowed) {
      return NextResponse.json(
        { error: "too many attempts" },
        { status: 429, headers: { ...NO_STORE, "Retry-After": String(verdict.retryAfterSeconds) } },
      );
    }
  }

  // Normalised, never trusted as typed: "ea 4f7k2x9m" and "EA-4F7K2X9M" are
  // the same code, and anything outside the alphabet is not a code at all.
  // The answer for that is the same one as for a code that does not exist.
  const code = normaliseAccessCode(body.code);
  if (!code) return NextResponse.json({ status: "invalid-code" }, { headers: NO_STORE });

  // Before the claim, not after: a password Appwrite would refuse is known
  // from its length alone, and refusing it here saves a claim and a release.
  if (body.password.length < MINIMUM_PASSWORD_LENGTH) {
    return NextResponse.json({ status: "weak-password" }, { headers: NO_STORE });
  }

  try {
    const config = serverAppwriteConfig();
    const admin = createServerClient(config);
    const users = new Users(admin);
    const access = adminAccessTables(admin, users);
    const links = adminLinkTables(admin, users);
    // Notification emails (design 1a, 1b). Off unless EMAIL_OUTBOX_PRODUCERS=on, so
    // nothing here touches a table that schema v34 may not have created yet.
    const outbox = emailProducersOn() ? adminEmailOutbox(admin, config.databaseId) : null;
    const log = (message: string, error?: unknown) => (error === undefined ? console.error(message) : console.error(message, error));
    const deps: SignupDeps = {
      claim: (typed) => claimAccessCode(access, config.databaseId, typed),
      release: (claimed) => releaseAccessCode(access, config.databaseId, claimed),
      createUser: async (input) => ({
        userId: (await users.create({ userId: ID.unique(), ...input })).$id,
      }),
      findUser: async (address) => {
        const { users: found } = await users.list({ queries: [Query.equal("email", address), Query.limit(1)] });
        return found.length > 0 ? { userId: found[0].$id } : null;
      },
      recordClaimant: (claimed, userId) => recordClaimant(access, config.databaseId, claimed, userId),
      link: (userId, coachId) => linkAthleteToCoach(links, config.databaseId, userId, coachId),
      log,
      onCreated: outbox
        ? (event) => afterResponse(() => enqueueSignupEmails(outbox, { ...event, now: new Date() }, log))
        : undefined,
    };

    const result = await performSignup(deps, { code, email, password: body.password, name: name.slice(0, MAX_NAME_LENGTH) });
    // Appwrite's own refusal of the address, after the claim was released: the
    // same 400 as the shape check above, not a 200 the client reads as a result.
    if (result.status === "invalid-email") return bad("invalid-email");
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) {
    // Logged, never the body: it holds a password.
    console.error("[signup] could not create the account", error);
    return NextResponse.json({ error: "failed" }, { status: 500, headers: NO_STORE });
  }
}
