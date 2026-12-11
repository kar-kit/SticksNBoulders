"use client";

import { useEffect, useState } from "react";
import { healthStatus, needsRequired } from "@/lib/legal/consent";
import { readMyConsents } from "@/lib/legal/consent-store";
import { AlphaStep } from "./alpha-step";
import { HealthStep } from "./health-step";
import { TermsStep } from "./terms-step";

/**
 * The consent steps at the front of /welcome, before coach or athlete
 * (docs/onboarding.md, docs/consent.md). Loaded only with
 * NEXT_PUBLIC_CONSENT_FLOW on, through a lazy import in welcome-screen.tsx.
 *
 *   1. 18+ and the Terms with the Privacy Policy. Required.
 *   2. Health information. Required, unticked, its own tick, no skip: a new
 *      account cannot finish sign-up without it. Withdrawable any time on Me,
 *      after which the rest of the app keeps working.
 *   3. The private-alpha notice.
 *
 * Asks what is already recorded first, so someone who reloads halfway is not
 * asked to accept again (the route would write nothing for it anyway). A
 * failed read starts at step 1: the write is the check that matters, and it
 * says so if it cannot reach the server.
 */

type Step = "loading" | "terms" | "health" | "alpha";

export default function WelcomeConsent({ userId, onDone }: { userId: string; onDone: () => void }) {
  const [step, setStep] = useState<Step>("loading");

  useEffect(() => {
    let cancelled = false;
    void readMyConsents(userId, { fresh: true })
      .then((state) => {
        if (cancelled) return;
        if (needsRequired(state)) setStep("terms");
        else setStep(healthStatus(state) === "granted" ? "alpha" : "health");
      })
      .catch(() => {
        if (!cancelled) setStep("terms");
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  if (step === "loading") return <div className="min-h-dvh bg-background" aria-busy="true" />;

  return (
    <main className="pt-safe-8 flex min-h-dvh flex-col gap-7 px-6 pb-8">
      {step === "terms" ? (
        <TermsStep
          userId={userId}
          source="welcome"
          onAccepted={(state) => setStep(healthStatus(state) === "granted" ? "alpha" : "health")}
        />
      ) : step === "health" ? (
        <HealthStep userId={userId} required onDone={() => setStep("alpha")} />
      ) : (
        <AlphaStep onDone={onDone} />
      )}
    </main>
  );
}
