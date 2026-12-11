import {
  KIND_COLUMN,
  MASTER_COLUMN,
  PREF_GROUPS,
  PREF_KINDS,
  defaultEmailPrefs,
  emailPrefsColumns,
  emailPrefsOf,
  isPrefTarget,
  mergeEmailPrefs,
  patchForTarget,
  visibleGroups,
  wants,
} from "./prefs";
import { schema } from "@/appwrite/schema";

describe("defaults", () => {
  it("has every switch on, the weekly summary included (design G4)", () => {
    const prefs = defaultEmailPrefs();
    expect(prefs.on).toBe(true);
    expect(Object.keys(prefs.kinds).sort()).toEqual([...PREF_KINDS].sort());
    expect(Object.values(prefs.kinds).every(Boolean)).toBe(true);
    for (const kind of PREF_KINDS) expect(wants(prefs, kind), kind).toBe(true);
  });

  it("reads a missing row as the defaults, so there is nothing to backfill at signup", () => {
    expect(emailPrefsOf(null)).toEqual(defaultEmailPrefs());
    expect(emailPrefsOf(undefined)).toEqual(defaultEmailPrefs());
  });

  it("reads a column that is absent, null or not false as on, matching the schema default", () => {
    const prefs = emailPrefsOf({ em_comment: null, em_clips_ready: "no", em_weekly_summary: false });
    expect(prefs.kinds.comment).toBe(true);
    expect(prefs.kinds.clips_ready).toBe(true);
    expect(prefs.kinds.weekly_summary).toBe(false);
    expect(prefs.on).toBe(true);
  });
});

describe("wants", () => {
  it("is false for every kind when the master switch is off, whatever the kind says", () => {
    const prefs = mergeEmailPrefs(defaultEmailPrefs(), { on: false });
    for (const kind of PREF_KINDS) expect(wants(prefs, kind), kind).toBe(false);
  });

  it("is false for the one kind switched off and true for the rest", () => {
    const prefs = mergeEmailPrefs(defaultEmailPrefs(), { kinds: { workout_completed: false } });
    expect(wants(prefs, "workout_completed")).toBe(false);
    expect(PREF_KINDS.filter((k) => k !== "workout_completed").every((k) => wants(prefs, k))).toBe(true);
  });

  it("a stored master-off row beats a stored per-kind on", () => {
    expect(wants(emailPrefsOf({ email_on: false, em_comment: true }), "comment")).toBe(false);
  });
});

describe("merge and columns", () => {
  it("merges any subset over what is there and ignores a value that is not a boolean", () => {
    const base = mergeEmailPrefs(defaultEmailPrefs(), { kinds: { comment: false } });
    const next = mergeEmailPrefs(base, { kinds: { weekly_summary: false, clips_ready: "no" as never } });
    expect(next.kinds.comment).toBe(false);
    expect(next.kinds.weekly_summary).toBe(false);
    expect(next.kinds.clips_ready).toBe(true);
  });

  it("writes every switch explicitly, under the column names the schema has", () => {
    const columns = emailPrefsColumns(defaultEmailPrefs());
    const table = schema.tables.find((t) => t.id === "email_prefs")!;
    const keys = table.columns.map((c) => c.key);
    expect(Object.keys(columns).sort()).toEqual([MASTER_COLUMN, ...PREF_KINDS.map((k) => KIND_COLUMN[k])].sort());
    for (const key of Object.keys(columns)) expect(keys).toContain(key);
  });

  it("round-trips through a stored row", () => {
    const prefs = mergeEmailPrefs(defaultEmailPrefs(), { on: false, kinds: { thread_reply: false } });
    expect(emailPrefsOf(emailPrefsColumns(prefs))).toEqual(prefs);
  });
});

describe("unsubscribe targets", () => {
  it("accepts one kind or all, and nothing else", () => {
    for (const kind of PREF_KINDS) expect(isPrefTarget(kind)).toBe(true);
    expect(isPrefTarget("all")).toBe(true);
    for (const bad of ["welcome", "", "ALL", undefined, null, 1, "comment ", "__proto__"]) expect(isPrefTarget(bad)).toBe(false);
  });

  it("turns one kind off, or the master switch, and touches nothing else", () => {
    expect(patchForTarget("weekly_summary")).toEqual({ kinds: { weekly_summary: false } });
    expect(patchForTarget("all")).toEqual({ on: false });
  });
});

describe("groups", () => {
  it("lists every kind exactly once, so no switch is unreachable in Me", () => {
    expect(PREF_GROUPS.map((g) => g.kind).sort()).toEqual([...PREF_KINDS].sort());
  });

  it("shows an athlete the athlete switches and the shared one, and a coach all of them", () => {
    expect(visibleGroups(false).map((g) => g.kind)).toEqual(["program_updated", "comment", "weekly_summary", "thread_reply"]);
    expect(visibleGroups(true)).toHaveLength(PREF_KINDS.length);
  });

  it("uses plain wording: no em dash or en dash, no exclamation mark, no marketing words", () => {
    for (const group of PREF_GROUPS) {
      const text = `${group.label} ${group.hint}`;
      expect(text).not.toMatch(/[\u2013\u2014!]/);
      expect(text).not.toMatch(/upgrade|offer|exclusive|don't miss|free/i);
    }
  });
});
