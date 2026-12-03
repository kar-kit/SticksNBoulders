"use client";

import { useEffect, useId, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { healthStatus, holds } from "@/lib/legal/consent";
import {
  finishHealthSync,
  knownConsents,
  readMyConsents,
  saveConsentsWithSync,
  subscribeConsents,
} from "@/lib/legal/consent-store";
import { HEALTH_SWITCH_COPY } from "@/lib/legal/health-gate-copy";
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
 * The switch gates bodyweight, notes and video (docs/health-consent-gate.md).
 * Off: those three cannot be added, and the coach cannot see any already
 * stored. Nothing is deleted. On again: they come back. The server does the
 * moving when the consent row is written; this screen says what happened and,
 * when the server did not finish, keeps asking it to.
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
  const [effect, setEffect] = useState<string | null>(null);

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
    setEffect(HEALTH_SWITCH_COPY.working);
    try {
      const turningOn = !on;
      const { sync } = await saveConsentsWithSync(userId, "settings", [
        { kind: "health", version: CURRENT_VERSIONS.health, granted: turningOn },
      ]);
      // The consent is recorded. Whether the coach's view has caught up is a
      // second question, answered by the server's sync.
      const finished = sync ? sync.complete || (await finishHealthSync()) : true;
      setEffect(finished ? (turningOn ? HEALTH_SWITCH_COPY.doneOn : HEALTH_SWITCH_COPY.doneOff) : HEALTH_SWITCH_COPY.incomplete);
    } catch {
      setEffect(null);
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
          {!on && status !== "outdated" ? <p className="m-0 text-ui text-muted">{HEALTH_SWITCH_COPY.offEffect}</p> : null}
          {effect ? (
            <p role="status" className="m-0 text-ui text-muted">
              {effect}
            </p>
          ) : null}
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
