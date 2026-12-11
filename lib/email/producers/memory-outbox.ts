import { outboxRowId } from "./appwrite-outbox";
import type { EmailOutbox, OutboxKind, OutboxRowInput, OutboxRowStored } from "./ports";

/**
 * An in-memory outbox for tests and for the fixture run of the weekly script.
 * It applies the same rules as the table: a deterministic id, a second create
 * with that id is "exists", and nothing is ever sent.
 */
export interface MemoryOutbox extends EmailOutbox {
  rows: Map<string, OutboxRowStored>;
  /** Make the next calls reject, as a missing table or an outage would. */
  failWith: unknown;
}

export function memoryOutbox(): MemoryOutbox {
  const rows = new Map<string, OutboxRowStored>();
  const outbox: MemoryOutbox = {
    rows,
    failWith: null,
    async create(row: OutboxRowInput) {
      if (outbox.failWith) throw outbox.failWith;
      const id = outboxRowId(row.kind, row.subjectId, row.recipientId, row.seq);
      if (rows.has(id)) return "exists";
      rows.set(id, { ...row, refId: row.refId ?? null, id, status: "pending" });
      return "created";
    },
    async newest(kind: OutboxKind, subjectId: string, recipientId: string) {
      if (outbox.failWith) throw outbox.failWith;
      const found = [...rows.values()]
        .filter((r) => r.kind === kind && r.subjectId === subjectId && r.recipientId === recipientId)
        .sort((a, b) => b.seq - a.seq)[0];
      return found ? { ...found } : null;
    },
    async reschedule(id, patch) {
      if (outbox.failWith) throw outbox.failWith;
      const row = rows.get(id);
      if (!row) throw Object.assign(new Error("row not found"), { code: 404 });
      row.dueAt = patch.dueAt;
      if (patch.refId !== undefined) row.refId = patch.refId;
    },
  };
  return outbox;
}
