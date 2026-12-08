// @vitest-environment node
import { validateRowGateState, workerGateWarning } from "./function-gate";

const listing = (variables: Array<{ key: string; value: string }>) => ({ listVariables: vi.fn(async () => ({ total: variables.length, variables })) }) as never;
const failing = (code: number | undefined) => ({ listVariables: vi.fn(async () => { throw Object.assign(new Error("x"), { code }); }) }) as never;

describe("validateRowGateState", () => {
  it("reads the variable's value", async () => {
    expect(await validateRowGateState(listing([{ key: "HEALTH_CONSENT_GATE", value: "on" }]))).toBe("on");
    expect(await validateRowGateState(listing([{ key: "HEALTH_CONSENT_GATE", value: "off" }]))).toBe("off");
  });
  it("is unset when the variable is absent or has another value, and when the Function is not deployed", async () => {
    expect(await validateRowGateState(listing([{ key: "OTHER", value: "on" }]))).toBe("unset");
    expect(await validateRowGateState(listing([{ key: "HEALTH_CONSENT_GATE", value: "yes" }]))).toBe("unset");
    expect(await validateRowGateState(failing(404))).toBe("unset");
  });
  it("is unknown when it cannot be read, which is not the same as off", async () => {
    expect(await validateRowGateState(failing(401))).toBe("unknown");
    expect(await validateRowGateState(failing(undefined))).toBe("unknown");
  });
});

describe("workerGateWarning (round-4 item 8)", () => {
  it("is loud when the Function's gate is on and the worker's is not", () => {
    const text = workerGateWarning(false, "on");
    expect(text).toMatch(/^WARNING/);
    expect(text).toMatch(/Function's HEALTH_CONSENT_GATE is ON but this worker's is not/);
    expect(text).toMatch(/snb-clip-proxies\.service/);
  });
  it("says it could not check when the Function's gate cannot be read and the worker's is off", () => {
    expect(workerGateWarning(false, "unknown")).toMatch(/could not read the validate-row Function's HEALTH_CONSENT_GATE/);
  });
  it("is silent when the worker's gate is on, whatever the Function says, and when both are off", () => {
    for (const state of ["on", "off", "unset", "unknown"] as const) expect(workerGateWarning(true, state)).toBeNull();
    expect(workerGateWarning(false, "off")).toBeNull();
    expect(workerGateWarning(false, "unset")).toBeNull();
  });
  it("uses no em dash", () => {
    expect(`${workerGateWarning(false, "on")}${workerGateWarning(false, "unknown")}`).not.toMatch(/—/);
  });
});
