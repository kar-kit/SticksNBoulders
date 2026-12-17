"use client";

import { ParkedPopup } from "@/components/video/parked-popup";
import { useParkedExist } from "@/lib/video/use-parked-exist";

/**
 * The athlete-shell prompts about clips on this phone. Athlete shell only: the
 * coach layout does not mount it, so a coach never sees them.
 *
 * The popup is mounted only while a clip is parked. It needs the exercise
 * library and the training state, and an athlete with nothing parked (almost
 * everyone, almost always) has no use for either here.
 */
export function ClipPrompts({ athleteId }: { athleteId: string }) {
  const parked = useParkedExist(athleteId);
  return parked ? <ParkedPopup athleteId={athleteId} noticePending={false} /> : null;
}
