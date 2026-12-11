// @vitest-environment node
import { AppwriteException } from "node-appwrite";
import { describe, expect, it } from "vitest";
import { adminContentReader, type ContentTables } from "./email-content-admin";

const parsed = (queries: string[]) => queries.map((q) => JSON.parse(q) as { method: string; attribute?: string; values?: unknown[] });

function tables(over: Partial<ContentTables> = {}): ContentTables & { listed: string[][] } {
  const listed: string[][] = [];
  return {
    listed,
    listRows: async ({ queries }) => {
      listed.push(queries);
      return { rows: [{ $id: "a" }] };
    },
    getRow: async () => ({ $id: "a" }),
    getUser: async () => ({ email: "someone@example.invalid" }),
    getFile: async () => ({ $createdAt: "2026-12-13T17:50:00.000Z" }),
    ...over,
  };
}

describe("the admin content reader", () => {
  it("lists with equality, an order, a cursor and always a limit", async () => {
    const t = tables();
    await adminContentReader(t, "db").listRows("sets", { athlete_id: "ath1", status: ["a", "b"] }, { limit: 50, orderAsc: "logged_at", after: "row9" });
    expect(parsed(t.listed[0])).toEqual([
      { method: "equal", attribute: "athlete_id", values: ["ath1"] },
      { method: "equal", attribute: "status", values: ["a", "b"] },
      { method: "orderAsc", attribute: "logged_at" },
      { method: "cursorAfter", values: ["row9"] },
      { method: "limit", values: [50] },
    ]);
  });

  it("reads a missing row and a missing user as null, and any other failure as a throw", async () => {
    const missing = new AppwriteException("not found", 404, "row_not_found");
    const down = new AppwriteException("server error", 500, "general_server_error");
    const reader = adminContentReader(tables({ getRow: async () => { throw missing; }, getUser: async () => { throw missing; } }), "db");
    expect(await reader.getRow("sets", "x")).toBeNull();
    expect(await reader.userEmail("u")).toBeNull();
    const broken = adminContentReader(tables({ getRow: async () => { throw down; }, getUser: async () => { throw down; } }), "db");
    await expect(broken.getRow("sets", "x")).rejects.toThrow();
    await expect(broken.userEmail("u")).rejects.toThrow();
  });

  it("returns the account's address, and null for an account without one", async () => {
    expect(await adminContentReader(tables(), "db").userEmail("u")).toBe("someone@example.invalid");
    expect(await adminContentReader(tables({ getUser: async () => ({ email: "" }) }), "db").userEmail("u")).toBeNull();
    expect(await adminContentReader(tables({ getUser: async () => ({}) }), "db").userEmail("u")).toBeNull();
  });

  it("reads a file's creation time, null for a missing file or an unreadable date", async () => {
    expect(await adminContentReader(tables(), "db").fileCreatedAt("set_videos", "f")).toEqual(new Date("2026-12-13T17:50:00.000Z"));
    const missing = new AppwriteException("not found", 404, "storage_file_not_found");
    expect(await adminContentReader(tables({ getFile: async () => { throw missing; } }), "db").fileCreatedAt("set_videos", "f")).toBeNull();
    expect(await adminContentReader(tables({ getFile: async () => ({ $createdAt: "nope" }) }), "db").fileCreatedAt("set_videos", "f")).toBeNull();
  });

  it("has no way to write: the interface offers reads only", () => {
    expect(Object.keys(adminContentReader(tables(), "db")).sort()).toEqual(["fileCreatedAt", "getRow", "listRows", "userEmail"]);
  });
});
