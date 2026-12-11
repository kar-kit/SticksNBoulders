import { createEmailOutboxRow, type WriteDeps } from "./write";
import { outboxRowId } from "@/lib/email/outbox-id";

const calls: Array<Record<string, unknown>> = [];
const deps: WriteDeps = {
  databaseId: "db",
  newId: () => "unused",
  now: () => new Date("2026-12-11T10:00:00.000Z"),
  writer: {
    createRow: async (params) => {
      calls.push(params as unknown as Record<string, unknown>);
      return { $id: params.rowId };
    },
    updateRow: async () => {
      throw new Error("not expected");
    },
    deleteRow: async () => {
      throw new Error("not expected");
    },
  },
};

const input = (over: Partial<Parameters<typeof createEmailOutboxRow>[1]> = {}) => {
  const base = { kind: "thread" as const, recipientId: "coach_1", subjectId: "set_1", seq: 1 };
  return { rowId: outboxRowId(base), ...base, dueAt: new Date("2026-12-11T10:15:00.000Z"), ...over };
};

beforeEach(() => {
  calls.length = 0;
});

describe("createEmailOutboxRow", () => {
  it("plans a pending row with no attempts, due when asked, stamped for nobody", async () => {
    await createEmailOutboxRow(deps, input({ refId: "ath_1", since: new Date("2026-12-11T09:55:00.000Z") }));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      databaseId: "db",
      tableId: "email_outbox",
      permissions: [],
      data: {
        kind: "thread",
        recipient_id: "coach_1",
        subject_id: "set_1",
        ref_id: "ath_1",
        seq: 1,
        status: "pending",
        due_at: "2026-12-11T10:15:00.000Z",
        since: "2026-12-11T09:55:00.000Z",
        attempts: 0,
      },
    });
  });

  it("writes ids and timings only: no address, name or text can be passed in", async () => {
    await createEmailOutboxRow(deps, input());
    const keys = Object.keys(calls[0].data as object).sort();
    expect(keys).toEqual(["attempts", "due_at", "kind", "recipient_id", "seq", "status", "subject_id"]);
  });

  it("omits the optional columns when not given, rather than writing null", async () => {
    await createEmailOutboxRow(deps, input());
    expect(calls[0].data).not.toHaveProperty("ref_id");
    expect(calls[0].data).not.toHaveProperty("since");
  });

  it.each([
    ["an unknown kind", { kind: "newsletter" as never }],
    ["an empty recipient", { recipientId: "" }],
    ["an address as a recipient", { recipientId: "sam.athlete.with.a.long.name@example.com.and.more" }],
    ["a subject over 36 characters", { subjectId: "x".repeat(37) }],
    ["a ref over 36 characters", { refId: "x".repeat(37) }],
    ["seq 0", { seq: 0 }],
    ["a fractional seq", { seq: 1.5 }],
    ["a row id that is not from outboxRowId", { rowId: "whatever" }],
  ])("refuses %s, writing nothing", async (_name, over) => {
    await expect(createEmailOutboxRow(deps, input(over))).rejects.toThrow(/email outbox/);
    expect(calls).toEqual([]);
  });

  it("lets a 409 through, which a producer reads as already enqueued", async () => {
    const conflict = Object.assign(new Error("exists"), { code: 409 });
    const failing: WriteDeps = { ...deps, writer: { ...deps.writer, createRow: async () => Promise.reject(conflict) } };
    await expect(createEmailOutboxRow(failing, input())).rejects.toMatchObject({ code: 409 });
  });
});
