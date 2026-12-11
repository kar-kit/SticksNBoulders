import { Query, TablesDB, type Client } from "node-appwrite";
import { EMAIL_OUTBOX_TABLE } from "@/lib/email/outbox";
import { outboxRowId } from "@/lib/email/outbox-id";
import type { EmailOutbox, OutboxRowInput, OutboxRowStored, OutboxStatus } from "@/lib/email/producers/ports";

/**
 * The outbox over Appwrite, written against the row shape in design D0
 * (schema v34, `email_outbox`). Server only: every call carries the API key,
 * and the table has no session permissions.
 *
 * The row id is `outboxRowId` from lib/email/outbox-id.ts (the foundation's own
 * derivation, so a row this writes and a row the flusher or another producer
 * computes for the same batch are the same row). A create with an existing id
 * is a 409, read here as "already enqueued".
 */

const isConflict = (error: unknown): boolean => (error as { code?: number } | null)?.code === 409;

export function adminEmailOutbox(client: Client, databaseId: string): EmailOutbox {
  const db = new TablesDB(client);
  return {
    async create(row: OutboxRowInput) {
      const data: Record<string, unknown> = {
        kind: row.kind,
        recipient_id: row.recipientId,
        subject_id: row.subjectId,
        seq: row.seq,
        status: "pending",
        due_at: row.dueAt.toISOString(),
        attempts: 0,
      };
      if (row.refId) data.ref_id = row.refId;
      try {
        await db.createRow({
          databaseId,
          tableId: EMAIL_OUTBOX_TABLE,
          rowId: outboxRowId(row),
          data,
          permissions: [],
        });
        return "created";
      } catch (error) {
        if (isConflict(error)) return "exists";
        throw error;
      }
    },
    async newest(kind, subjectId, recipientId) {
      const { rows } = await db.listRows({
        databaseId,
        tableId: EMAIL_OUTBOX_TABLE,
        queries: [
          Query.equal("kind", kind),
          Query.equal("subject_id", subjectId),
          Query.equal("recipient_id", recipientId),
          Query.orderDesc("seq"),
          Query.limit(1),
        ],
      });
      const row = rows[0] as Record<string, unknown> | undefined;
      if (!row) return null;
      return {
        id: String(row.$id),
        kind,
        subjectId,
        recipientId,
        refId: typeof row.ref_id === "string" ? row.ref_id : null,
        seq: Number(row.seq),
        dueAt: new Date(String(row.due_at)),
        status: String(row.status) as OutboxStatus,
      } satisfies OutboxRowStored;
    },
    async reschedule(id, patch) {
      const data: Record<string, unknown> = { due_at: patch.dueAt.toISOString() };
      if (patch.refId !== undefined) data.ref_id = patch.refId;
      await db.updateRow({ databaseId, tableId: EMAIL_OUTBOX_TABLE, rowId: id, data });
    },
  };
}
