import { createHash } from "node:crypto";
import type { OutboxKind } from "./outbox";

/**
 * The row id of an outbox row: `eo_` and 30 hex characters of
 * sha256 of the JSON array [kind, subject, recipient, seq], 33 characters, the same trick as the
 * early-access rows (`ea_`) and health holds (`h_`).
 *
 * Deterministic on purpose. A producer that runs twice (both event spellings
 * can fire for one write, and a Function can run late or twice) computes the
 * same id, so the second create fails with 409, which a producer reads as
 * "already enqueued" and counts as success. The row stores no address, so the
 * hash input is ids only.
 */
export function outboxRowId(input: { kind: OutboxKind; subjectId: string; recipientId: string; seq: number }): string {
  // JSON, not a delimiter join: ["thread","a|b","c",1] and ["thread","a","b|c",1] must not collide.
  const hash = createHash("sha256")
    .update(JSON.stringify([input.kind, input.subjectId, input.recipientId, input.seq]))
    .digest("hex");
  return `eo_${hash.slice(0, 30)}`;
}
