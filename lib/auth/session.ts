"use client";

import { OAuthProvider } from "appwrite";
import { browserAppwrite } from "@/appwrite/browser-client";
import { forgetCircle } from "./circle";
import { forgetProfile } from "@/lib/profile/profile-store";
import { forgetAvatars } from "@/lib/profile/avatar-cache";
import { forgetPosters } from "@/lib/video/poster-cache";
import { detachQueue } from "@/lib/offline/client";
import { forgetPushDevice } from "@/lib/push/push-store";
import { MINIMUM_PASSWORD_LENGTH, toAuthFailure, type AuthFailure, type OAuthProviderName } from "./errors";
import { normaliseEmail } from "./method-hint";
import { normaliseAccessCode } from "@/lib/access/access-code";
import { exchangeErrorKind, oauthReturnUrls, type OAuthErrorKind } from "./oauth";

/**
 * Sign in, sign up, sign out.
 *
 * Sessions are deliberately long and refreshed silently. An athlete signed out
 * mid-workout stops, fails to sign in one-handed, and opens Strong instead --
 * which is the failure that empties the coach's data.
 */

export type AuthResult<T> = { ok: true; value: T } | { ok: false; failure: AuthFailure };

async function attempt<T>(fn: () => Promise<T>): Promise<AuthResult<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return { ok: false, failure: toAuthFailure(error) };
  }
}

export async function signInWithPassword(email: string, password: string) {
  const { account } = browserAppwrite();
  return attempt(() =>
    account.createEmailPasswordSession({ email: normaliseEmail(email), password }),
  );
}

export async function signUpWithPassword(email: string, password: string, name: string) {
  const { account } = browserAppwrite();
  const normalised = normaliseEmail(email);
  return attempt(async () => {
    const { ID } = await import("appwrite");
    await account.create({ userId: ID.unique(), email: normalised, password, name });
    // Straight into the app: making someone sign in again immediately after
    // creating an account is friction for nothing.
    return account.createEmailPasswordSession({ email: normalised, password });
  });
}

/**
 * Sign-up with the early-access gate on (lib/access/flag.ts).
 *
 * The account is made by POST /api/signup, with the API key, because the
 * project's user cap refuses `account.create` from the browser; that cap IS the
 * gate. The session is then created here exactly as `signUpWithPassword` does,
 * so everything after it is unchanged.
 *
 * Every refusal comes back as an `AuthFailure`, so the form's one error slot
 * handles it like the rest. `account-created` is the one that is not a plain
 * refusal: the account exists and the code is spent, so a second submit of the
 * same form can only say "invalid code". The form turns it into a sign-in.
 */
export async function signUpWithAccessCode(code: string, email: string, password: string, name: string) {
  const { account } = browserAppwrite();
  const normalised = normaliseEmail(email);

  const created = await attempt<AuthFailure | null>(async () => {
    const response = await fetch("/api/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, email: normalised, password, name }),
    });
    if (response.status === 429) return { kind: "rate-limited" };
    if (response.status === 400) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (body.error === "invalid-email") return { kind: "invalid-email" };
      if (body.error === "invalid-name") return { kind: "invalid-name" };
    }
    if (!response.ok) return { kind: "unknown", message: "Something went wrong. Try again." };

    const body = (await response.json()) as { status?: string };
    switch (body.status) {
      case "created":
        return null;
      case "invalid-code":
        return { kind: "invalid-code" };
      case "email-taken":
        return { kind: "email-taken" };
      case "weak-password":
        return { kind: "weak-password", minimumLength: MINIMUM_PASSWORD_LENGTH };
      default:
        return { kind: "unknown", message: "Something went wrong. Try again." };
    }
  });
  if (!created.ok) return created;
  if (created.value) return { ok: false, failure: created.value } satisfies AuthResult<never>;

  const session = await attempt(() => account.createEmailPasswordSession({ email: normalised, password }));
  // Offline here is still "the account exists": the sign-up half has already
  // happened, so the honest message is the one about signing in.
  if (!session.ok) return { ok: false, failure: { kind: "account-created" } } satisfies AuthResult<never>;
  return session;
}

/**
 * Asks the server whether an early-access code looks usable, for the sign-up
 * popup (POST /api/signup/check).
 *
 * `value: true` is a courtesy and nothing more. It reserves nothing, and the
 * code is only spent by POST /api/signup; a client that skips this call, or
 * lies about its answer, still cannot make an account.
 *
 * Something that cannot be a code is `false` here without a request, so a
 * typo costs the person nothing and the server's rate limit nothing. Every
 * reason a code can be refused (unknown, expired, revoked, used) is the same
 * `false`. A failure to find out (offline, rate limited, a server error) is
 * `ok: false`, never `value: false`: telling someone their real code is wrong
 * because the network dropped would send them to their coach for nothing.
 */
