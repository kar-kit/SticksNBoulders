import type { OAuthProviderName } from "./errors";

/**
 * Google and Apple sign-in, the token way.
 *
 * Appwrite lives on a different registrable domain from the app
 * (appwrite.jp-homelab.work vs sticksnboulders.co.uk). `createOAuth2Session`
 * ends with Appwrite setting its session cookie during a top-level redirect on
 * its own domain, and every later request from the app sends that cookie as a
 * third-party cookie. Safari (so every browser on an iPhone), Firefox and Brave
 * block or partition it, so the user came back from Google, `account.get()`
 * answered 401, and the root bounced them to /sign-in without a word.
 *
 * The email form never had this problem because its session is created by a
 * fetch, and Appwrite answers a cross-domain fetch with an `X-Fallback-Cookies`
 * header that the SDK keeps in localStorage. A redirect cannot deliver that
 * header. So OAuth now uses `createOAuth2Token`: Appwrite returns the browser
 * here with `userId` and `secret` in the query, and `account.createSession`
 * swaps them for a session over fetch, which gets the same fallback the email
 * form gets. Appwrite 1.9.6 wraps that secret in a JWT that expires after 60
 * seconds, so the exchange happens straight away, on arrival.
 *
 * Everything here is pure; the browser calls live in session.ts and the
 * callback page.
 */

/** Where Appwrite sends the browser after the provider says yes. */
export const OAUTH_CALLBACK_PATH = "/sign-in/callback";

export type OAuthErrorKind =
  /** They backed out on Google's or Apple's screen. */
  | "cancelled"
  /** Another account already holds this email. */
  | "account-exists"
  /** The provider gave Appwrite no email to make the account with. */
  | "no-email"
  | "blocked"
  /** The provider is switched off or not configured on the Appwrite project. */
  | "provider-disabled"
  /** The secret was older than Appwrite's 60 seconds, or already spent. */
  | "expired"
  /** Came back with neither an error nor a token, and no session either. */
  | "no-session"
  | "offline"
  | "failed";

export type OAuthReturn =
  | { kind: "token"; userId: string; secret: string }
  | { kind: "error"; error: OAuthErrorKind }
  | { kind: "none" };

const KINDS: readonly OAuthErrorKind[] = [
  "cancelled",
  "account-exists",
  "no-email",
  "blocked",
  "provider-disabled",
  "expired",
  "no-session",
  "offline",
  "failed",
];

const isKind = (value: string): value is OAuthErrorKind => (KINDS as readonly string[]).includes(value);

export function parseProvider(value: string | null | undefined): OAuthProviderName | null {
  return value === "google" || value === "apple" ? value : null;
}

/**
 * The success and failure URLs handed to Appwrite.
 *
 * The provider rides along in the query so both ends can name it. Appwrite
 * keeps an existing query and adds to it: `userId` and `secret` on success,
 * `error` (a JSON object) on failure, replacing our placeholder `error=oauth`.
 * Only the host is checked against the project's web platforms, so the path
 * needs no console change.
 */
export function oauthReturnUrls(origin: string, provider: OAuthProviderName) {
  return {
    success: `${origin}${OAUTH_CALLBACK_PATH}?provider=${provider}`,
    failure: `${origin}/sign-in?error=oauth&provider=${provider}`,
  };
}

/** Our own redirect from the callback back to the form, carrying a kind. */
export function signInErrorPath(error: OAuthErrorKind, provider: OAuthProviderName | null): string {
  const query = new URLSearchParams({ error });
  if (provider) query.set("provider", provider);
  return `/sign-in?${query.toString()}`;
}

interface AppwriteErrorBody {
  type?: unknown;
  message?: unknown;
}

/**
 * Appwrite's failure redirect carries `error={"message","type","code"}`
 * (account.php `$failureRedirect` in 1.9.6). Our own redirects carry a bare
 * kind, and the placeholder is `oauth`. Anything unreadable is a plain failure:
 * the person still gets told, which is the point.
 */
