"use client";

import { useEffect, useId, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { healthStatus, holds } from "@/lib/legal/consent";
import { knownConsents, readMyConsents, saveConsents, subscribeConsents } from "@/lib/legal/consent-store";
import { CURRENT_VERSIONS } from "@/lib/legal/versions";
import { PRIVACY_COPY, consentDate } from "./copy";

/**
 * Me, Privacy (docs/consent.md): what this person has agreed to, and the one
 * switch they can change here, health information. Loaded only with
 * NEXT_PUBLIC_CONSENT_FLOW on.
 *
 * Withdrawing is as easy as agreeing (Art. 7(3)): one tap, no confirm, a new
 * row with granted false and source "settings". The history is kept; the
 * switch shows the latest word.
 *
 * In this version the switch changes what is recorded and nothing else.
 * Bodyweight, notes and video are not yet gated on it: which of those should
 * stop, hide or be deleted on withdrawal is Joey's call (PR body).
 */
export default function PrivacySettings({ userId }: { userId: string }) {
  const headingId = useId();
  const state = useSyncExternalStore(
    subscribeConsents,
    () => knownConsents(userId),
    () => null,
  );
  const [failedToLoad, setFailedToLoad] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void readMyConsents(userId).catch(() => {
      if (!cancelled) setFailedToLoad(true);
    });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const status = state ? healthStatus(state) : null;
  const on = status === "granted";

  const toggle = async () => {
    setBusy(true);
    setError(null);
    try {
      await saveConsents(userId, "settings", [{ kind: "health", version: CURRENT_VERSIONS.health, granted: !on }]);
    } catch {
      setError(PRIVACY_COPY.failed);
    } finally {
      setBusy(false);
    }
  };

  const documents = state?.terms && holds(state, "terms") && holds(state, "privacy") ? `Accepted ${consentDate(state.terms.acceptedAt)}` : "Not accepted";
  const adult = state && holds(state, "age18") ? "Confirmed" : "Not confirmed";

  return (
    <section className="flex flex-col gap-3" aria-labelledby={headingId}>
      <h2 id={headingId} className="m-0 text-ui font-semibold text-muted">
        {PRIVACY_COPY.heading}
      </h2>

      {!state ? (
        <p className="m-0 text-ui text-muted" role={failedToLoad ? "status" : undefined} aria-busy={!failedToLoad}>
          {failedToLoad ? PRIVACY_COPY.unavailable : " "}
        </p>
      ) : (
        <>
          <dl className="m-0 flex flex-col gap-1 rounded-control border border-border px-3 py-2.5">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-body">
                <Link href="/terms" className="underline underline-offset-2">
                  Terms
                </Link>{" "}
                and{" "}
                <Link href="/privacy" className="underline underline-offset-2">
                  Privacy Policy
                </Link>
              </dt>
              <dd className="m-0 text-ui text-muted">{documents}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-body">{PRIVACY_COPY.age}</dt>
              <dd className="m-0 text-ui text-muted">{adult}</dd>
            </div>
          </dl>

          <label className="flex min-h-14 items-center justify-between gap-3 rounded-control border border-border px-3 py-2.5">
            <span className="flex flex-col">
              <span className="text-body">{PRIVACY_COPY.health}</span>
              <span className="text-ui text-muted-2">{PRIVACY_COPY.healthHint}</span>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-checked={on}
              checked={on}
              disabled={busy}
              onChange={() => void toggle()}
              className="h-6 w-6 shrink-0 accent-accent-fill"
            />
          </label>
          {status === "outdated" ? <p className="m-0 text-ui text-muted">{PRIVACY_COPY.outdated}</p> : null}
        </>
      )}

      {error ? (
        <p role="alert" className="m-0 text-ui text-foreground">
          {error}
        </p>
      ) : null}
    </section>
  );
}
