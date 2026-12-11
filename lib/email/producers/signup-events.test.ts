import { describe, expect, it, vi } from "vitest";
import { outboxRowId } from "@/lib/email/outbox-id";
import { memoryOutbox } from "./memory-outbox";
import { enqueueSignupEmails, signupEmailRows, type SignupCreatedEvent } from "./signup-events";

const NOW = new Date("2026-12-11T10:00:00Z");
const base: SignupCreatedEvent = { userId: "u_new", coachId: "u_coach", code: "EA-4F7K2X9M", linkStatus: "linked", now: NOW };

describe("signupEmailRows", () => {
  it("a linked athlete queues the thank-you for them and the 'has joined' email for the coach", () => {
    const rows = signupEmailRows(base);
    expect(rows.map((r) => [r.kind, r.recipientId])).toEqual([
      ["welcome", "u_new"],
      ["access_redeemed", "u_coach"],
    ]);
    // The coach's row says who joined; the welcome names the coach it may name.
    expect(rows[1].refId).toBe("u_new");
    expect(rows[0].refId).toBe("u_coach");
    expect(rows.every((r) => r.seq === 1 && r.dueAt === NOW)).toBe(true);
  });

  it("a code that names no coach queues only the thank-you", () => {
    const rows = signupEmailRows({ ...base, coachId: null, linkStatus: null });
    expect(rows.map((r) => r.kind)).toEqual(["welcome"]);
    expect(rows[0].refId).toBeNull();
  });

  it.each([null, "linked-not-visible", "unknown-code", "self", "other-coach"])(
    "link status %j: no email to the coach, and the welcome names no coach",
    (linkStatus) => {
      const rows = signupEmailRows({ ...base, linkStatus });
      expect(rows.map((r) => r.kind)).toEqual(["welcome"]);
      expect(rows[0].refId).toBeNull();
    },
  );

  it("already-linked still lets the welcome name the coach, but never tells the coach someone joined", () => {
    const rows = signupEmailRows({ ...base, linkStatus: "already-linked" });
    expect(rows.map((r) => r.kind)).toEqual(["welcome"]);
    expect(rows[0].refId).toBe("u_coach");
  });

  it("never emails a coach about their own account", () => {
    expect(signupEmailRows({ ...base, coachId: "u_new" }).map((r) => r.kind)).toEqual(["welcome"]);
  });

  it("stores the code only as a hash, and the same hash on both rows", () => {
    const rows = signupEmailRows(base);
    expect(rows[0].subjectId).toMatch(/^[0-9a-f]{32}$/);
    expect(rows[1].subjectId).toBe(rows[0].subjectId);
    expect(JSON.stringify(rows)).not.toContain("4F7K2X9M");
  });
});

describe("enqueueSignupEmails", () => {
  it("writes both rows, and a replay of the same signup writes nothing new", async () => {
    const outbox = memoryOutbox();
    await enqueueSignupEmails(outbox, base, vi.fn());
    await enqueueSignupEmails(outbox, base, vi.fn());
    expect(outbox.rows.size).toBe(2);
    const subject = signupEmailRows(base)[0].subjectId;
    expect([...outbox.rows.keys()].sort()).toEqual(
      [outboxRowId({ kind: "welcome", subjectId: subject, recipientId: "u_new", seq: 1 }), outboxRowId({ kind: "access_redeemed", subjectId: subject, recipientId: "u_coach", seq: 1 })].sort(),
    );
    expect([...outbox.rows.values()].every((r) => r.status === "pending")).toBe(true);
  });

  it("never throws when the outbox is down, and says so in the log without an address", async () => {
    const outbox = memoryOutbox();
    outbox.failWith = Object.assign(new Error("table not found"), { code: 404 });
    const log = vi.fn();
    await expect(enqueueSignupEmails(outbox, base, log)).resolves.toBeUndefined();
    // One line per row, so one failure cannot hide the other.
    expect(log).toHaveBeenCalledTimes(2);
    expect(log.mock.calls.map((c) => String(c[0])).join("\n")).not.toMatch(/@/);
  });

  it("still queues the coach's email when the welcome row fails", async () => {
    const outbox = memoryOutbox();
    const create = outbox.create.bind(outbox);
    outbox.create = async (row) => {
      if (row.kind === "welcome") throw new Error("boom");
      return create(row);
    };
    await enqueueSignupEmails(outbox, base, vi.fn());
    expect([...outbox.rows.values()].map((r) => r.kind)).toEqual(["access_redeemed"]);
  });
});
