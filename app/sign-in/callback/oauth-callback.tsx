"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { AFTER_SIGN_IN } from "@/lib/auth/destinations";
import {
  OAUTH_CALLBACK_PATH,
  parseProvider,
  readOAuthReturn,
  settleOAuthReturn,
  signInErrorPath,
} from "@/lib/auth/oauth";
import { completeOAuth } from "@/lib/auth/session";
import { useSession } from "@/lib/auth/session-context";

/**
 * Swaps the token Appwrite put on the URL for a session, then hands over to the
 * root, which decides coach, athlete or first-run like every other sign-in.
 *
 * Every way out that is not a session goes back to the form with a reason, so
 * the person is told what happened instead of quietly landing where they
 * started.
 */
export function OAuthCallback() {
  const router = useRouter();
  const { state, refresh } = useSession();
  // The token is single use. React may run this effect twice in development,
  // and a second exchange would turn a working sign-in into "expired".
  const started = useRef(false);

  useEffect(() => {
    // Waiting for the provider's first lookup means its answer (signed out,
    // since there is no session yet) cannot land after ours and undo it.
    if (state.status === "loading" || started.current) return;
    started.current = true;

    const search = window.location.search;
    const provider = parseProvider(new URLSearchParams(search).get("provider"));
    // Single use and 60 seconds long, but still a credential: off the address
    // bar and out of history before anything else happens.
    window.history.replaceState(window.history.state, "", OAUTH_CALLBACK_PATH);

    void (async () => {
      const settled = await settleOAuthReturn(readOAuthReturn(search), state.status === "signed-in", completeOAuth);
      if (settled.to === "sign-in") {
        router.replace(signInErrorPath(settled.error, provider));
        return;
      }
      // Told before navigating, so the root reads a signed-in session rather
      // than the signed-out one it started with, and checked, so a session
      // that still did not stick is reported rather than bounced silently.
      const next = await refresh();
      router.replace(next.status === "signed-in" ? AFTER_SIGN_IN : signInErrorPath("no-session", provider));
    })();
  }, [state.status, refresh, router]);

  return <div className="min-h-dvh bg-background" aria-busy="true" aria-label="Signing in" />;
}
