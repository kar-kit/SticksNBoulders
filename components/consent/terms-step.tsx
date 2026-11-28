"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConsentSaveError, saveConsents } from "@/lib/legal/consent-store";
import type { ConsentState } from "@/lib/legal/consent";
import { CURRENT_VERSIONS, type ConsentSource } from "@/lib/legal/versions";
import { TERMS_COPY } from "./copy";
import { Tick } from "./tick";

/**
 * The required screen: 18 or over, and the Terms with the Privacy Policy.
 * Shown in /welcome to a new account (source "welcome") and as the
 * re-consent screen to an existing one (source "reconsent"); the words are
 * the same in both.
 *
 * Both boxes start unticked and nothing is recorded until Continue. The three
 * rows go in one request, so the server can refuse a Terms acceptance that
 * arrives without the age confirmation (lib/legal/versions.ts).
 *
 * The links open in a new tab so the ticks, and the screen behind them,
 * survive reading the documents.
 */
export function TermsStep({
  userId,
  source,
  onAccepted,
}: {
  userId: string;
  source: Extract<ConsentSource, "welcome" | "reconsent">;
  onAccepted: (state: ConsentState) => void;
}) {
  const headingId = useId();
  const [adult, setAdult] = useState(false);
  const [documents, setDocuments] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!adult || !documents) {
      setError(TERMS_COPY.missing);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const state = await saveConsents(userId, source, [
        { kind: "age18", version: CURRENT_VERSIONS.age18, granted: true },
        { kind: "terms", version: CURRENT_VERSIONS.terms, granted: true },
        { kind: "privacy", version: CURRENT_VERSIONS.privacy, granted: true },
      ]);
      onAccepted(state);
    } catch (caught) {
      setError(caught instanceof ConsentSaveError && caught.reason === "stale-version" ? TERMS_COPY.stale : TERMS_COPY.failed);
      setBusy(false);
    }
  };

  const link = (href: string, label: string) => (
    <a href={href} target="_blank" rel="noopener" className="text-accent-fill underline underline-offset-2">
      {label}
    </a>
  );

  return (
    <form onSubmit={submit} className="flex flex-1 flex-col gap-6" noValidate aria-labelledby={headingId}>
      <div className="flex flex-col gap-2">
        <h1 id={headingId} className="m-0 text-display font-semibold">
          {source === "welcome" ? TERMS_COPY.welcomeHeading : TERMS_COPY.reconsentHeading}
        </h1>
        {source === "reconsent" ? <p className="m-0 text-body text-muted">{TERMS_COPY.reconsentLead}</p> : null}
      </div>

      <div className="flex flex-col gap-3">
        <Tick checked={adult} onChange={setAdult} hint={TERMS_COPY.ageHint}>
          {TERMS_COPY.age}
        </Tick>
        <Tick checked={documents} onChange={setDocuments}>
          {TERMS_COPY.documentsBefore}
          {link("/terms", TERMS_COPY.terms)}
          {TERMS_COPY.documentsMiddle}
          {link("/privacy", TERMS_COPY.privacy)}
        </Tick>
      </div>

      {error ? (
        <p role="alert" className="m-0 text-ui text-foreground">
          {error}
        </p>
      ) : null}

      <Button type="submit" size="xl" block disabled={busy} className="mt-auto">
        {busy ? "Saving…" : TERMS_COPY.submit}
      </Button>
    </form>
  );
}
