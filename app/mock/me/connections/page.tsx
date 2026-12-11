import { Suspense } from "react";
import { ConnectionsScreen } from "@/components/mock/me/connections-screen";

/** useSearchParams (the ?state= preview) needs a Suspense boundary. */
export default function MockConnections() {
  return (
    <Suspense fallback={null}>
      <ConnectionsScreen />
    </Suspense>
  );
}
