import { Suspense } from "react";
import { CoachSettingsScreen } from "@/components/mock/me/coach-settings-screen";

/** useSearchParams (the ?state= preview) needs a Suspense boundary. */
export default function MockCoachSettings() {
  return (
    <Suspense fallback={null}>
      <CoachSettingsScreen />
    </Suspense>
  );
}
