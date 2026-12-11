import { Client, Query, TablesDB } from "node-appwrite";
import { EMAIL_OUTBOX_TABLE, TERMINAL_STATUSES } from "@/lib/email/outbox";
import { outboxRowOf, type Finish, type OutboxRow, type OutboxStore } from "@/lib/email/flusher";
import type { RowWriter } from "./row-writer";
import { deleteEmailOutboxRow, updateEmailOutboxRow, type WriteDeps } from "./write";

/**
 * The flusher's view of `email_outbox` (schema v34, docs/email-notifications.md).
 *
 * The API key reads and writes here; a session never can (policy.ts stamps the
 * table for nobody). Every mutation goes through the write helper
 * (`updateEmailOutboxRow`, `deleteEmailOutboxRow`), so the state machine's
 * limits are checked in one place. Reads are bounded by a limit on every list
 * (the list guard) and use the two indexes the schema gives the flusher:
 * `idx_status_due` and `idx_recipient`.
 *
 * `claim` reads the row fresh and updates only if it is still pending. Appwrite
 * has no conditional update, so two flushers racing could both claim: the
 * runbook runs one at a time (systemd does not start a oneshot unit while one
 * runs, and a manual run takes the same lock), and the provider's idempotency
 * key is the second defence.
 */

export interface OutboxTables {
  listRows(params: { databaseId: string; tableId: string; queries: string[] }): Promise<{ rows: Array<Record<string, unknown>>; total?: number }>;
  getRow(params: { databaseId: string; tableId: string; rowId: string }): Promise<Record<string, unknown>>;
  writer: RowWriter;
}

export function adminOutboxTables(client: Client): OutboxTables {
  const db = new TablesDB(client);
  return {
    listRows: (params) => db.listRows(params) as unknown as Promise<{ rows: Array<Record<string, unknown>>; total?: number }>,
    getRow: (params) => db.getRow(params) as unknown as Promise<Record<string, unknown>>,
    writer: {
      createRow: (params) => db.createRow(params),
      updateRow: (params) => db.updateRow(params),
      deleteRow: (params) => db.deleteRow(params),
    },
  };
}

type Ctx = { tables: OutboxTables; databaseId: string; now: () => Date };

const writeDeps = (ctx: Ctx): WriteDeps => ({ writer: ctx.tables.writer, databaseId: ctx.databaseId, newId: () => "", now: ctx.now });

const list = async (ctx: Ctx, queries: string[]) =>
  (await ctx.tables.listRows({ databaseId: ctx.databaseId, tableId: EMAIL_OUTBOX_TABLE, queries })).rows;

export function adminOutboxStore(ctx: Ctx): OutboxStore {
  return {
    listDue: (now, limit, kinds) =>
      list(ctx, [
        Query.equal("status", "pending"),
        ...(kinds && kinds.length > 0 ? [Query.equal("kind", [...kinds])] : []),
        Query.lessThanEqual("due_at", now.toISOString()),
        Query.orderAsc("due_at"),
        Query.limit(limit),
      ]),

    listStaleSending: (claimedBefore, limit) =>
      list(ctx, [Query.equal("status", "sending"), Query.lessThanEqual("claimed_at", claimedBefore.toISOString()), Query.limit(limit)]),

    async claim(row, now, cutoff) {
      const fresh = await ctx.tables.getRow({ databaseId: ctx.databaseId, tableId: EMAIL_OUTBOX_TABLE, rowId: row.id });
      if (fresh.status !== "pending") return false;
      // A producer may have moved a debounced row on since it was listed (a program edit reschedules `due_at`): not due now, not ours.
      const due = typeof fresh.due_at === "string" ? new Date(fresh.due_at).getTime() : NaN;
      if (!(due <= now.getTime())) return false;
      await updateEmailOutboxRow(writeDeps(ctx), row.id, { status: "sending", claimedAt: now, ...(cutoff ? { cutoff } : {}) });
      return true;
    },

    async release(row) {
      await updateEmailOutboxRow(writeDeps(ctx), row.id, { status: "pending", claimedAt: null });
    },

    async finish(row, outcome: Finish) {
      const deps = writeDeps(ctx);
      switch (outcome.to) {
        case "sent":
          await updateEmailOutboxRow(deps, row.id, { status: "sent", sentAt: outcome.at, providerId: outcome.providerId });
          return;
        case "skipped":
          await updateEmailOutboxRow(deps, row.id, { status: "skipped", skipReason: outcome.reason, claimedAt: null });
          return;
        case "failed":
          await updateEmailOutboxRow(deps, row.id, { status: "failed", attempts: outcome.attempts });
          return;
        case "retry":
          // A counted retry (a new idempotency key) re-reads its window up to the new send time: a row that is pending again is, to a
          // producer, an open window. A same-key retry keeps the cutoff so the payload is identical.
          await updateEmailOutboxRow(deps, row.id, {
            status: "pending",
            attempts: outcome.attempts,
            dueAt: outcome.dueAt,
            claimedAt: null,
            ...(outcome.keepCutoff ? {} : { cutoff: null }),
          });
          return;
      }
    },

    async countSentSince(recipientId, since) {
      const rows = await list(ctx, [Query.equal("recipient_id", recipientId), Query.equal("status", "sent"), Query.greaterThanEqual("sent_at", since.toISOString()), Query.limit(100)]);
      return rows.length;
    },

    async countAllSentSince(since) {
      // `total` counts every match, not the page; the page is one row. A store that cannot say how many is an error, never zero:
      // the budget must not read "nothing sent today" when it does not know.
      const result = await ctx.tables.listRows({
        databaseId: ctx.databaseId,
        tableId: EMAIL_OUTBOX_TABLE,
        queries: [Query.equal("status", "sent"), Query.greaterThanEqual("sent_at", since.toISOString()), Query.limit(1)],
      });
      if (typeof result.total !== "number") throw new Error("email outbox: no total in the count");
      return result.total;
    },

    listExpired: async (before, limit) => {
      const pages = await Promise.all(
        TERMINAL_STATUSES.map((status) => list(ctx, [Query.equal("status", status), Query.lessThan("due_at", before.toISOString()), Query.limit(limit)])),
      );
      return pages.flat().slice(0, limit);
    },

    async remove(row: OutboxRow) {
      await deleteEmailOutboxRow(writeDeps(ctx), row.id);
    },
  };
}

export { outboxRowOf };
