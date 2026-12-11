"use client";

import { useEffect, useId, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { healthStatus, holds } from "@/lib/legal/consent";
import {
  deleteHeldHealth,
  finishHealthSync,
  knownConsents,
  readMyConsents,
  saveConsentsWithSync,
  subscribeConsents,
} from "@/lib/legal/consent-store";
import { HEALTH_DELETE_COPY, HEALTH_SWITCH_COPY } from "@/lib/legal/health-gate-copy";
import { replayParkedHealth } from "@/appwrite/documents/browser-writer";
import { CURRENT_VERSIONS } from "@/lib/legal/versions";
import { Button } from "@/components/ui/button";
import { CheckCircleIcon, DocIcon, HeartIcon } from "@/components/ui/settings-icons";
import { ContentRow, Group, SwitchRow, ValueRow } from "@/components/profile/settings-list";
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
 *
 * While it is off, "Delete what's held now" deletes what is held without
 * waiting for the 90 days (`deleteHeldHealth`). Behind a confirm, because
 * unlike every other control here it cannot be undone.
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
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteResult, setDeleteResult] = useState<string | null>(null);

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
      const finished = sync ? sync.complete || (await finishHealthSync(10, userId, undefined, sync.cursor)) : true;
      if (turningOn) void replayParkedHealth(userId).catch(() => {});
      setEffect(finished ? (turningOn ? HEALTH_SWITCH_COPY.doneOn : HEALTH_SWITCH_COPY.doneOff) : HEALTH_SWITCH_COPY.incomplete);
    } catch {
      setEffect(null);
      setError(PRIVACY_COPY.failed);
    } finally {
      setBusy(false);
    }
  };

  const deleteHeld = async () => {
    setBusy(true);
    setError(null);
    setConfirmingDelete(false);
    try {
      const outcome = await deleteHeldHealth(userId);
      setDeleteResult(outcome === "deleted" ? HEALTH_DELETE_COPY.done : outcome === "nothing" ? HEALTH_DELETE_COPY.nothing : HEALTH_DELETE_COPY.failed);
    } catch {
      setDeleteResult(null);
      setError(HEALTH_DELETE_COPY.failed);
    } finally {
      setBusy(false);
    }
  };

  const documents = state?.terms && holds(state, "terms") && holds(state, "privacy") ? `Accepted ${consentDate(state.terms.acceptedAt)}` : "Not accepted";
  const adult = state && holds(state, "age18") ? "Confirmed" : "Not confirmed";

  return (
    <div className="flex flex-col gap-5">
      <Group label={PRIVACY_COPY.heading}>
        {!state ? (
          <p
            className="m-0 px-3.5 py-3 text-ui text-muted"
            role={failedToLoad ? "status" : undefined}
            aria-busy={!failedToLoad}
          >
            {failedToLoad ? PRIVACY_COPY.unavailable : " "}
          </p>
        ) : (
          <>
            <ValueRow
              icon={<DocIcon />}
              label={
                <>
                  <Link href="/terms" className="underline underline-offset-2">
                    Terms
                  </Link>{" "}
                  and{" "}
                  <Link href="/privacy" className="underline underline-offset-2">
                    Privacy Policy
                  </Link>
                </>
              }
              value={documents}
            />
            <ValueRow icon={<CheckCircleIcon />} label={PRIVACY_COPY.age} value={adult} />
          </>
        )}
      </Group>

      {state ? (
        <Group label="Your consent">
          {/* One tap each way, no confirm sheet: withdrawing is as easy as
              agreeing (Art. 7(3)). The state is said in words as well as drawn. */}
          <SwitchRow
            icon={<HeartIcon />}
            label={PRIVACY_COPY.health}
            hint={PRIVACY_COPY.healthHint}
            checked={on}
            disabled={busy}
            onChange={() => void toggle()}
            status={on ? "On" : "Off"}
          />
          {status === "outdated" ? (
            <ContentRow>
              <p className="m-0 text-ui text-muted">{PRIVACY_COPY.outdated}</p>
            </ContentRow>
          ) : null}
          {!on && status !== "outdated" ? (
            <ContentRow>
              <p className="m-0 text-ui text-muted">
                {status === "withdrawn" ? HEALTH_SWITCH_COPY.offEffect : HEALTH_SWITCH_COPY.offEffectNever}
              </p>
            </ContentRow>
          ) : null}
          {!on ? (
            confirmingDelete ? (
              <ContentRow>
                <div role="alertdialog" aria-labelledby={`${headingId}-delete`} className="flex flex-col gap-2">
                  <p id={`${headingId}-delete`} className="m-0 text-body font-semibold">
                    {HEALTH_DELETE_COPY.confirmTitle}
                  </p>
                  <p className="m-0 text-ui text-muted">{HEALTH_DELETE_COPY.confirmBody}</p>
                  <div className="flex gap-2">
                    <Button variant="danger" block disabled={busy} onClick={() => void deleteHeld()}>
                      {HEALTH_DELETE_COPY.confirm}
                    </Button>
                    <Button variant="secondary" block disabled={busy} onClick={() => setConfirmingDelete(false)}>
                      {HEALTH_DELETE_COPY.cancel}
                    </Button>
                  </div>
                </div>
              </ContentRow>
            ) : (
              <ContentRow>
                <Button
                  variant="secondary"
                  disabled={busy}
                  className="self-start"
                  onClick={() => {
                    setDeleteResult(null);
                    setConfirmingDelete(true);
                  }}
                >
                  {HEALTH_DELETE_COPY.button}
                </Button>
              </ContentRow>
            )
          ) : null}
          {deleteResult ? (
            <p role="status" className="m-0 px-3.5 py-3 text-ui text-muted">
              {deleteResult}
            </p>
          ) : null}
          {effect ? (
            <p role="status" className="m-0 px-3.5 py-3 text-ui text-muted">
              {effect}
            </p>
          ) : null}
        </Group>
      ) : null}

      {error ? (
        <p role="alert" className="m-0 text-ui text-foreground">
          {error}
        </p>
      ) : null}
    </div>
  );
}
