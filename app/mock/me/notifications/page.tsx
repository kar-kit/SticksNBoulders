import { Suspense } from "react";
import { NotificationsScreen } from "@/components/mock/me/notifications-screen";

/** useSearchParams (the ?state= preview) needs a Suspense boundary. */
export default function MockNotifications() {
  return (
    <Suspense fallback={null}>
      <NotificationsScreen />
    </Suspense>
  );
}
