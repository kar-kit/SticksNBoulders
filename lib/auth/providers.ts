import type { OAuthProviderName } from "./errors";

/**
 * Which social buttons to render.
 *
 * Google is configured on the instance. Apple is not, and enabling it needs an
 * Apple Developer account plus a Services ID, so it is built to the design and
 * hidden behind `NEXT_PUBLIC_APPLE_SIGNIN=on` rather than shown as a button
 * that fails. The flag is inlined at build time, so turning it on is a
 * redeploy. Setup: docs/apple-signin.md. Apple's sign-in is not mandatory
 * here: App Store Review Guideline 4.8 applies to store-distributed apps, and
 * this is a PWA with no store submission.
 */
export interface ProviderOption {
  name: OAuthProviderName;
  label: string;
}

const ALL: Record<OAuthProviderName, ProviderOption> = {
  apple: { name: "apple", label: "Continue with Apple" },
  google: { name: "google", label: "Continue with Google" },
};

/** Exactly "on". Anything else, including unset, "true" and "ON", is off. */
export const appleSignInOn = (flag: string | undefined): boolean => flag === "on";

export function enabledProviders(env: { appleSignIn?: string } = {}): ProviderOption[] {
  // Apple sits above Google in the design, which is Apple's own guidance.
  return appleSignInOn(env.appleSignIn) ? [ALL.apple, ALL.google] : [ALL.google];
}
