import { describe, expect, it } from "vitest";
import type { EarlyAccessTables } from "./early-access-admin";
import {
  countEarlyAccessSince,
  earlyAccessRowId,
  getEarlyAccessRequest,
  LEAD_ID,
  listEarlyAccessRequests,
  recordEarlyAccessRequest,
  recordEmailState,
  removeEarlyAccessRequest,
  toLeadRecord,
} from "./early-access-admin";
import { earlyAccessPermissions } from "./policy";

type Row = { $id: string } & Record<string, unknown>;

const DB = "db";
const NOW = new Date("2026-12-09T10:00:00.000Z");
const conflict = () => Object.assign(new Error("exists"), { code: 409, type: "row_already_exists" });
const notFound = () => Object.assign(new Error("none"), { code: 404, type: "row_not_found" });

/** An in-memory table that applies what it is sent, so a test cannot pass by ignoring arguments. */
function fake() {
  const rows = new Map<string, Row>();
  const writes: Array<{ op: string; rowId: string; data?: Record<string, unknown>; permissions?: string[] }> = [];
  const reads: string[][] = [];
  const tables: EarlyAccessTables = {
    async getRow({ rowId, tableId, queries }) {
      expect(tableId).toBe("early_access_requests");
      reads.push(queries ?? []);
      const row = rows.get(rowId);
      if (!row) throw notFound();
      return row;
    },
    async listRows({ queries, tableId }) {
      expect(tableId).toBe("early_access_requests");
      reads.push(queries);
      const all = [...rows.values()];
      const since = queries.find((q) => q.includes("greaterThanEqual"));
      const kept = since
        ? all.filter((r) => String(r.created_at) >= (JSON.parse(since).values[0] as string))
        : all;
      kept.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      return { rows: kept, total: kept.length };
    },
    writer: {
      async createRow({ rowId, data, permissions }) {
        writes.push({ op: "create", rowId, data, permissions });
        if (rows.has(rowId)) throw conflict();
        const row = { $id: rowId, ...data } as Row;
        rows.set(rowId, row);
        return row;
      },
      async updateRow({ rowId, data, permissions }) {
        writes.push({ op: "update", rowId, data, permissions });
        const row = rows.get(rowId);
        if (!row) throw notFound();
        Object.assign(row, data);
        return row;
      },
      async deleteRow({ rowId }) {
        writes.push({ op: "delete", rowId });
        if (!rows.delete(rowId)) throw notFound();
        return {};
      },
    },
  };
  return { tables, rows, writes, reads };
}

const request = {
  email: "coach@example.com",
  athletes: "6-15" as const,
  source: "hero",
  consentVersion: "2026-12-09",
  consentText: "No card. We will email you.",
};

describe("earlyAccessRowId", () => {
  it("is stable for an address, ignores case and padding, and is a valid Appwrite id", () => {
    const id = earlyAccessRowId("coach@example.com");
    expect(id).toBe(earlyAccessRowId("  Coach@Example.COM "));
    expect(id).toMatch(LEAD_ID);
    expect(id.length).toBeLessThanOrEqual(36);
    expect(id).not.toBe(earlyAccessRowId("other@example.com"));
  });

  it("does not contain the address", () => {
    expect(earlyAccessRowId("coach@example.com")).not.toContain("coach");
  });
});

describe("recordEarlyAccessRequest", () => {
  it("stores the lead server-only: empty permissions, both emails pending, nothing beyond the form's fields", async () => {
    const { tables, writes } = fake();
    const out = await recordEarlyAccessRequest(tables, DB, request, { now: () => NOW });

    expect(out.created).toBe(true);
    expect(writes).toHaveLength(1);
    expect(writes[0].permissions).toEqual(earlyAccessPermissions());
    expect(writes[0].permissions).toEqual([]);
    expect(writes[0].data).toEqual({
      email: "coach@example.com",
      athletes: "6-15",
      source: "hero",
      created_at: NOW.toISOString(),
      consent_version: "2026-12-09",
      consent_text: "No card. We will email you.",
      reply_status: "pending",
      notify_status: "pending",
      email_attempts: 0,
    });
    // The privacy promise, as a test: no IP, no user agent, no referrer, no name.
    expect(Object.keys(writes[0].data!).join(" ")).not.toMatch(/ip|agent|referr|name|header/i);
  });

  it("leaves the athlete band out when none was given, rather than writing null", async () => {
    const { tables, writes } = fake();
    await recordEarlyAccessRequest(tables, DB, { ...request, athletes: null }, { now: () => NOW });
    expect(writes[0].data).not.toHaveProperty("athletes");
  });

  it("returns the existing row for a second request from the same address, and writes nothing", async () => {
    const { tables, writes, rows } = fake();
    await recordEarlyAccessRequest(tables, DB, request, { now: () => NOW });
    rows.get(earlyAccessRowId(request.email))!.reply_status = "failed";
    const second = await recordEarlyAccessRequest(tables, DB, { ...request, email: "COACH@example.com".toLowerCase(), source: "pricing" }, { now: () => NOW });

    expect(second.created).toBe(false);
    expect(second.record.replyStatus).toBe("failed");
    expect(second.record.source).toBe("hero");
    expect(writes.filter((w) => w.op === "create")).toHaveLength(2); // the attempt, which the table refused
    expect(rows.size).toBe(1);
  });

  it("does not swallow a failure that is not a conflict", async () => {
    const { tables } = fake();
    tables.writer.createRow = async () => {
      throw Object.assign(new Error("down"), { code: 500, type: "general_server_error" });
    };
    await expect(recordEarlyAccessRequest(tables, DB, request)).rejects.toMatchObject({ code: 500 });
  });

  it("refuses a malformed source or an over-long consent text before writing", async () => {
    const { tables, writes } = fake();
    await expect(recordEarlyAccessRequest(tables, DB, { ...request, source: "<script>" })).rejects.toThrow(/source/);
    await expect(recordEarlyAccessRequest(tables, DB, { ...request, consentText: "x".repeat(301) })).rejects.toThrow(/consent/);
    expect(writes).toEqual([]);
  });
});

