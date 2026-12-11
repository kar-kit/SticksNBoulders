"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { StatsForm } from "@/components/onboarding/stats-form";
import { Button } from "@/components/ui/button";
import { STATS_COPY } from "@/lib/onboarding/stats";
import { useSession } from "@/lib/auth/session-context";

/**
 * Best lifts, sex and bodyweight, from Me: the same step /welcome asks, for an
 * athlete who skipped it or predates it. What is already stored is shown
 * read-only (a reported max beside its marker) and only what is missing is
 * asked. Everything is optional; "Not now" goes back to Me.
 */
export function StatsScreen() {
  const router = useRouter();
  const { state } = useSession();
  const [saved, setSaved] = useState(0);
  if (state.status !== "signed-in") return null;

  return (
    <div className="pt-8 flex flex-1 flex-col gap-5 pb-6">
      <Button variant="ghost" size="sm" className="self-start" onClick={() => router.push("/me")} aria-label="Back to Me">
        ← Me
      </Button>
      {saved > 0 ? (
        <p role="status" className="m-0 text-ui text-muted motion-safe:animate-rise-in">
          {STATS_COPY.saved}
        </p>
      ) : null}
      <StatsForm
        // Re-read after a save, so what was just typed shows as stored.
        key={saved}
        userId={state.user.id}
        variant="me"
        onFinish={(outcome) => {
          if (outcome === "saved") setSaved((n) => n + 1);
          else router.push("/me");
        }}
      />
    </div>
  );
}
