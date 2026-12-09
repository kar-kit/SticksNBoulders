import { describe, expect, it } from "vitest";
import { healthGateSummary } from "./e2e-health-gate-summary";

describe("e2e:health-gate summary and exit code", () => {
  it("all passed: exit 0, nothing about not run", () => {
    const { lines, exitCode } = healthGateSummary([true, true, true], [], false);
    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("3/3 passed");
    expect(lines.join("\n")).not.toContain("NOT RUN");
  });

  it("only not-run checks remain: 'N passed, M not run' and exit 3, never the all-passed line", () => {
    const { lines, exitCode } = healthGateSummary([true, true], ["remove-row", "remove-file"], false);
    expect(exitCode).toBe(3);
    expect(lines[0]).toContain("2 passed, 2 not run");
    expect(lines.join("\n")).not.toMatch(/\d+\/\d+ passed/);
    expect(lines[1]).toContain("remove-row; remove-file");
  });

  it("any failure is exit 1, with the not-run checks still named", () => {
    const { lines, exitCode } = healthGateSummary([true, false], ["remove-row"], false);
    expect(exitCode).toBe(1);
    expect(lines[0]).toContain("1 of 2 FAILED");
    expect(lines[1]).toContain("remove-row");
  });

  it("a run that stopped early is exit 1 even with no failed check", () => {
    const { lines, exitCode } = healthGateSummary([true], [], true);
    expect(exitCode).toBe(1);
    expect(lines[0]).toContain("stopped early");
  });

  it("a failure outranks not run", () => {
    expect(healthGateSummary([false], ["x"], false).exitCode).toBe(1);
  });
});
