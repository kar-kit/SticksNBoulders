import { ACK_GATE_OFF_ENV, ALLOWLIST_ENV, LIVE_ENV, allowlistFrom, describeAllowlist, gateOffNeedsAck, isAllowed, isLive, liveAllowlistProblem, parseAllowlist } from "./rails";

describe("the live switch", () => {
  it("is on only for the exact string on", () => {
    expect(isLive({ [LIVE_ENV]: "on" })).toBe(true);
  });

  it("is off for unset, empty and every near miss", () => {
    for (const value of [undefined, "", "off", "ON", "On", "true", "1", "yes", " on", "on ", "enabled"]) expect(isLive({ [LIVE_ENV]: value }), String(value)).toBe(false);
    expect(isLive({})).toBe(false);
  });
});

describe("the allowlist", () => {
  it("means everyone eligible when unset, empty or blank", () => {
    for (const raw of [undefined, null, "", "   "]) expect(parseAllowlist(raw)).toEqual({ mode: "everyone" });
  });

  it("allows only the listed ids when non-empty, trimming around each", () => {
    const list = parseAllowlist(" athlete_sam , coach_ruairi,athlete_alex ");
    expect(isAllowed(list, "athlete_sam")).toBe(true);
    expect(isAllowed(list, "coach_ruairi")).toBe(true);
    expect(isAllowed(list, "athlete_alex")).toBe(true);
    expect(isAllowed(list, "athlete_other")).toBe(false);
    expect(isAllowed(list, "athlete_sa")).toBe(false);
    expect(isAllowed(list, "")).toBe(false);
  });

  it("allows nobody, not everybody, when the list is set but holds no valid id", () => {
    for (const raw of [",", " , , ", "a b", "<script>", "x".repeat(40), "-bad,.bad"]) {
      const list = parseAllowlist(raw);
      expect(list.mode, raw).toBe("only");
      expect(isAllowed(list, "athlete_sam"), raw).toBe(false);
    }
  });

  it("drops invalid entries but keeps the valid ones beside them", () => {
    const list = parseAllowlist("athlete_sam,not valid,athlete_alex");
    expect(isAllowed(list, "athlete_sam")).toBe(true);
    expect(isAllowed(list, "athlete_alex")).toBe(true);
    expect(isAllowed(list, "not valid")).toBe(false);
  });

  it("is read from the environment by name, and described without any id", () => {
    const list = allowlistFrom({ [ALLOWLIST_ENV]: "athlete_sam,athlete_alex" });
    expect(describeAllowlist(list)).toBe("2 allowed recipient(s)");
    expect(describeAllowlist(list)).not.toContain("athlete");
    expect(describeAllowlist(allowlistFrom({}))).toBe("everyone eligible");
  });
});

describe("live mode needs an explicit allowlist (Mackey F3)", () => {
  it("accepts a list with a valid id, and exactly *", () => {
    for (const raw of ["athlete_sam", "a,b", " athlete_sam ,  junk", "*", " * "]) expect(liveAllowlistProblem({ [ALLOWLIST_ENV]: raw }), raw).toBeNull();
  });

  it("rejects empty, unset, blank and a list of nothing valid, naming the variable only", () => {
    for (const raw of [undefined, "", "   ", ",", "bad id, also bad", "**", "*,"]) {
      const problem = liveAllowlistProblem(raw === undefined ? {} : { [ALLOWLIST_ENV]: raw });
      expect(problem, String(raw)).toContain(ALLOWLIST_ENV);
      if (raw) expect(problem).not.toContain(raw);
    }
  });

  it("reads * as everyone eligible, in any mode; a * mixed with ids is not the wildcard", () => {
    expect(parseAllowlist("*")).toEqual({ mode: "everyone" });
    expect(parseAllowlist(" * ")).toEqual({ mode: "everyone" });
    expect(parseAllowlist("athlete_sam,*")).toEqual({ mode: "only", ids: new Set(["athlete_sam"]) });
  });

  it("needs the second word for a gate declared off, and only then", () => {
    expect(gateOffNeedsAck("off", {})).toBe(true);
    for (const v of ["", "true", "YES", "no"]) expect(gateOffNeedsAck("off", { [ACK_GATE_OFF_ENV]: v })).toBe(true);
    expect(gateOffNeedsAck("off", { [ACK_GATE_OFF_ENV]: "yes" })).toBe(false);
    expect(gateOffNeedsAck("on", {})).toBe(false);
    expect(gateOffNeedsAck("unset", {})).toBe(false);
  });
});
