"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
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
  verifyAccessCode,
} from "@/lib/auth/session";
import { normaliseAccessCode } from "@/lib/access/access-code";
import { accessCodeGateOn } from "@/lib/access/flag";
import { AccessCodeDialog } from "./access-code-dialog";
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

  const [mode, setMode] = useState<Mode>("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  // The code the popup has had the server vouch for, locked into the form. Not
  // the gate: POST /api/signup still claims the code before an account exists.
  const [codeAccepted, setCodeAccepted] = useState(false);
  const [codeError, setCodeError] = useState<AuthFailure | null>(null);
  const [checking, setChecking] = useState(false);
  // Bumped whenever a check stops mattering (mode switch, back to sign-in), so
  // an answer that arrives late cannot accept a code into the wrong mode.
  const checkSeq = useRef(0);
  const [failure, setFailure] = useState<AuthFailure | null>(null);
  const [busy, setBusy] = useState(false);

  const creating = mode === "create";
  // The early-access gate is on unless the kill switch is set (lib/access/flag.ts).
  // Create mode then opens a popup for the code before any field can be used,
  // and the account is made by the server. Sign-in mode is untouched, so
  // existing accounts keep Google and Apple. With the kill switch set, none of
  // this renders and the form is the one it was before the gate existed.
  const gated = accessCodeGateOn();
  const gatedCreate = gated && creating;
  const codePopupOpen = gatedCreate && !codeAccepted;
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
   * Arriving on /sign-in?mode=create (a link from the site, or a coach) opens
   * create mode, and so the popup, as if they had chosen it. Handled once, while
   * rendering, from the address bar read above; an effect would flash the
   * sign-in form first. Ignored with the kill switch set, where create mode
   * has no popup and the page is as it always was.
   */
  const [arrivalHandled, setArrivalHandled] = useState(false);
  if (!arrivalHandled && arrivedWith !== "") {
    setArrivalHandled(true);
    if (gated && new URLSearchParams(arrivedWith).get("mode") === "create") setMode("create");
  }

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
    checkSeq.current += 1;
    setChecking(false);
    setMode(next);
    // The previous mode's error does not describe this one. And choosing
    // Create account always starts at the popup: a code locked in earlier is
    // asked for again rather than carried across a trip to sign-in.
    setFailure(null);
    setCodeError(null);
    setCodeAccepted(false);
  }

  /**
   * The popup's Continue. Asks the server whether the code looks usable; only
   * a clear yes locks it in and opens the fields. Everything else, including
   * not being able to find out, stays in the popup with a message.
   */
  async function continueWithCode(typed: string) {
    const normalised = normaliseAccessCode(typed);
    const seq = (checkSeq.current += 1);
    setCodeError(null);
    if (!normalised) {
      // Not a code at all: nothing for the server to look up. Same message as
      // a code that was refused.
      setCodeError({ kind: "invalid-code" });
      return;
    }
    setChecking(true);
    const result = await verifyAccessCode(normalised);
    if (seq !== checkSeq.current) return;
    setChecking(false);
    if (!result.ok) {
      setCodeError(result.failure);
      return;
    }
    if (!result.value) {
      setCodeError({ kind: "invalid-code" });
      return;
    }
    setCode(normalised);
    setCodeAccepted(true);
  }

  // The popup has closed on a valid code: the first field is the next thing to
  // type in. (Its own cleanup has just handed focus back to the toggle.)
  useEffect(() => {
    if (gatedCreate && codeAccepted) document.getElementById(nameId)?.focus();
  }, [gatedCreate, codeAccepted, nameId]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;

    if (gatedCreate) {
      // The popup is still open, or has not been through: there is no code to
      // send. (The fields are disabled until it has, so this is a second lock,
      // for a browser that sends the form anyway.)
      if (!codeAccepted || !normaliseAccessCode(code)) {
        setCodeAccepted(false);
        return;
      }
      // A real name, which the server insists on too. The part of the address
      // before the @ is no longer a stand-in: the name is shown to the coach.
      const typedName = name.trim();
      if (typedName === "" || typedName.includes("@")) {
        setFailure({ kind: "invalid-name" });
        return;
      }
    }

    setBusy(true);
    setFailure(null);
    clearOAuthFailure();

    const displayName = name.trim() || email.split("@")[0];

    const result = gatedCreate
      ? await signUpWithAccessCode(code, email, password, name.trim())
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
    // could only say "invalid code". Sign-in mode, keeping what they typed
    // (the spent code is dropped).
    if (result.failure.kind === "account-created") {
      setMode("sign-in");
      setCode("");
      setCodeAccepted(false);
    }

    // The code was good when the popup checked it and is not now (somebody
    // else claimed it, or it lapsed). Back to the popup, which says so, rather
    // than a form whose only problem is a field the person cannot see.
    if (gatedCreate && result.failure.kind === "invalid-code") {
      setCodeAccepted(false);
      setCodeError(result.failure);
      setBusy(false);
      return;
    }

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
        {/* Until the popup has taken a code, nothing below it can be used. The
            popup makes the page inert in a browser that has showModal; this is
            the lock for one that has not, and for a form sent some other way. */}
        <fieldset disabled={codePopupOpen || undefined} className="m-0 flex min-w-0 flex-col gap-3.5 border-0 p-0">
          {gatedCreate && codeAccepted ? (
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="font-mono text-label text-muted-2 uppercase">Early access code</span>
                <span className="font-mono text-title tracking-[0.04em]" data-testid="locked-code">
                  {code}
                </span>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setCodeError(null);
                  setCodeAccepted(false);
                }}
                className="h-10 shrink-0 text-body font-semibold text-accent-fill disabled:text-muted-2"
              >
                Change code
              </button>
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
                invalid={failure?.kind === "invalid-name"}
                aria-required={gated || undefined}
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
              invalid={Boolean(failure) && failure?.kind !== "invalid-code" && failure?.kind !== "invalid-name"}
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
            />
          </div>

          <PasswordField
            value={password}
            onChange={setPassword}
            invalid={Boolean(failure) && failure?.kind !== "invalid-code" && failure?.kind !== "invalid-name"}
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
        </fieldset>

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

      {codePopupOpen ? (
        <AccessCodeDialog
          initialCode={code}
          error={codeError}
          checking={checking}
          onContinue={continueWithCode}
          onBack={() => switchMode("sign-in")}
        />
      ) : null}
    </div>
  );
}

function labelFor(providers: ProviderOption[], name: OAuthProviderName): string {
  return providers.find((p) => p.name === name)?.label ?? `Continue with ${name}`;
}
