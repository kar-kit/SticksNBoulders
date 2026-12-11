"use client";

import { lazy, Suspense } from "react";
import { ExportLog } from "@/components/export/export-log";
import { ContentRow, Group, NavRow, SubHeader } from "@/components/profile/settings-list";
import { DownloadIcon, MailIcon } from "@/components/ui/settings-icons";
import { useSession } from "@/lib/auth/session-context";
import { CONTACT_EMAIL } from "@/lib/marketing/config";

/** Me, Privacy (docs/consent.md). Folded away at build time with NEXT_PUBLIC_CONSENT_FLOW unset. */
const PrivacySettings =
  process.env.NEXT_PUBLIC_CONSENT_FLOW === "on" ? lazy(() => import("@/components/consent/privacy-settings")) : null;

/**
 * Me, Privacy and data: what was agreed and the one consent switch (health
 * information, withdrawn in one tap with no confirm), the training-log export,
 * and Help.
 *
 * Help is the support address the rest of the app prints (CONTACT_EMAIL). There
 * is no guides route, so there is no Guides row.
 */
export function PrivacyScreen() {
  const { state } = useSession();
  if (state.status !== "signed-in") return null;

  return (
    <div className="pt-8 flex flex-col gap-5 pb-6">
      <SubHeader title="Privacy and data" />

      {PrivacySettings ? (
        <Suspense fallback={null}>
          <PrivacySettings userId={state.user.id} />
        </Suspense>
      ) : null}

      <Group label="Your data">
        <ContentRow icon={<DownloadIcon />}>
          <ExportLog athleteId={state.user.id} athleteName={state.user.name} audience="athlete" labelled={false} />
        </ContentRow>
      </Group>

      <Group label="Help">
        <NavRow
          icon={<MailIcon />}
          href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent("Sticks N Boulders help")}`}
          external
          label="Email support"
        />
      </Group>
    </div>
  );
}
