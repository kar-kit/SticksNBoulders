"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { ProviderButton } from "@/components/auth/provider-button";
import { PasswordField } from "@/components/auth/password-field";
import { Button } from "@/components/ui/button";
import { FieldLabel, TextField } from "@/components/ui/input";
import {
  failureMessage,
  isUserCapRefusal,
  MINIMUM_PASSWORD_LENGTH,
  oauthFailureMessage,
  offersPasswordReset,
  offersProvider,
  type AuthFailure,
  type OAuthFailure,
  type OAuthProviderName,
} from "@/lib/auth/errors";
import { parseProvider, readOAuthReturn } from "@/lib/auth/oauth";
import {
  fetchMethodHint,
  signInWithPassword,
  signUpWithAccessCode,
  signUpWithPassword,
  startOAuth,
} from "@/lib/auth/session";
import { normaliseAccessCode } from "@/lib/access/access-code";
import { accessCodeGateOn } from "@/lib/access/flag";
import { useSession } from "@/lib/auth/session-context";
import type { ProviderOption } from "@/lib/auth/providers";

export type Mode = "sign-in" | "create";

const noSubscription = () => () => {};
const readSearch = () => window.location.search;

function oauthFailureFrom(search: string): OAuthFailure | null {
  const params = new URLSearchParams(search);
  const returned = readOAuthReturn(params);
  if (returned.kind !== "error") return null;
  return { kind: "oauth", error: returned.error, provider: parseProvider(params.get("provider")) };
}

export interface SignInFormProps {
  providers: ProviderOption[];
  /** Where to land once signed in. */
  destination: string;
}

