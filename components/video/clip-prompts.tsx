"use client";

import { useState } from "react";
import { ParkedPopup } from "@/components/video/parked-popup";
import { RemovalNotice } from "@/components/video/removal-notice";
import { useDeletionNotices } from "@/lib/video/use-deletion-notices";
import { useReconsentUp } from "@/lib/video/use-reconsent-up";
import { useParkedExist } from "@/lib/video/use-parked-exist";

/**
 * The athlete-shell prompts about clips on this phone: the removal notice, then
 * the waiting popup, never both at once (one question at a time on app open,
 * Video Upload UI Proposal principle 8). Athlete shell only: the coach layout
 * does not mount it, so a coach never sees them.
 *
 * The re-consent screen goes before both (use-reconsent-up.ts). Each is mounted
 * only when it has something to say. They need the exercise
 * library and the training state, and an athlete with nothing parked or removed
 * (almost everyone, almost always) has no use for either here. The notice stays
 * mounted once it has appeared, so it can fade out when it is answered.
 */
export function ClipPrompts({ athleteId }: { athleteId: string }) {
  const parked = useParkedExist(athleteId);
  const { notices, reload } = useDeletionNotices(athleteId);
  const pending = notices ?? [];
  const [noticeSeen, setNoticeSeen] = useState(false);
  if (pending.length > 0 && !noticeSeen) setNoticeSeen(true);
  // Asked only when there is something to show, so an athlete with nothing parked
  // or removed causes no read of the consents table from here.
  const reconsentUp = useReconsentUp(athleteId, parked || noticeSeen);

  return (
    <>
      {noticeSeen ? <RemovalNotice athleteId={athleteId} notices={pending} reload={reload} held={reconsentUp} /> : null}
      {/* Held until the notices have been read: null is "not read yet", not "none". */}
      {parked ? (
        <ParkedPopup
          athleteId={athleteId}
          noticePending={notices === null || pending.length > 0}
          reconsentUp={reconsentUp}
        />
      ) : null}
    </>
  );
}
