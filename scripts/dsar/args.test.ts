// @vitest-environment node
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDeleteArgs, parseExportArgs } from "./args";
import { appendLogLine, assertNoPersonalData, subjectHash, type LogLine } from "./oplog";
import { toStoredAccount } from "./appwrite-store";

describe("dsar:delete arguments", () => {
  it("is a dry run by default", () => {
    expect(parseDeleteArgs(["u1"])).toEqual({ ok: true, value: { userId: "u1", yes: false, coachOk: false } });
  });

  it("needs the id twice for --yes", () => {
    expect(parseDeleteArgs(["u1", "--yes"])).toMatchObject({ ok: false, error: expect.stringMatching(/--confirm-id/) });
    expect(parseDeleteArgs(["u1", "--yes", "--confirm-id", "u2"])).toMatchObject({ ok: false });
    expect(parseDeleteArgs(["u1", "--yes", "--confirm-id", "u1", "--coach-ok"])).toEqual({
      ok: true,
      value: { userId: "u1", yes: true, coachOk: true },
    });
  });

  it("refuses typos, extra ids and non-ids", () => {
    expect(parseDeleteArgs(["u1", "--yse"]).ok).toBe(false);
    expect(parseDeleteArgs(["u1", "u2"]).ok).toBe(false);
    expect(parseDeleteArgs([]).ok).toBe(false);
    expect(parseDeleteArgs(["../etc"]).ok).toBe(false);
    expect(parseDeleteArgs(["u1", "--confirm-id"]).ok).toBe(false);
  });
});

describe("dsar:export arguments", () => {
  it("takes an id and an optional --out", () => {
    expect(parseExportArgs(["u1"])).toEqual({ ok: true, value: { userId: "u1", out: null } });
    expect(parseExportArgs(["u1", "--out", "/tmp/x"])).toEqual({ ok: true, value: { userId: "u1", out: "/tmp/x" } });
    expect(parseExportArgs(["u1", "--yes"]).ok).toBe(false);
  });
});

describe("operator log", () => {
  const line = (over: Partial<LogLine> = {}): LogLine => ({
    at: "2026-11-28T12:00:00.000Z",
    action: "delete",
    subject: subjectHash("user123"),
    outcome: "complete",
    counts: { rowsDeleted: 3, accountRemoved: true },
    flags: [],
    errors: 0,
    ...over,
  });

  it("hashes the id, stably and without containing it", () => {
    expect(subjectHash("user123")).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(subjectHash("user123")).toBe(subjectHash("user123"));
    expect(subjectHash("user123")).not.toContain("user123");
  });

  it("matches the node one-liner in docs/dsar-runbook.md, so a restore can be re-checked without the repo", () => {
    expect(subjectHash("user123")).toBe("sha256:c0bca8e0b77d116024f0f7f66698aacc4c90ac87329d062a9f16a7c66b035007");
  });

  it("refuses a line carrying the raw id or an email", () => {
    expect(() => assertNoPersonalData(line({ flags: ["user123"] }), "user123")).toThrow(/raw user id/);
    expect(() => assertNoPersonalData(line({ flags: ["a@b.test"] }), "user123")).toThrow(/email/);
  });

  it("appends, one JSON line per run, mode 600", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsar-log-"));
    try {
      const path = join(dir, "dsar.log");
      await appendLogLine(path, line(), "user123");
      await appendLogLine(path, line({ action: "export" }), "user123");
      const lines = (await readFile(path, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
      expect(lines.map((l) => l.action)).toEqual(["delete", "export"]);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("the Appwrite driver's account mapping", () => {
  it("drops the password hash and everything else not on the allowlist", () => {
    const user = {
      $id: "u1",
      $createdAt: "c",
      $updatedAt: "u",
      name: "N",
      email: "n@private.test",
      phone: "",
      emailVerification: true,
      phoneVerification: false,
      status: true,
      labels: [],
      prefs: {},
      registration: "r",
      passwordUpdate: "p",
      accessedAt: "a",
      mfa: false,
      password: "$argon2id$SECRET",
      hash: "argon2",
      hashOptions: { memoryCost: 1 },
      targets: [{ identifier: "n@private.test" }],
    };
    const mapped = toStoredAccount(user as never, []);
    const text = JSON.stringify(mapped);
    expect(text).not.toContain("argon2");
    expect(text).not.toContain("hashOptions");
    expect(text).not.toContain("targets");
    expect(mapped.email).toBe("n@private.test");
  });
});
