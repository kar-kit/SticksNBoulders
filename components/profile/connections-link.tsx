"use client";

import { useEffect, useState } from "react";
import { mayUseConnections } from "@/lib/api/token-store";
import { LinkIcon } from "@/components/ui/settings-icons";
import { NavRow } from "./settings-list";

/**
 * The Connections row on Me (F29), drawn only once the server has said this
 * user is on API_TOKEN_USER_IDS. Everyone else never sees it, not even for a
 * frame: it starts hidden and a refusal or a failure leaves it hidden.
 */
export function ConnectionsLink({ userId }: { userId: string }) {
  const [allowed, setAllowed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    mayUseConnections(userId)
      .then((ok) => {
        if (!cancelled) setAllowed(ok);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [userId]);

  if (!allowed) return null;
  return <NavRow icon={<LinkIcon />} href="/me/connections" label="Connections" hint="API tokens" />;
}
