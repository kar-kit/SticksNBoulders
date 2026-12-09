import { describe, expect, it } from "vitest";
import { RESTORE_GATE_OVERRIDE, restoreGateVerdict } from "./restore-gate";

describe("restoreGateVerdict (round-2 finding 5)", () => {
  it("lets a restore run when the gate is off or was never deployed", () => {
    expect(restoreGateVerdict("off", {}).allow).toBe(true);
    expect(restoreGateVerdict("unset", {}).allow).toBe(true);
  });
  it("refuses with the gate on, and says what to do instead", () => {
    const verdict = restoreGateVerdict("on", {});
    expect(verdict.allow).toBe(false);
    expect(verdict.message).toContain("HEALTH_CONSENT_GATE=off npm run appwrite:functions");
    expect(verdict.message).toContain(RESTORE_GATE_OVERRIDE);
  });
  it("refuses when the gate cannot be read, because that is not the same as off", () => {
    expect(restoreGateVerdict("unknown", {}).allow).toBe(false);
  });
  it("runs with the gate on only when the operator names the override, and still says so", () => {
    const verdict = restoreGateVerdict("on", { [RESTORE_GATE_OVERRIDE]: "yes" });
    expect(verdict.allow).toBe(true);
    expect(verdict.message).toContain("continuing");
    expect(restoreGateVerdict("on", { [RESTORE_GATE_OVERRIDE]: "true" }).allow).toBe(false);
  });
});
