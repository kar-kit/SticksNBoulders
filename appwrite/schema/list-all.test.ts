// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { FAKE_DEFAULT_LIMIT, fakeListPage } from "./list-fake";
import { listAll } from "./list-all";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `t${String(i + 1).padStart(2, "0")}`);

describe("the fake list", () => {
  it("answers 25 of 26 by default, with the true total, as the live instance did", () => {
    const page = fakeListPage(ids(26));
    expect(page.items).toHaveLength(FAKE_DEFAULT_LIMIT);
    expect(page.total).toBe(26);
  });
});

describe("listAll", () => {
  const source = (all: string[]) => vi.fn(async (queries: string[]) => fakeListPage(all, queries));

  it("returns the 26th item that an unlimited call hides", async () => {
    const call = source(ids(26));
    const out = await listAll("tables", call, (r) => r.items);
    expect(out).toHaveLength(26);
    expect(out.at(-1)).toBe("t26");
  });

  it("pages past one page, in order, without repeating", async () => {
    const out = await listAll("things", source(ids(250)), (r) => r.items);
    expect(out).toEqual(ids(250));
  });

  it("makes one call for an empty list and one for a list that fits", async () => {
    const empty = source([]);
    expect(await listAll("none", empty, (r) => r.items)).toEqual([]);
    expect(empty).toHaveBeenCalledTimes(1);
    const few = source(ids(3));
    expect(await listAll("few", few, (r) => r.items)).toHaveLength(3);
    expect(few).toHaveBeenCalledTimes(1);
  });

  it("does not take a short page for the end while the server says there is more", async () => {
    // A server that caps pages below what was asked for.
    const capped = vi.fn(async (queries: string[]) => {
      const page = fakeListPage(ids(30), queries);
      return { total: page.total, items: page.items.slice(0, 10) };
    });
    expect(await listAll("capped", capped, (r) => r.items)).toHaveLength(30);
  });

  it("throws instead of returning a partial list when the server's own total says it is short", async () => {
    const lying = vi.fn(async (queries: string[]) => {
      const page = fakeListPage(ids(5), queries);
      return { total: 9, items: page.items };
    });
    await expect(listAll("tables", lying, (r) => r.items)).rejects.toThrow(/returned 5 of 9/);
  });

  it("copes with an answer that carries no total, stopping on a short page", async () => {
    const noTotal = vi.fn(async (queries: string[]) => ({ items: fakeListPage(ids(130), queries).items }));
    expect(await listAll("noTotal", noTotal, (r) => r.items)).toHaveLength(130);
  });

  it("asks for a page size and an offset on every call", async () => {
    const call = source(ids(120));
    await listAll("x", call, (r) => r.items);
    expect(call.mock.calls[0][0].map((q) => JSON.parse(q).method).sort()).toEqual(["limit", "offset"]);
    expect(JSON.parse(call.mock.calls[1][0].find((q) => JSON.parse(q).method === "offset")!).values).toEqual([100]);
  });
});