export function SignInForm({ providers, destination }: SignInFormProps) {
  const router = useRouter();
  const emailId = useId();
  const nameId = useId();
  const codeId = useId();

  const [mode, setMode] = useState<Mode>("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [failure, setFailure] = useState<AuthFailure | null>(null);
  const [busy, setBusy] = useState(false);

  const creating = mode === "create";
  // With the early-access gate on, create mode is email + password + a code,
  // made by the server (lib/access/flag.ts). Sign-in mode is untouched, so
  // existing accounts keep Google and Apple. Off, none of this renders.
  const gated = accessCodeGateOn();
  const gatedCreate = gated && creating;
  const { state: session, refresh: refreshSession } = useSession();

  /**
   * "Already signed in -- skip this screen entirely."
   *
   * This reads the shared session rather than fetching its own. It used to call
   * account.get() directly, which meant two sources of truth: after a
   * successful sign-in the provider still held "signed-out", so the shell
   * bounced back here, this screen saw a valid session and bounced to the app,
   * and the two redirected at each other about thirty times a second.
   */
  useEffect(() => {
    if (session.status === "signed-in") router.replace(destination);
  }, [session.status, router, destination]);

  /**
   * Back from Google or Apple with `?error`. This screen used to ignore it, so
   * a failed round trip looked exactly like nothing happening. Read from the
   * address bar rather than useSearchParams so the page stays static and
   * precached; the server snapshot is empty, like the root gate's.
   */
  const arrivedWith = useSyncExternalStore(noSubscription, readSearch, () => "");
  const oauthFailure = useMemo(() => oauthFailureFrom(arrivedWith), [arrivedWith]);
  // With the gate on, a Google or Apple return for an account that does not
  // exist yet is the user cap refusing it. oauth.ts files that under a generic
  // "didn't work", which sends the person round the same loop; say what is
  // needed instead.
  const needsCode = useMemo(
    () => gated && isUserCapRefusal(new URLSearchParams(arrivedWith).get("error")),
    [gated, arrivedWith],
  );

  /**
   * Drops the `?error` once they act, so a reload or the next render does not
   * repeat a message about an attempt they have moved past.
   */
  function clearOAuthFailure() {
    if (window.location.search) window.history.replaceState(window.history.state, "", window.location.pathname);
  }

  function startProvider(provider: OAuthProviderName) {
    clearOAuthFailure();
    startOAuth(provider, window.location.origin);
  }

  function switchMode(next: Mode) {
    setMode(next);
    // The previous mode's error does not describe this one.
    setFailure(null);
  }

  /**
   * "ea 4f7k2x9m" becomes "EA-4F7K2X9M" as soon as it can. Anything that is
   * not a code is left exactly as typed, so a mistake stays visible rather
   * than being tidied into something else.
   */
  function tidyCode(typed: string) {
    const normalised = normaliseAccessCode(typed);
    if (normalised) setCode(normalised);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailure(null);
    clearOAuthFailure();

    const displayName = name.trim() || email.split("@")[0];
    if (gatedCreate && !normaliseAccessCode(code)) {
      // Not a code at all, so there is nothing for the server to look up and
      // no attempt to spend. Same message as a code that was refused.
      setFailure({ kind: "invalid-code" });
      setBusy(false);
      return;
    }

    const result = gatedCreate
      ? await signUpWithAccessCode(code, email, password, displayName)
      : creating
        ? await signUpWithPassword(email, password, displayName)
        : await signInWithPassword(email, password);

    if (result.ok) {
      // The provider is told before navigating, so the shell on the other side
      // sees a signed-in session rather than a stale one.
      await refreshSession();
      router.replace(destination);
      return;
    }

    // Appwrite cannot tell a wrong password from an account that has no
    // password, so the server is asked -- but only now, after a real attempt
    // has already failed.
    if (result.failure.kind === "invalid-credentials" && !creating) {
      const hint = await fetchMethodHint(email);
      if (hint) {
        // Either way this account has no password, so the reset link must not
        // be offered -- it would email a link for a password that does not
        // exist, and that lands as a support message on a busy coach.
        setFailure(hint === "other" ? { kind: "other-method-unknown" } : { kind: "other-method", provider: hint });
        setBusy(false);
        return;
      }
    }

    // The account exists and the code is spent, so another go at this form
    // could only say "invalid code". Sign-in mode, keeping what they typed.
    if (result.failure.kind === "account-created") setMode("sign-in");

    setFailure(result.failure);
    setBusy(false);
  }

  const suggestedProvider = failure ? offersProvider(failure) : null;

  return (
    <div className="flex flex-1 flex-col justify-center gap-7 px-6 pt-6">
      <header className="flex flex-col items-center gap-3.5">
        <Image src="/mark-transparent.png" alt="" width={80} height={80} priority className="size-20 object-contain" />
        <h1 className="m-0 text-wordmark font-semibold tracking-[0.01em]">Sticks N Boulders</h1>
      </header>

      {needsCode ? (
        <p role="alert" className="m-0 text-center text-ui leading-snug text-foreground">
          {failureMessage({ kind: "access-code-required" })}
        </p>
      ) : oauthFailure ? (
        // Beside the buttons it is about, not under the password field: it
        // says nothing about what was typed there.
        <p role="alert" className="m-0 text-center text-ui leading-snug text-foreground">
          {oauthFailureMessage(oauthFailure)}
        </p>
      ) : null}

      {providers.length > 0 && !gatedCreate ? (
        <>
          <div className="flex flex-col gap-2.5">
            {providers.map((provider) => (
              <ProviderButton
                key={provider.name}
                provider={provider.name}
                label={provider.label}
                disabled={busy}
                onClick={() => startProvider(provider.name)}
              />
            ))}
          </div>
          <div className="flex items-center gap-3">
            <span className="h-px flex-1 bg-border" />
            <span className="font-mono text-meta tracking-[0.08em] text-muted-2">OR</span>
            <span className="h-px flex-1 bg-border" />
          </div>
        </>
      ) : null}

      <form onSubmit={submit} className="flex flex-col gap-3.5" noValidate>
        {gatedCreate ? (
          <div className="flex flex-col gap-2">
            <FieldLabel htmlFor={codeId}>Early access code</FieldLabel>
            <TextField
              id={codeId}
              size="lg"
              type="text"
              inputMode="text"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onBlur={(e) => tidyCode(e.target.value)}
              onPaste={(e) => {
                const pasted = e.clipboardData.getData("text");
                const normalised = normaliseAccessCode(pasted);
                if (!normalised) return;
                e.preventDefault();
                setCode(normalised);
              }}
              invalid={failure?.kind === "invalid-code"}
              // Not a credential: stops password managers and the keyboard's
              // history offering somebody else's code.
              autoComplete="off"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              placeholder="EA-4F7K2X9M"
            />
          </div>
        ) : null}

        {creating ? (
          <div className="flex flex-col gap-2">
            <FieldLabel htmlFor={nameId}>Name</FieldLabel>
            <TextField
              id={nameId}
              size="lg"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
              placeholder="Joey Pang"
            />
          </div>
        ) : null}

        <div className="flex flex-col gap-2">
          <FieldLabel htmlFor={emailId}>Email</FieldLabel>
          <TextField
            id={emailId}
            size="lg"
            type="email"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            invalid={Boolean(failure) && failure?.kind !== "invalid-code"}
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
          />
        </div>

        <PasswordField
          value={password}
          onChange={setPassword}
          invalid={Boolean(failure) && failure?.kind !== "invalid-code"}
          autoComplete={creating ? "new-password" : "current-password"}
          // Stated before submission, never thrown back as an error after it.
          hint={creating ? `At least ${MINIMUM_PASSWORD_LENGTH} characters.` : undefined}
          trailing={
            creating ? undefined : (
              <Link href="/sign-in/forgot" className="text-ui font-medium text-accent-fill">
                Forgot?
              </Link>
            )
          }
        />

        {failure ? (
          <div role="alert" className="flex flex-col gap-2.5">
            <p className="m-0 text-ui leading-snug text-foreground">
              {failureMessage(failure)}{" "}
              {offersPasswordReset(failure) ? (
                <Link href="/sign-in/forgot" className="font-semibold text-accent-fill">
                  Forgot your password?
                </Link>
              ) : null}
            </p>
            {suggestedProvider ? (
              <ProviderButton
                provider={suggestedProvider}
                label={labelFor(providers, suggestedProvider)}
                onClick={() => startProvider(suggestedProvider)}
              />
            ) : null}
          </div>
        ) : null}

        <Button type="submit" size="xl" block disabled={busy}>
          {creating ? "Create account" : "Sign in"}
        </Button>

        <div className="flex h-10 items-center justify-center gap-2">
          <span className="text-body text-muted">{creating ? "Already have an account?" : "New here?"}</span>
          <button
            type="button"
            onClick={() => switchMode(creating ? "sign-in" : "create")}
            className="text-body font-semibold text-accent-fill"
          >
            {creating ? "Sign in" : "Create account"}
          </button>
        </div>
      </form>
    </div>
  );
}

function labelFor(providers: ProviderOption[], name: OAuthProviderName): string {
  return providers.find((p) => p.name === name)?.label ?? `Continue with ${name}`;
}
