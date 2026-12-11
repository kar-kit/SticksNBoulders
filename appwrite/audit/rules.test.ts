import { schema } from "../schema";
import { circleTeamId } from "../documents/circle";
import { SERVER_ONLY_TABLES, USER_WRITABLE_TABLES, videoPermissions } from "../documents/policy";
import {
  ACTORS,
  ACTOR_LABELS,
  OPS,
  RULES,
  STAMPED_TABLES,
  classifyError,
  coverage,
  describeFailure,
  expectedStamp,
  failedCells,
  formatMatrix,
  isAllowed,
  passes,
  stampDrift,
  type Cell,
} from "./rules";

const A = "athlete_a";
const C = "coach_c";

describe("the audit's rules", () => {
  it("has a unique key per rule", () => {
    const keys = RULES.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("covers every table and bucket in the schema-as-code", () => {
    const declared = [
      ...schema.tables.map((t) => ({ id: t.id, kind: "table" as const })),
      ...schema.buckets.map((b) => ({ id: b.id, kind: "bucket" as const })),
    ];
    expect(coverage(declared)).toEqual({ uncovered: [], stale: [] });
  });

  it("never expects the anonymous client to do anything", () => {
    for (const rule of RULES) {
      for (const op of OPS) expect(isAllowed(rule, op, "anon"), `${rule.key} ${op}`).toBe(false);
    }
  });

  it("never lets an outsider near A's data", () => {
    for (const rule of RULES.filter((r) => r.key !== "exercises:library")) {
      for (const op of OPS) {
        expect(isAllowed(rule, op, "unlinkedCoach"), `${rule.key} ${op}`).toBe(false);
        expect(isAllowed(rule, op, "otherAthlete"), `${rule.key} ${op}`).toBe(false);
      }
    }
  });

  it("lets a linked coach see A's picture but never change or remove it", () => {
    const rule = RULES.find((r) => r.key === "avatars")!;
    expect(rule.kind).toBe("bucket");
    expect(isAllowed(rule, "read", "coach")).toBe(true);
    for (const op of ["create", "update", "delete"] as const) expect(isAllowed(rule, op, "coach"), op).toBe(false);
  });

  it("expects a clip's proxy to mirror the clip in every cell but create, which nobody gets (v22)", () => {
    const clip = RULES.find((r) => r.key === "set_videos")!;
    const proxy = RULES.find((r) => r.key === "set_video_proxies")!;
    expect(proxy.kind).toBe("bucket");
    expect(proxy.allow.read).toEqual(clip.allow.read);
    expect(proxy.allow.update).toEqual(clip.allow.update);
    expect(proxy.allow.delete).toEqual(clip.allow.delete);
    expect(proxy.allow.create).toEqual([]);
  });

  it("expects a clip's poster to be allowed exactly what the clip is (F12)", () => {
    const clip = RULES.find((r) => r.key === "set_videos")!;
    const poster = RULES.find((r) => r.key === "set_video_posters")!;
    expect(poster.kind).toBe("bucket");
    expect(poster.allow).toEqual(clip.allow);
  });

  it("expects a program to be read by its coach and athlete and written by nobody from a session", () => {
    for (const table of ["programs", "program_blocks", "program_weeks", "program_days", "prescriptions"]) {
      const rule = RULES.find((r) => r.resource === table)!;
      expect(rule.allow.read).toEqual(["athlete", "coach"]);
      expect(rule.ownerColumn).toBe("athlete_id");
    }
  });

  it("expects nobody, the owner included, to read or write the read API's tables (F29)", () => {
    for (const key of ["api_tokens", "api_requests"]) {
      const rule = RULES.find((r) => r.key === key)!;
      for (const op of OPS) expect(rule.allow[op], `${key} ${op}`).toEqual([]);
      expect(rule.ownerColumn).toBe("owner_id");
    }
    const tokens = RULES.find((r) => r.key === "api_tokens")!;
    expect(tokens.invariant!({ scope: "read" })).toBeNull();
    expect(tokens.invariant!({ scope: "write" })).toMatch(/scope/);
  });

  it("expects consent rows to be read by A alone and written by no session, A included (v28)", () => {
    const rule = RULES.find((r) => r.key === "consents")!;
    expect(rule.allow).toEqual({ read: ["athlete"], create: [], update: [], delete: [] });
    expect(rule.ownerColumn).toBe("user_id");
    expect(rule.invariant!({ kind: "health", source: "settings", granted: false })).toBeNull();
    expect(rule.invariant!({ kind: "marketing", source: "settings", granted: true })).toMatch(/kind/);
    expect(rule.invariant!({ kind: "terms", source: "admin", granted: true })).toMatch(/source/);
    expect(rule.invariant!({ kind: "terms", source: "welcome", granted: "yes" })).toMatch(/granted/);
  });

  it("expects nobody, the coach it names included, to read or write an access code (v29)", () => {
    const rule = RULES.find((r) => r.key === "access_codes")!;
    for (const op of OPS) expect(rule.allow[op], op).toEqual([]);
    expect(rule.ownerColumn).toBe("coach_id");
    // Stricter than invite_codes, where the coach reads their own row.
    expect(RULES.find((r) => r.key === "invite_codes")!.allow.read).toEqual(["coach"]);
  });

  it("holds an access code to its invariants on every row of the stamp scan", () => {
    const rule = RULES.find((r) => r.key === "access_codes")!;
    expect(rule.invariant!({ status: "active", uses: 0 })).toBeNull();
    expect(rule.invariant!({ status: "revoked", uses: 0 })).toBeNull();
    expect(rule.invariant!({ status: "active", uses: 1, claimed_by: "user1" })).toBeNull();
    expect(rule.invariant!({ status: "active", uses: 1 })).toBeNull();
    expect(rule.invariant!({ status: "claimed", uses: 0 })).toMatch(/status/);
    expect(rule.invariant!({ status: "active", uses: 2 })).toMatch(/uses/);
    expect(rule.invariant!({ status: "active", uses: 0, claimed_by: "user1" })).toMatch(/claimed_by/);
    // An erased claimant leaves the placeholder, which is still "claimed".
    expect(rule.invariant!({ status: "active", uses: 1, claimed_by: "_erased_user" })).toBeNull();
  });

  it("checks the one column a coach may change on a link after linking", () => {
    const rule = RULES.find((r) => r.key === "coach_athlete_links")!;
    expect(rule.invariant!({ suggestions_mode: "direct" })).toBeNull();
    expect(rule.invariant!({ suggestions_mode: "held" })).toBeNull();
    expect(rule.invariant!({})).toBeNull();
    expect(rule.invariant!({ suggestions_mode: "always" })).toMatch(/suggestions_mode/);
  });

  it("checks a sick day's range on every row, so one that is not a range fails the stamp scan", () => {
    const rule = RULES.find((r) => r.key === "sick_days")!;
    expect(rule.invariant!({ starts_on: "2026-11-27", ends_on: "2026-11-29" })).toBeNull();
    expect(rule.invariant!({ starts_on: "2026-11-29", ends_on: "2026-11-27" })).toMatch(/before/);
    expect(rule.invariant!({ starts_on: "2026-11-27", ends_on: "2062-11-27" })).toMatch(/longer than/);
    expect(rule.invariant!({ starts_on: "2026-13-45", ends_on: "2026-11-27" })).toMatch(/YYYY-MM-DD/);
  });

  it("never lets a coach rewrite logged work", () => {
    for (const key of ["sessions", "sets", "bodyweight_entries", "sick_days", "profiles", "exercises"]) {
      const rule = RULES.find((r) => r.key === key)!;
      expect(isAllowed(rule, "update", "coach"), key).toBe(false);
      expect(isAllowed(rule, "delete", "coach"), key).toBe(false);
    }
  });

  it("expects no session to write a server-only table, which is what policy.ts declares", () => {
    for (const table of SERVER_ONLY_TABLES) {
      const rule = RULES.find((r) => r.resource === table)!;
      for (const op of ["create", "update", "delete"] as const) {
        expect(rule.allow[op], `${table} ${op}`).toEqual([]);
      }
    }
  });

  it("expects somebody to write every user-writable table from a session, so a broken write path fails", () => {
    for (const table of USER_WRITABLE_TABLES) {
      const writable = RULES.filter((r) => r.resource === table).some((r) => r.allow.create.length > 0);
      expect(writable, table).toBe(true);
    }
  });
});

describe("coverage", () => {
  it("reports a table another branch added without a rule", () => {
    const result = coverage([
      { id: "sets", kind: "table" },
      { id: "widgets", kind: "table" },
    ]);
    expect(result.uncovered).toEqual([{ id: "widgets", kind: "table" }]);
  });

  it("counts a table found in both schema and instance once", () => {
    const result = coverage([
      { id: "widgets", kind: "table" },
      { id: "widgets", kind: "table" },
    ]);
    expect(result.uncovered).toHaveLength(1);
  });

  it("reports a rule for something that no longer exists", () => {
    const result = coverage([{ id: "sets", kind: "table" }]);
    expect(result.stale.map((r) => r.key)).toContain("set_videos");
  });

  it("does not let a table satisfy a bucket rule of the same name", () => {
    const result = coverage([{ id: "set_videos", kind: "table" }]);
    expect(result.uncovered).toEqual([{ id: "set_videos", kind: "table" }]);
  });
});

describe("classifying an attempt", () => {
  it.each([401, 403, 404, 409])("treats %i as a refusal", (code) => {
    expect(classifyError({ code, message: "no" })).toEqual({ kind: "denied", code });
  });

  it("never lets a malformed fixture pass as a refusal", () => {
    const outcome = classifyError(Object.assign(new Error("Invalid document structure"), { code: 400 }));
    expect(outcome.kind).toBe("error");
    expect(passes(false, outcome)).toBe(false);
    expect(passes(true, outcome)).toBe(false);
  });

  it("treats a thrown thing without a code as an error", () => {
    expect(classifyError(new Error("socket hang up")).kind).toBe("error");
  });

  it("passes only when what happened is what was expected", () => {
    expect(passes(true, { kind: "allowed" })).toBe(true);
    expect(passes(false, { kind: "denied", code: 401 })).toBe(true);
    expect(passes(false, { kind: "allowed" })).toBe(false);
    expect(passes(true, { kind: "denied", code: 401 })).toBe(false);
  });

  it("counts a forgery that landed but that no reader trusts as a refusal, and says so", () => {
    const neutralised = { kind: "neutralised" as const, reason: "lacks update(\"user:a\")" };
    expect(passes(false, neutralised)).toBe(true);
    expect(passes(true, neutralised)).toBe(false);
    const cell: Cell = { rule: "sets", op: "create", actor: "otherAthlete", expected: false, outcome: neutralised, how: "createRow" };
    expect(formatMatrix([cell])).toContain("landed*");
    expect(formatMatrix([cell])).not.toContain("FAIL");
    expect(describeFailure({ ...cell, expected: true })).toContain("no reader trusts it");
  });
});

describe("the matrix", () => {
  const cell = (over: Partial<Cell>): Cell => ({
    rule: "sets",
    op: "read",
    actor: "athlete",
    expected: true,
    outcome: { kind: "allowed" },
    how: "get the target by id",
    ...over,
  });

  it("prints one column per role and flags only the cells that disagree", () => {
    const cells = [
      cell({}),
      cell({ actor: "coach" }),
      cell({ actor: "otherAthlete", expected: false, outcome: { kind: "denied", code: 404 } }),
      cell({ op: "create", actor: "otherAthlete", expected: false, outcome: { kind: "allowed" } }),
    ];
    const out = formatMatrix(cells);
    for (const actor of ACTORS) expect(out.split("\n")[0]).toContain(ACTOR_LABELS[actor]);
    const read = out.split("\n").find((l) => l.startsWith("sets"))!;
    expect(read).toMatch(/read\s+yes\s+yes\s+-\s+no/);
    const create = out.split("\n").find((l) => /^\s+create/.test(l))!;
    expect(create).toContain("yes FAIL");
    expect(failedCells(cells)).toHaveLength(1);
  });

  it("describes a failure in words a reviewer can act on", () => {
    const text = describeFailure(
      cell({ op: "create", actor: "otherAthlete", expected: false, how: "createRow naming A" }),
    );
    expect(text).toBe("sets / create / athlete B: createRow naming A -- should be refused, it succeeded");
  });

  it("omits resources with no cells rather than printing an empty block", () => {
    expect(formatMatrix([cell({})])).not.toContain("set_videos");
  });
});

describe("stored stamps", () => {
  it("derives the stamp every table's write path uses", () => {
    expect(expectedStamp("sets", { athlete_id: A })).toEqual([
      `read("user:${A}")`,
      `read("team:${circleTeamId(A)}")`,
      `update("user:${A}")`,
      `delete("user:${A}")`,
    ]);
    expect(expectedStamp("set_comments", { athlete_id: A, author_id: C })).toContain(`update("user:${C}")`);
    expect(expectedStamp("exercises", { is_global: true })).toEqual(['read("users")', 'update("team:library")']);
    expect(expectedStamp("exercises", { is_global: false, owner_id: A })).toContain(`update("user:${A}")`);
  });

  it("knows every table in the schema, so a new one cannot escape the scan", () => {
    for (const table of schema.tables) expect(STAMPED_TABLES, table.id).toContain(table.id);
    // Every table whose stamp is derived from an owner column reports a row
    // missing it. access_codes (v29) has no owner column to derive from: its
    // stamp is empty for every row, so there is nothing for a row to be missing.
    // early_access_requests (v32) and email_outbox (v34) likewise.
    const ownerless = ["access_codes", "early_access_requests", "email_outbox"];
    for (const table of STAMPED_TABLES.filter((t) => !ownerless.includes(t))) expect(expectedStamp(table, {})).toBeNull();
    for (const table of ownerless) expect(expectedStamp(table, {})).toEqual([]);
  });

  it("reports a row missing its owner rather than guessing", () => {
    expect(expectedStamp("sets", { athlete_id: "" })).toBeNull();
  });

  it("finds a forged row: stamped for everybody instead of for its athlete", () => {
    const forged = ['read("users")'];
    const drift = stampDrift(expectedStamp("sets", { athlete_id: A })!, forged);
    expect(drift.extra).toEqual(['read("users")']);
    expect(drift.missing).toHaveLength(4);
  });

  it("ignores order, which Appwrite does not preserve", () => {
    const want = videoPermissions({ athleteId: A });
    expect(stampDrift(want, [...want].reverse())).toEqual({ missing: [], extra: [] });
  });
});

describe("set_reviews since v18", () => {
  const rule = RULES.find((r) => r.key === "set_reviews")!;

  it("lets only the coach re-point a review at another clip", () => {
    // The review's video_file_id decides whether a replaced clip comes back,
    // so the athlete whose clip it is must not be able to change it either.
    for (const actor of ACTORS) {
      expect(isAllowed(rule, "update", actor), actor).toBe(actor === "coach");
    }
  });
});
