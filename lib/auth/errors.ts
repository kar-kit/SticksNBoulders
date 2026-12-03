/**
 * Turning Appwrite's auth errors into the states the Sign In blueprint names.
 *
 * The load-bearing fact, verified against the live instance: a wrong password,
 * an account that has no password because it was created through Google, and
 * an email nobody has registered all return the SAME
 * `401 user_invalid_credentials`. The client cannot tell them apart, which is
 * why "You signed up with Google" needs the server hint rather than an error
 * code.
 */

import { accessCodeGateOn } from "@/lib/access/flag";
import { oauthErrorMessage, type OAuthErrorKind } from "./oauth";

export type AuthFailure =
  /** Wrong password, no such account, or an account with no password set. */
  | { kind: "invalid-credentials" }
  /** Established by the server hint, never by an error code. */
  | { kind: "other-method"; provider: OAuthProviderName }
  /**
   * The server knows the account has no password but cannot name the provider
   * -- no readable identity. Still worth saying: offering a reset here sends
   * someone to an email for an account with no password to reset.
   */
  | { kind: "other-method-unknown" }
  | { kind: "email-taken" }
  | { kind: "weak-password"; minimumLength: number }
  /**
   * The early-access gate (lib/access/flag.ts). Uniform on purpose: the server
   * answers the same for a code that never existed, one that expired, one that
   * was revoked and one somebody already used, so this cannot say which.
   */
  | { kind: "invalid-code" }
  /**
   * Sign-up with the gate on needs a real name: not empty, and not an address.
   * The name is shown to the coach, and Appwrite's fallback for a nameless
   * account is the email's local part.
   */
  | { kind: "invalid-name" }
  /**
   * Appwrite's `user_count_exceeded`: the project's "Limit users" cap, which
   * is what the gate is built on, refused a public sign-up. Reaches the
   * client from `account.create`, or from an OAuth return for an account that
   * does not exist yet.
   */
  | { kind: "access-code-required" }
  /** The address does not look like one; refused by the server before any code is spent. */
  | { kind: "invalid-email" }
  /**
   * The account exists but the session after it could not be made (a dropped
   * connection between the two calls). The code is spent, so retrying the form
   * would say "invalid code"; the person has to sign in instead.
   */
  | { kind: "account-created" }
  | { kind: "rate-limited" }
  /** Authentication is the one thing that genuinely cannot work offline. */
  | { kind: "offline" }
  | { kind: "unknown"; message: string };

/**
 * Came back from Google or Apple without a session. Kept apart from the email
 * failures because it says nothing about the email or password fields.
 */
export type OAuthFailure = { kind: "oauth"; error: OAuthErrorKind; provider: OAuthProviderName | null };

export type OAuthProviderName = "google" | "apple";

/** Appwrite's minimum. Shown before submission, never as an error afterwards. */
export const MINIMUM_PASSWORD_LENGTH = 8;

interface AppwriteLikeError {
  code?: number;
  type?: string;
  message?: string;
}

function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function toAuthFailure(error: unknown): AuthFailure {
  if (isOffline()) return { kind: "offline" };

  const e = error as AppwriteLikeError;

  // A fetch that never reached Appwrite. The browser reports this as a
  // TypeError, and it is far more often a dead gym connection than a bug.
  if (error instanceof TypeError || (e?.message ?? "").includes("Failed to fetch")) {
    return { kind: "offline" };
  }

  switch (e?.type) {
    case "user_invalid_credentials":
      return { kind: "invalid-credentials" };
    case "user_already_exists":
      return { kind: "email-taken" };
    case "password_personal_data":
    case "general_argument_invalid":
      // Appwrite rejects a password shorter than 8, or one containing the
      // user's own email. Both are the same fix for the person typing.
      return { kind: "weak-password", minimumLength: MINIMUM_PASSWORD_LENGTH };
    case "general_rate_limit_exceeded":
      return { kind: "rate-limited" };
    case "user_count_exceeded":
      // Only the gate gives this a meaning the person can act on. The gate is
      // on unless the kill switch is set (NEXT_PUBLIC_ACCESS_CODE_GATE=off);
      // with it off there is no code popup to point at, so the error stays
      // whatever it was before the gate existed (the generic message below).
      if (accessCodeGateOn()) return { kind: "access-code-required" };
      break;
    default:
      break;
  }

  if (e?.code === 429) return { kind: "rate-limited" };
  if (e?.code === 401) return { kind: "invalid-credentials" };

  return { kind: "unknown", message: e?.message ?? "Something went wrong. Try again." };
}

/**
 * The message shown under the field. Never a toast: a toast disappears while
 * someone is still reading it, and this is the screen where they are already
 * frustrated.
 */
export function failureMessage(failure: AuthFailure): string {
  switch (failure.kind) {
    case "invalid-credentials":
      // Deliberately says nothing about whether the email exists.
      return "That email and password don't match.";
    case "other-method":
      return failure.provider === "google"
        ? "You signed up with Google. Continue with Google."
        : "You signed up with Apple. Continue with Apple.";
    case "other-method-unknown":
      return "That account doesn't use a password. Use one of the options above.";
    case "email-taken":
      return "There's already an account with that email.";
    case "weak-password":
      return `Passwords need at least ${failure.minimumLength} characters.`;
    case "invalid-code":
      // One sentence for every reason a code can be refused. "Isn't valid or
      // has expired" is how a code that was used or revoked reads too, so it
      // does not say which of them it was.
      return "That code isn't valid or has expired. Ask your coach for a new one.";
    case "invalid-name":
      return "Enter your name, so your coach knows who you are. It can't be an email address.";
    case "access-code-required":
      return "Creating an account needs an early-access code. Choose Create account and enter yours, or ask for one.";
    case "invalid-email":
      return "That doesn't look like an email address.";
    case "account-created":
      return "Your account was created, but signing in didn't finish. Sign in with your email and password.";
    case "rate-limited":
      return "Too many attempts. Wait a minute and try again.";
    case "offline":
      return "You're offline. Signing in needs a connection.";
    case "unknown":
      return failure.message;
  }
}

export function oauthFailureMessage(failure: OAuthFailure): string {
  return oauthErrorMessage(failure.error, failure.provider);
}

/** Whether to offer the reset link beside the message. */
export function offersPasswordReset(failure: AuthFailure): boolean {
  return failure.kind === "invalid-credentials";
}

/** Whether to surface the provider button beside the message. */
export function offersProvider(failure: AuthFailure): OAuthProviderName | null {
  return failure.kind === "other-method" ? failure.provider : null;
}

/**
 * Whether an OAuth failure redirect is the user cap saying no.
 *
 * Appwrite's failure redirect carries `error={"message","type","code"}`, and
 * lib/auth/oauth.ts folds every type it does not know into a generic "didn't
 * work". With the early-access gate on, someone who taps Continue with Google
 * for an account that does not exist yet lands here, and "didn't work" sends
 * them round the same loop again. This reads the raw `error` parameter so the
 * form can say what is actually needed instead.
 */
export function isUserCapRefusal(rawError: string | null): boolean {
  if (!rawError) return false;
  try {
    const body = JSON.parse(rawError) as { type?: unknown } | null;
    return typeof body === "object" && body !== null && body.type === "user_count_exceeded";
  } catch {
    return false;
  }
}
