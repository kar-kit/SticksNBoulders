import { OAuthCallback } from "./oauth-callback";

export const metadata = { title: "Signing in — Sticks N Boulders" };

/**
 * Where Appwrite returns the browser after Google or Apple. Static on purpose:
 * the token is read in the browser and never needs the server, and the service
 * worker stores pages by path, so the secret never becomes a cache key.
 */
export default function OAuthCallbackPage() {
  return <OAuthCallback />;
}
