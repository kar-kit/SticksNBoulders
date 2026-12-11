import { Suspense } from "react";
import { MeScreen } from "@/components/mock/me/me-screen";

/** useSearchParams (the ?state= preview) needs a Suspense boundary. */
export default function MockMe() {
  return (
    <Suspense fallback={null}>
      <MeScreen />
    </Suspense>
  );
}