describe("reads", () => {
  it("names its columns on every read, so a new column is not fetched by accident", async () => {
    const { tables, reads } = fake();
    await recordEarlyAccessRequest(tables, DB, request, { now: () => NOW });
    await listEarlyAccessRequests(tables, DB);
    await getEarlyAccessRequest(tables, DB, earlyAccessRowId(request.email));
    await countEarlyAccessSince(tables, DB, NOW.toISOString());
    for (const queries of reads) expect(queries.some((q) => q.includes('"select"'))).toBe(true);
    const everything = reads.flat().join(" ");
    expect(everything).not.toContain("consent_text");
  });

  it("lists newest first and reports the total", async () => {
    const { tables } = fake();
    await recordEarlyAccessRequest(tables, DB, request, { now: () => new Date("2026-12-09T08:00:00Z") });
    await recordEarlyAccessRequest(tables, DB, { ...request, email: "b@example.com" }, { now: () => new Date("2026-12-09T09:00:00Z") });
    const { leads, total } = await listEarlyAccessRequests(tables, DB);
    expect(total).toBe(2);
    expect(leads.map((l) => l.email)).toEqual(["b@example.com", "coach@example.com"]);
  });

  it("counts requests since a time, for the hourly cap", async () => {
    const { tables } = fake();
    await recordEarlyAccessRequest(tables, DB, request, { now: () => new Date("2026-12-09T08:00:00Z") });
    await recordEarlyAccessRequest(tables, DB, { ...request, email: "b@example.com" }, { now: () => new Date("2026-12-09T09:30:00Z") });
    expect(await countEarlyAccessSince(tables, DB, "2026-12-09T09:00:00.000Z")).toBe(1);
    expect(await countEarlyAccessSince(tables, DB, "2026-12-09T07:00:00.000Z")).toBe(2);
  });

  it("returns null for an unknown or malformed id and throws on anything else", async () => {
    const { tables } = fake();
    expect(await getEarlyAccessRequest(tables, DB, "nope")).toBeNull();
    expect(await getEarlyAccessRequest(tables, DB, earlyAccessRowId("x@example.com"))).toBeNull();
    tables.getRow = async () => {
      throw Object.assign(new Error("no table"), { code: 404, type: "table_not_found" });
    };
    await expect(getEarlyAccessRequest(tables, DB, earlyAccessRowId("x@example.com"))).rejects.toMatchObject({ type: "table_not_found" });
  });
});

describe("recordEmailState", () => {
  it("moves only the named columns and stamps a sent time", async () => {
    const { tables, writes } = fake();
    const { record } = await recordEarlyAccessRequest(tables, DB, request, { now: () => NOW });
    const later = new Date("2026-12-09T10:00:05.000Z");
    await recordEmailState(tables, DB, record.id, { reply: "sent", notify: "failed", error: "timeout", attempts: 1 }, { now: () => later });
    expect(writes.at(-1)?.data).toEqual({
      reply_status: "sent",
      reply_at: later.toISOString(),
      notify_status: "failed",
      email_error: "timeout",
      email_attempts: 1,
    });
    expect(writes.at(-1)?.permissions).toEqual([]);
  });

  it("clears the error with null and caps its length to the column", async () => {
    const { tables, writes } = fake();
    const { record } = await recordEarlyAccessRequest(tables, DB, request, { now: () => NOW });
    await recordEmailState(tables, DB, record.id, { error: null });
    expect(writes.at(-1)?.data).toEqual({ email_error: null });
    await recordEmailState(tables, DB, record.id, { error: "x".repeat(100) });
    expect((writes.at(-1)?.data?.email_error as string).length).toBe(40);
  });
});

describe("removeEarlyAccessRequest", () => {
  it("deletes a request, and says so when there is none", async () => {
    const { tables, rows } = fake();
    const { record } = await recordEarlyAccessRequest(tables, DB, request, { now: () => NOW });
    expect(await removeEarlyAccessRequest(tables, DB, record.id)).toBe("deleted");
    expect(rows.size).toBe(0);
    expect(await removeEarlyAccessRequest(tables, DB, record.id)).toBe("not-found");
    expect(await removeEarlyAccessRequest(tables, DB, "../x")).toBe("not-found");
  });
});

describe("toLeadRecord", () => {
  it("reads a row defensively: unknown statuses are pending, missing optionals are null", () => {
    expect(toLeadRecord({ $id: "ea_x", email: "a@b.co", source: "hero", reply_status: "weird" })).toMatchObject({
      replyStatus: "pending",
      notifyStatus: "pending",
      athletes: null,
      replyAt: null,
      emailError: null,
      attempts: 0,
    });
  });
});
