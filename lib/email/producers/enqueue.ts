import { createEmailOutboxRow, type CreateEmailOutboxInput, type WriteDeps } from "@/appwrite/documents/write";
import { outboxRowId } from "../outbox-id";

/**
 * The producers' one write: plan an email as a `pending` outbox row.
 *
 * A thin layer over `createEmailOutboxRow` (which owns the column set, the
 * server-only stamp and the validation) that supplies the deterministic id and
 * reads Appwrite's 409 as what it means to a producer: already planned. Both
 * event spellings, a late Function and a Function that ran twice all land on
 * the same id, so a conflict is success. Anything else throws and the caller
 * decides it must never take the Function down.
 */

export type EnqueuePlan = Omit<CreateEmailOutboxInput, "rowId">;

/** Appwrite's "row already exists", which `restTables.createRow` surfaces as `code: 409`. */
export const isConflict = (error: unknown): boolean =>
  Boolean(error) && typeof error === "object" && (error as { code?: unknown }).code === 409;

export async function enqueue(deps: WriteDeps, plan: EnqueuePlan): Promise<"created" | "exists"> {
  try {
    await createEmailOutboxRow(deps, {
      ...plan,
      rowId: outboxRowId({ kind: plan.kind, subjectId: plan.subjectId, recipientId: plan.recipientId, seq: plan.seq }),
    });
    return "created";
  } catch (error) {
    if (isConflict(error)) return "exists";
    throw error;
  }
}