export function classifyOAuthError(raw: string): OAuthErrorKind {
  const value = raw.trim();
  if (isKind(value)) return value;

  let body: AppwriteErrorBody;
  try {
    body = JSON.parse(value) as AppwriteErrorBody;
  } catch {
    return "failed";
  }
  if (typeof body !== "object" || body === null) return "failed";
  const type = typeof body.type === "string" ? body.type : "";
  const message = typeof body.message === "string" ? body.message : "";

  switch (type) {
    case "user_oauth2_provider_error":
      // Google sends `access_denied` when someone backs out, Apple sends
      // `user_cancelled_authorize`; Appwrite folds either into the message.
      return /access_denied|user_cancelled/i.test(message) ? "cancelled" : "failed";
    case "user_already_exists":
      return "account-exists";
    case "user_unauthorized":
      // In the OAuth redirect this type is only raised for a missing email.
      return "no-email";
    case "user_blocked":
      return "blocked";
    case "project_provider_disabled":
      return "provider-disabled";
    default:
      return "failed";
  }
}

/** Appwrite's ids: up to 36 of a-z, A-Z, 0-9, period, hyphen, underscore. */
const USER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/;

/** What the query string says happened. An error wins over a token. */
export function readOAuthReturn(search: string | URLSearchParams): OAuthReturn {
  const params = typeof search === "string" ? new URLSearchParams(search) : search;
  const error = params.get("error");
  if (error !== null) return { kind: "error", error: classifyOAuthError(error) };

  const userId = params.get("userId") ?? "";
  const secret = params.get("secret") ?? "";
  if (USER_ID.test(userId) && secret.length > 0 && secret.length <= 4096) {
    return { kind: "token", userId, secret };
  }
  return { kind: "none" };
}

interface AppwriteLikeError {
  code?: number;
  type?: string;
  message?: string;
}

/**
 * Why `account.createSession` refused the token.
 *
 * `signed-in` is not a failure: a session already exists on this device, so
 * there is nothing to swap the token for.
 */
export function exchangeErrorKind(error: unknown, online = true): OAuthErrorKind | "signed-in" {
  if (!online) return "offline";
  if (error instanceof TypeError) return "offline";
  const e = (error ?? {}) as AppwriteLikeError;
  if (e.type === "user_session_already_exists") return "signed-in";
  if (e.type === "user_invalid_token") return "expired";
  if (e.type === "user_blocked") return "blocked";
  return "failed";
}

export type Settled = { to: "home" } | { to: "sign-in"; error: OAuthErrorKind };

export type Exchange = (userId: string, secret: string) => Promise<{ ok: true } | { ok: false; error: OAuthErrorKind | "signed-in" }>;

/**
 * What the callback does with what came back.
 *
 * An existing session wins over a token: spending a token while signed in
 * only earns `user_session_already_exists`. A return with nothing on it and no
 * session is still a failure the person has to be told about; staying silent
 * is the bug this file exists to fix.
 */
export async function settleOAuthReturn(
  returned: OAuthReturn,
  signedIn: boolean,
  exchange: Exchange,
): Promise<Settled> {
  if (returned.kind === "error") return { to: "sign-in", error: returned.error };
  if (signedIn) return { to: "home" };
  if (returned.kind === "none") return { to: "sign-in", error: "no-session" };
  const result = await exchange(returned.userId, returned.secret);
  if (result.ok || result.error === "signed-in") return { to: "home" };
  return { to: "sign-in", error: result.error };
}

const PROVIDER_LABEL: Record<OAuthProviderName, string> = { google: "Google", apple: "Apple" };

/** The sentence shown on the sign-in page. Always says what to do next. */
export function oauthErrorMessage(error: OAuthErrorKind, provider: OAuthProviderName | null): string {
  const name = provider ? PROVIDER_LABEL[provider] : null;
  switch (error) {
    case "cancelled":
      return `${name ?? "Sign-in"} was cancelled before it finished. Try again when you're ready.`;
    case "account-exists":
      return "There's already an account with that email. Sign in with your email and password instead.";
    case "no-email":
      return `${name ?? "That provider"} didn't share an email address, and an account needs one. Try again and allow it, or use email and password.`;
    case "blocked":
      return "This account has been blocked. Get in touch if that's a mistake.";
    case "provider-disabled":
      return `${name ? `Continue with ${name}` : "That sign-in option"} isn't available right now. Use email and password.`;
    case "expired":
      return "Sign-in took too long to finish. Try again.";
    case "no-session":
      return `${name ?? "The provider"} said yes, but this browser didn't keep the session. Try again, or use email and password.`;
    case "offline":
      return "You're offline. Signing in needs a connection.";
    case "failed":
      return `${name ? `Signing in with ${name}` : "Signing in"} didn't work. Try again, or use email and password.`;
  }
}
