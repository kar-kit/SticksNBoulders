import { readFileSync } from "node:fs";

/**
 * The audit script cannot run in CI (it needs a live Appwrite), so the one
 * promise it makes to the email flusher is pinned by reading its source: every
 * outbox row it plans, real or forged, is due a year ahead, and its teardown
 * knows the table. A row the flusher can claim is a row that could be sent.
 */
const source = readFileSync("scripts/appwrite-audit.mts", "utf8");

describe("the permission audit and the email outbox", () => {
  it("plans every outbox row, real or forged, with a due time a year ahead", () => {
    expect(source).toMatch(/const INERT_DUE_AT = \(\) => new Date\(Date\.now\(\) \+ 365 \* 86_400_000\)/);
    expect(source).toMatch(/createEmailOutboxRow\(adminDeps, \{[\s\S]*?dueAt: new Date\(INERT_DUE_AT\(\)\)/);
    expect(source).toMatch(/"email_outbox", ID\.unique\(\)[\s\S]*?due_at: INERT_DUE_AT\(\)/);
    // No outbox fixture is due "now".
    const outboxLines = source.split("\n").filter((line) => line.includes('"email_outbox"') && line.includes("due_at"));
    for (const line of outboxLines) expect(line).not.toMatch(/due_at: now\(\)/);
  });

  it("deletes what it planned, by id and again by recipient", () => {
    expect(source).toContain('createdRows.push({ table: "email_outbox", id: outboxId })');
    expect(source).toMatch(/email_outbox: \["recipient_id"\]/);
  });
});
