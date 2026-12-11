"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ME_TOKEN } from "@/lib/mock/me-data";
import { KeyIcon } from "./me-icons";
import { IconTile } from "./me-icons";
import { Group, SubHeader } from "./me-ui";

/** /mock/me/connections */
export function ConnectionsScreen() {
  const [revoked, setRevoked] = useState(false);

  return (
    <div className="pt-8 flex flex-1 flex-col gap-5 pb-6">
      <SubHeader title="Connections" />

      <Group
        label="Read API token"
        note="Connections are only shown to approved accounts. A token lets another tool read your training, and never write to it."
      >
        <div className="flex flex-col gap-3 px-3.5 py-3">
          <div className="flex items-center gap-3">
            <IconTile>
              <KeyIcon />
            </IconTile>
            {revoked ? (
              <span className="text-body text-muted">No active token.</span>
            ) : (
              <span className="flex min-w-0 flex-col gap-1">
                <span className="font-mono text-body">{ME_TOKEN.masked}</span>
                <span className="text-caption text-muted">
                  {ME_TOKEN.created}. {ME_TOKEN.lastUsed}.
                </span>
              </span>
            )}
          </div>
          <div className="flex gap-3">
            <Button block onClick={() => setRevoked(false)}>
              Create token
            </Button>
            {!revoked ? (
              <Button block variant="danger" onClick={() => setRevoked(true)}>
                Revoke
              </Button>
            ) : null}
          </div>
        </div>
      </Group>
    </div>
  );
}
