"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { saveConsents } from "@/lib/legal/consent-store";
import { CURRENT_VERSIONS, type ConsentSource } from "@/lib/legal/versions";
import { HEALTH_COPY, TERMS_COPY } from "./copy";
import { Tick } from "./tick";

/**
 * Health-data consent, on a screen of its own (UK GDPR Art. 9(2)(a) wants it
 * explicit, and it must never ride along with the Terms). Always unticked.
 *
 * Two modes, same question and same `body` and `agree` words:
 *
 * - `required` (a new account in /welcome, source "welcome"): the tick is a
 *   condition of creating the account (not of keeping it: withdrawing on Me
 *   switches the health features off and the account keeps working). No Skip; Continue without the box
 *   ticked says so and records nothing.
 * - not required (the re-consent popup, source "reconsent", for an existing
 *   account that has never answered): optional and plainly skippable. Continue
 *   with the box empty is the same as Skip and nothing is recorded either way.
 *   Existing accounts are never blocked on it.
 *
 * Only a tick writes a row. Withdrawal is on Me (privacy-settings.tsx) and is
 * unchanged by either mode.
 */
export function HealthStep({
  userId,
  onDone,
  source = "welcome",
  required = false,
}: {
  userId: string;
  onDone: () => void;
  source?: Extract<ConsentSource, "welcome" | "reconsent">;
  /** True only for a new sign-up. Removes Skip and refuses an empty box. */
  required?: boolean;
}) {
  const headingId = useId();
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!agreed) {
      if (required) setError(HEALTH_COPY.missing);
      else onDone();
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

      <Tick checked={agreed} onChange={setAgreed} hint={required ? HEALTH_COPY.required : HEALTH_COPY.optional}>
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
        {required ? null : (
          <Button size="xl" block variant="secondary" disabled={busy} onClick={onDone}>
            {HEALTH_COPY.skip}
          </Button>
        )}
      </div>
    </form>
  );
}
