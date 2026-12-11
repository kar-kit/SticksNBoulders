import { OUTBOX_KINDS } from "./outbox";
import { outboxRowId } from "./outbox-id";
import { schema } from "@/appwrite/schema";

const base = { kind: "thread", subjectId: "set_1", recipientId: "user_1", seq: 1 } as const;

describe("outboxRowId", () => {
  it("is eo_ and 30 hex characters: 33, so it fits a row id", () => {
    const id = outboxRowId(base);
    expect(id).toMatch(/^eo_[a-f0-9]{30}$/);
    expect(id).toHaveLength(33);
  });

  it("is the same for the same batch, so a replayed event is a 409 and not a second email", () => {
    expect(outboxRowId({ ...base })).toBe(outboxRowId({ ...base }));
  });

  it("differs when any part of the batch key differs", () => {
    const id = outboxRowId(base);
    expect(outboxRowId({ ...base, kind: "clips_ready" })).not.toBe(id);
    expect(outboxRowId({ ...base, subjectId: "set_2" })).not.toBe(id);
    expect(outboxRowId({ ...base, recipientId: "user_2" })).not.toBe(id);
    expect(outboxRowId({ ...base, seq: 2 })).not.toBe(id);
  });

  it("cannot be confused by a separator inside an id", () => {
    // "a|b" + "c" and "a" + "b|c" must not hash alike. Appwrite ids cannot hold a pipe, so this is belt and braces.
    expect(outboxRowId({ ...base, subjectId: "a|b", recipientId: "c" })).not.toBe(outboxRowId({ ...base, subjectId: "a", recipientId: "b|c" }));
  });

  it("holds no address: the input is ids and a number", () => {
    expect(outboxRowId.length).toBe(1);
  });
});

describe("the outbox vocabulary matches the schema", () => {
  it("lists exactly the kinds the kind column allows", () => {
    const column = schema.tables.find((t) => t.id === "email_outbox")!.columns.find((c) => c.key === "kind")!;
    expect(column.type === "enum" ? [...column.elements] : []).toEqual([...OUTBOX_KINDS]);
  });
});
