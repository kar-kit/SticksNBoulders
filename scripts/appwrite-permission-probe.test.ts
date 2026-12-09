// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Round-5 item 7: the probe's teardown is a `finally`. A check that throws part
 * way used to skip it and leave throwaway users, circle teams and rows on the
 * instance. The probe is a top-level script, so it is imported against a stand
 * in for node-appwrite that fails at a chosen point.
 */

const fake = vi.hoisted(() => ({
  failAt: "session" as "session" | "membership" | "coach" | "none",
  memberships: 0,
  made: 0,
  users: [] as string[],
  teams: [] as string[],
  rows: [] as string[],
  deletedUsers: [] as string[],
  deletedTeams: [] as string[],
  deletedRows: [] as string[],
  deleteRowFails: false,
}));

vi.mock("node-appwrite", () => {
  const boom = (what: string) => Object.assign(new Error(`${what} failed`), { code: 500 });
  const missing = () => Object.assign(new Error("not found"), { code: 404 });
  class Client {
    setEndpoint = () => this;
    setProject = () => this;
    setSession = () => this;
  }
  class Users {
    constructor() {
      return lenient(this);
    }
    create = async () => {
      const $id = `user${(fake.made += 1)}`;
      fake.users.push($id);
      return { $id };
    };
    createSession = async () => {
      if (fake.failAt === "session") throw boom("createSession");
      return { secret: "s" };
    };
    delete = async ({ userId }: { userId: string }) => void fake.deletedUsers.push(userId);
  }
  class Teams {
    constructor() {
      return lenient(this);
    }
    create = async ({ teamId }: { teamId: string }) => (fake.teams.push(teamId), { $id: teamId });
    createMembership = async () => {
      fake.memberships += 1;
      if (fake.failAt === "membership" || (fake.failAt === "coach" && fake.memberships === 3)) throw boom("createMembership");
      return { $id: "m" };
    };
    delete = async ({ teamId }: { teamId: string }) => void fake.deletedTeams.push(teamId);
  }
  /** Whatever the probe calls that is not modelled answers with an empty success. */
  const lenient = <T extends object>(target: T): T => new Proxy(target, { get: (t, key, receiver) => (key in t || key === "then" || typeof key === "symbol" ? Reflect.get(t, key, receiver) : async () => ({ rows: [], files: [], total: 0 })) });
  class TablesDB {
    constructor() {
      return lenient(this);
    }
    getRow = async () => ({});
    listRows = async () => ({ rows: [], total: 0 });
    createRow = async ({ rowId }: { rowId: string }) => {
      const $id = rowId || `row${(fake.made += 1)}`;
      fake.rows.push($id);
      return { $id };
    };
    deleteRow = async ({ rowId }: { rowId: string }) => {
      if (fake.deleteRowFails) throw boom("deleteRow");
      if (fake.deletedRows.includes(rowId)) throw missing();
      fake.deletedRows.push(rowId);
    };
  }
  class Storage {
    constructor() {
      return lenient(this);
    }
    deleteFile = async () => {};
    createFile = async () => ({ $id: "clip" });
    getFile = async () => ({});
  }
  return {
    Client,
    ID: { unique: () => `id${(fake.made += 1)}` },
    Query: { equal: (...a: unknown[]) => JSON.stringify(a), limit: (n: number) => `limit${n}` },
    Storage,
    TablesDB,
    Teams,
    Users,
  };
});
vi.mock("../appwrite/server-client", () => ({ createServerClient: () => ({}) }));
vi.mock("../appwrite/env", () => ({ serverAppwriteConfig: () => ({ endpoint: "http://x", projectId: "p", databaseId: "db" }) }));
vi.mock("../appwrite/dedupe-sdk-warning", () => ({ dedupeSdkWarnings: () => {} }));

const probe = "./appwrite-permission-probe.mts";

beforeEach(() => {
  vi.resetModules();
  Object.assign(fake, { failAt: "session", made: 0, memberships: 0, deleteRowFails: false });
  for (const key of ["users", "teams", "rows", "deletedUsers", "deletedTeams", "deletedRows"] as const) fake[key].length = 0;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe("appwrite:probe teardown", () => {
  it("removes the users it made when a check throws before any team exists", async () => {
    fake.failAt = "session";
    await expect(import(/* @vite-ignore */ probe)).rejects.toThrow("createSession failed");
    expect(fake.users).toHaveLength(4);
    expect([...fake.deletedUsers].sort()).toEqual([...fake.users].sort());
  });

  it("removes the circle teams and the users when it throws after the teams were made", async () => {
    fake.failAt = "membership";
    await expect(import(/* @vite-ignore */ probe)).rejects.toThrow("createMembership failed");
    expect(fake.teams).toHaveLength(2);
    expect([...fake.deletedTeams].sort()).toEqual([...fake.teams].sort());
    expect([...fake.deletedUsers].sort()).toEqual([...fake.users].sort());
  });

  it("removes the rows it made, and nothing else, when it throws once a coach is linked", async () => {
    fake.failAt = "coach";
    await expect(import(/* @vite-ignore */ probe)).rejects.toThrow("createMembership failed");
    expect(fake.rows.length).toBeGreaterThan(0);
    expect([...fake.deletedRows].sort()).toEqual([...fake.rows].sort());
    expect(console.error).not.toHaveBeenCalled();
  });

  it("a removal that fails is reported, does not stop the others, and fails the run", async () => {
    fake.failAt = "coach";
    fake.deleteRowFails = true;
    await expect(import(/* @vite-ignore */ probe)).rejects.toThrow("createMembership failed");
    expect(fake.deletedUsers).toHaveLength(4);
    expect(fake.deletedTeams).toHaveLength(2);
    expect(vi.mocked(console.error).mock.calls.join(" ")).toMatch(/Teardown left behind: sets\//);
    expect(process.exitCode).toBe(1);
  });

  it("a run that reaches the end with a removal that fails says so and does not exit 0 (R6-2)", async () => {
    fake.failAt = "none";
    fake.deleteRowFails = true;
    await import(/* @vite-ignore */ probe);
    expect(vi.mocked(console.error).mock.calls.join(" ")).toMatch(/Teardown left behind: /);
    expect(vi.mocked(console.log).mock.calls.join(" ")).not.toContain("Probe users, teams and rows removed");
    expect(process.exitCode).toBe(1);
  });
});
