import { describe, expect, it } from "vitest";
import { probeOutcome } from "./appwrite-permission-probe-outcome";

const pass = [{ ok: true, label: "a" }, { ok: true, label: "b" }];

describe("appwrite:probe outcome (R6-2)", () => {
  it("every check passed and nothing was left behind: exit 0 and says so", () => {
    const { line, exitCode } = probeOutcome(pass, []);
    expect(exitCode).toBe(0);
    expect(line).toContain("2/2 passed. Probe users, teams and rows removed.");
  });

  it("every check passed but the teardown left something: exit 1, and never claims it was removed", () => {
    const { line, exitCode } = probeOutcome(pass, ["sets/abc", "user u1"]);
    expect(exitCode).toBe(1);
    expect(line).toContain("left 2 behind");
    expect(line).not.toContain("removed");
  });

  it("a failed check is exit 1, named", () => {
    const { line, exitCode } = probeOutcome([...pass, { ok: false, label: "c" }], []);
    expect(exitCode).toBe(1);
    expect(line).toContain("1 FAILED: c");
  });
});
