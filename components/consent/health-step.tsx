"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { saveConsents } from "@/lib/legal/consent-store";
import { CURRENT_VERSIONS, type ConsentSource } from "@/lib/legal/versions";
import { HEALTH_COPY, TERMS_COPY } from "./copy";
import { Tick } from "./tick";

/**
 * Health-data consent, on a screen of its own (UK GDPR Art. 9(2)(a) wants it
 * explicit, and it must never ride along with the Terms). Unticked, optional
 * and plainly skippable: Continue with the box empty is the same as Skip, and
 * nothing is recorded either way. Only a tick writes a row.
 *
 * Shown in /welcome to a new account (source "welcome") and, after the
 * required step, in the re-consent popup to an existing account that has never
 * answered (source "reconsent"); the words are the same in both.
 */
export function HealthStep({
  userId,
  onDone,
  source = "welcome",
}: {
  userId: string;
  onDone: () => void;
  source?: Extract<ConsentSource, "welcome" | "reconsent">;
}) {
  const headingId = useId();
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!agreed) {
      onDone();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await saveConsents(userId, source, [{ kind: "health", version: CURRENT_VERSIONS.health, granted: true }]);
      onDone();
    } catch {
      setError(TERMS_COPY.failed);
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-1 flex-col gap-6" noValidate aria-labelledby={headingId}>
      <div className="flex flex-col gap-2">
        <h1 id={headingId} className="m-0 text-display font-semibold">
          {HEALTH_COPY.heading}
        </h1>
        <p className="m-0 text-body text-muted">{HEALTH_COPY.body}</p>
      </div>

      <Tick checked={agreed} onChange={setAgreed} hint={HEALTH_COPY.optional}>
        {HEALTH_COPY.agree}
      </Tick>

      {error ? (
        <p role="alert" className="m-0 text-ui text-foreground">
          {error}
        </p>
      ) : null}

      <div className="mt-auto flex flex-col gap-3">
        <Button type="submit" size="xl" block disabled={busy}>
          {busy ? "Saving…" : HEALTH_COPY.submit}
        </Button>
        <Button size="xl" block variant="secondary" disabled={busy} onClick={onDone}>
          {HEALTH_COPY.skip}
        </Button>
      </div>
    </form>
  );
}