export async function verifyAccessCode(code: string): Promise<AuthResult<boolean>> {
  const normalised = normaliseAccessCode(code);
  if (normalised === null) return { ok: true, value: false };

  return attempt<boolean>(async () => {
    const response = await fetch("/api/signup/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: normalised }),
    });
    if (response.status === 429) throw Object.assign(new Error("too many attempts"), { code: 429 });
    if (!response.ok) throw Object.assign(new Error("Something went wrong. Try again."), { code: response.status });
    const body = (await response.json()) as { valid?: unknown };
    if (typeof body.valid !== "boolean") throw new Error("Something went wrong. Try again.");
    return body.valid;
  });
}

export async function currentUser() {
  const { account } = browserAppwrite();
  return attempt(() => account.get());
}

export async function signOut() {
  const { account } = browserAppwrite();
  // Both memos are per page load and keyed to nobody, so on a shared phone the
  // next person to sign in would inherit whatever was cached for the last.
  // `forgetCircle` has been exported for this since Order 9 and was never
  // wired up; `forgetProfile` would have had the same latent bug, and the
  // profile one is worse because it carries a name.
  forgetCircle();
  forgetProfile();
  // Faces and picture ids, the same reasoning: per page load, keyed to nobody.
  forgetAvatars();
  // Clip posters (F12): frames of someone's training, same reasoning.
  forgetPosters();
  // The offline queue stops sending as this athlete. Anything still in it stays
  // on the phone, held for them: on a shared phone the next person to sign in
  // must never inherit it, and it sends when this athlete signs back in here.
  detachQueue();
  // F27: this device stops getting the coach's notifications. Before the
  // session goes, because the route needs its JWT; bounded, so signing out
  // never waits on a push service.
  await forgetPushDevice();
  return attempt(() => account.deleteSession({ sessionId: "current" }));
}

const PROVIDERS: Record<OAuthProviderName, OAuthProvider> = {
  google: OAuthProvider.Google,
  apple: OAuthProvider.Apple,
};

/**
 * Leaves the page. Appwrite returns the browser to `success` or `failure`.
 *
 * Token, not session: `createOAuth2Session` left the session in a cookie on
 * Appwrite's domain, which Safari, Firefox and Brave treat as third-party and
 * drop, so the person came back signed out. The token comes back in the query
 * and `completeOAuth` swaps it over fetch. See lib/auth/oauth.ts.
 *
 * Success is the callback page, which then goes to the root like every other
 * sign-in. It once went to /today, which skipped the root's decision: a Google
 * sign-up never saw the coach-or-athlete question.
 */
export function startOAuth(provider: OAuthProviderName, origin: string) {
  const { account } = browserAppwrite();
  const { success, failure } = oauthReturnUrls(origin, provider);
  account.createOAuth2Token({ provider: PROVIDERS[provider], success, failure });
}

/**
 * Swaps the token from the success URL for a session.
 *
 * Over fetch, so Appwrite answers with the `X-Fallback-Cookies` header and the
 * SDK keeps the session in localStorage, exactly as it does for the email form.
 */
export async function completeOAuth(
  userId: string,
  secret: string,
): Promise<{ ok: true } | { ok: false; error: OAuthErrorKind | "signed-in" }> {
  const { account } = browserAppwrite();
  try {
    await account.createSession({ userId, secret });
    return { ok: true };
  } catch (error) {
    const online = typeof navigator === "undefined" || navigator.onLine !== false;
    return { ok: false, error: exchangeErrorKind(error, online) };
  }
}

/**
 * Asks Appwrite to email a reset link.
 *
 * The caller deliberately ignores whether this succeeded. Appwrite may answer
 * differently for an address with no account, and the screen that follows says
 * the same thing either way -- "if that address has an account, a link is on
 * its way" -- so the outcome is never read and therefore never leaked.
 */
export async function requestPasswordReset(email: string, origin: string) {
  const { account } = browserAppwrite();
  return attempt(() =>
    account.createRecovery({
      email: normaliseEmail(email),
      url: `${origin}/sign-in/reset`,
    }),
  );
}

/** Completes the reset with the userId and secret from the emailed link. */
export async function completePasswordReset(userId: string, secret: string, password: string) {
  const { account } = browserAppwrite();
  return attempt(() => account.updateRecovery({ userId, secret, password }));
}

/** Asks the server whether this address belongs to a provider account. */
export async function fetchMethodHint(email: string): Promise<OAuthProviderName | "other" | null> {
  try {
    const response = await fetch("/api/auth/method-hint", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: normaliseEmail(email) }),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { hint: string; provider?: string };
    if (data.hint === "use-provider" && (data.provider === "google" || data.provider === "apple")) {
      return data.provider;
    }
    if (data.hint === "use-other-method") return "other";
    return null;
  } catch {
    // The hint is an affordance, not a requirement. If it fails, the generic
    // message still stands.
    return null;
  }
}
