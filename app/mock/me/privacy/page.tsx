import { Suspense } from "react";
import { PrivacyScreen } from "@/components/mock/me/privacy-screen";

/** useSearchParams (the ?state= preview) needs a Suspense boundary. */
export default function MockPrivacy() {
  return (
    <Suspense fallback={null}>
      <PrivacyScreen />
    </Suspense>
  );
}
