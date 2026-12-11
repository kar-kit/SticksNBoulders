import { OUTBOX_KINDS } from "./outbox";
import { b2Rule, clearedFor, consentState, decide, gateSettingFrom, type B2Rule, type ConsentState, type ThreadVariant } from "./consent-policy";

const STATES: ConsentState[] = ["off", "held", "withheld", "unknown"];

describe("which rule each email is under (design B2)", () => {
  it("is exactly the table: 1a, 1b, 2, 4 always; 3 and 6 degrade; 5, 7a and 7b are gated", () => {
    expect(b2Rule("access_redeemed")).toBe("always");
    expect(b2Rule("welcome")).toBe("always");
    expect(b2Rule("program_updated")).toBe("always");
    expect(b2Rule("weekly_summary")).toBe("always");
    expect(b2Rule("workout_completed")).toBe("degrade");
    expect(b2Rule("clips_ready")).toBe("gated");
    expect(b2Rule("thread", "comment")).toBe("degrade");
    expect(b2Rule("thread", "coach-reply")).toBe("gated");
    expect(b2Rule("thread", "athlete-reply")).toBe("gated");
  });

  it("never leaves a coach's words under `always` (Mackey F2): only the four health-free emails are always", () => {
    const always = OUTBOX_KINDS.filter((kind) => b2Rule(kind, kind === "thread" ? "comment" : undefined) === "always");
    expect(always.sort()).toEqual(["access_redeemed", "program_updated", "weekly_summary", "welcome"]);
    expect(b2Rule("thread", "coach-reply")).not.toBe("always");
  });

  it("treats a thread email with no variant as the athlete's words, so it fails closed", () => {
    expect(b2Rule("thread")).toBe("gated");
  });

  it("has a rule for every outbox kind", () => {
    for (const kind of OUTBOX_KINDS) expect(["always", "degrade", "gated"]).toContain(b2Rule(kind, "comment" as ThreadVariant));
  });
});

describe("the consent state", () => {
  it("is off only when the gate is declared off, whatever the answer", () => {
    for (const held of [true, false, null]) expect(consentState("off", held)).toBe("off");
  });

  it("follows the answer when the gate is on: held, withheld, and null as unknown", () => {
    expect(consentState("on", true)).toBe("held");
    expect(consentState("on", false)).toBe("withheld");
    expect(consentState("on", null)).toBe("unknown");
  });

  it("reads an undeclared gate as unknown, never as off", () => {
    for (const held of [true, false, null]) expect(consentState("unset", held)).toBe("unknown");
  });
});

describe("decide: every rule against every state", () => {
  const send = (rule: B2Rule, state: ConsentState) => {
    const verdict = decide(rule, state);
    return verdict.action === "send" ? verdict : null;
  };

  it("always sends and never needs the answer", () => {
    for (const state of STATES) expect(decide("always", state).action).toBe("send");
  });

  it("degrade sends in every state and draws the clip line only when off or held", () => {
    for (const state of STATES) expect(decide("degrade", state).action).toBe("send");
    expect(send("degrade", "off")?.cleared.clips).toBe(true);
    expect(send("degrade", "held")?.cleared.clips).toBe(true);
    expect(send("degrade", "withheld")?.cleared.clips).toBe(false);
    expect(send("degrade", "unknown")?.cleared.clips).toBe(false);
  });

  it("gated sends when off or held, skips when withheld, and DEFERS when unknown (held: null is never a send)", () => {
    expect(decide("gated", "off").action).toBe("send");
    expect(decide("gated", "held").action).toBe("send");
    expect(decide("gated", "withheld")).toEqual({ action: "skip", reason: "no-consent" });
    expect(decide("gated", "unknown")).toEqual({ action: "defer" });
  });

  it("a coach's opening comment (6) draws its text only when off or held, like email 3's clip line", () => {
    const rule = b2Rule("thread", "comment");
    expect(rule).toBe("degrade");
    for (const state of STATES) expect(decide(rule, state).action).toBe("send");
    expect(send(rule, "off")?.cleared.clips).toBe(true);
    expect(send(rule, "held")?.cleared.clips).toBe(true);
    expect(send(rule, "withheld")?.cleared.clips).toBe(false);
    expect(send(rule, "unknown")?.cleared.clips).toBe(false);
  });

  it("a coach's reply (7b) is the 7a table: send when off or held, skip when withheld, defer when unknown", () => {
    const rule = b2Rule("thread", "coach-reply");
    expect(decide(rule, "off").action).toBe("send");
    expect(decide(rule, "held").action).toBe("send");
    expect(decide(rule, "withheld")).toEqual({ action: "skip", reason: "no-consent" });
    expect(decide(rule, "unknown")).toEqual({ action: "defer" });
  });

  it("hands out proof of the check only on a send", () => {
    expect(clearedFor("gated", "held")).not.toBeNull();
    expect(clearedFor("gated", "withheld")).toBeNull();
    expect(clearedFor("gated", "unknown")).toBeNull();
  });
});

describe("reading the gate from the environment", () => {
  it("is on for HEALTH_CONSENT_GATE=on, as the Functions read it", () => {
    expect(gateSettingFrom({ HEALTH_CONSENT_GATE: "on" })).toBe("on");
  });

  it("is on for the app's NEXT_PUBLIC_CONSENT_FLOW=on too, even if the Function line says off", () => {
    expect(gateSettingFrom({ NEXT_PUBLIC_CONSENT_FLOW: "on" })).toBe("on");
    expect(gateSettingFrom({ HEALTH_CONSENT_GATE: "off", NEXT_PUBLIC_CONSENT_FLOW: "on" })).toBe("on");
  });

  it("is off only when declared off", () => {
    expect(gateSettingFrom({ HEALTH_CONSENT_GATE: "off" })).toBe("off");
  });

  it("is unset for anything else, including nothing, so a forgotten line does not read as off", () => {
    for (const value of [undefined, "", "true", "ON", "1", " on", "yes"]) expect(gateSettingFrom({ HEALTH_CONSENT_GATE: value })).toBe("unset");
    expect(gateSettingFrom({})).toBe("unset");
  });
});
