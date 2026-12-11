import { readFileSync } from "node:fs";
import { join } from "node:path";
import { schema } from "@/appwrite/schema";
import { NO_CONSENT, type ConsentState } from "./consent";
import {
  HEALTH_BUCKETS,
  HEALTH_FEATURES,
  HEALTH_FIELD_COLUMNS,
  HEALTH_ROW_TABLES,
  HOLD_COLUMNS,
  HealthConsentRequiredError,
  holdColumnOf,
  isHealthRow,
  sourceColumnOf,
  type HealthFieldTable,
  NOT_GATED,
  healthAllowed,
  healthGateStatus,
  heldValuesOf,
  isHealthConsentRequired,
} from "./health-gate";
import { HEALTH_GATE_COPY, HEALTH_SWITCH_COPY } from "./health-gate-copy";
import { CURRENT_VERSIONS } from "./versions";

const record = (granted: boolean, version = CURRENT_VERSIONS.health) =>
  ({ id: "r", kind: "health", version, granted, source: "settings", acceptedAt: "2026-12-01T00:00:00.000Z" }) as const;
const state = (health: ConsentState["health"]): ConsentState => ({ ...NO_CONSENT, health });

describe("what the gate covers", () => {
  const table = (id: string) => schema.tables.find((t) => t.id === id)!;
  const columns = (id: string) => table(id).columns.map((c) => c.key);

  it("names Joey's three features", () => {
    expect(HEALTH_FEATURES).toEqual(["bodyweight", "notes", "video"]);
  });

  it("only names tables and columns the schema has", () => {
    for (const id of HEALTH_ROW_TABLES) expect(table(id)).toBeDefined();
    for (const [id, cols] of Object.entries(HEALTH_FIELD_COLUMNS)) {
      for (const col of cols) expect(columns(id), `${id}.${col}`).toContain(col);
    }
    for (const bucket of HEALTH_BUCKETS) expect(schema.buckets.map((b) => b.id)).toContain(bucket);
  });

  it("holds every gated column, and the hold table has a column for each and for nothing else", () => {
    const gated = new Set(Object.entries(HEALTH_FIELD_COLUMNS).flatMap(([t, cols]) => cols.map((c) => holdColumnOf(t as HealthFieldTable, c))));
    expect([...gated].sort()).toEqual([...HOLD_COLUMNS].sort());
    const holdColumns = columns("health_holds");
    for (const col of HOLD_COLUMNS) expect(holdColumns).toContain(col);
    expect(holdColumns.filter((c) => !HOLD_COLUMNS.includes(c as never)).sort()).toEqual(["athlete_id", "held_at", "source_id", "source_table"]);
  });

  it("holds a sick day's note in the hold's notes, and every gated table is one a hold can come from", () => {
    expect(holdColumnOf("sick_days", "note")).toBe("notes");
    expect(sourceColumnOf("sick_days", "notes")).toBe("note");
    expect(sourceColumnOf("sick_days", "video_file_id")).toBeNull();
    expect(sourceColumnOf("sets", "video_proxy_id")).toBe("video_proxy_id");
    const elements = (table("health_holds").columns.find((c) => c.key === "source_table") as unknown as { elements: string[] }).elements;
    expect([...elements].sort()).toEqual(Object.keys(HEALTH_FIELD_COLUMNS).sort());
  });

  it("tells an athlete's own reply from a coach's comment", () => {
    expect(isHealthRow("set_comments", { athlete_id: "a", author_id: "a" })).toBe(true);
    expect(isHealthRow("set_comments", { athlete_id: "a", author_id: "c" })).toBe(false);
    expect(isHealthRow("set_comments", { author_id: "a" })).toBe(false);
    expect(isHealthRow("bodyweight_entries", { athlete_id: "a" })).toBe(true);
    expect(isHealthRow("sets", { athlete_id: "a", author_id: "a" })).toBe(false);
  });

  it("sizes each hold column to hold what it came from", () => {
    const size = (t: string, c: string) => (table(t).columns.find((x) => x.key === c) as { size: number }).size;
    expect(size("health_holds", "notes")).toBeGreaterThanOrEqual(Math.max(size("sets", "notes"), size("sessions", "notes"), size("sick_days", "note")));
    for (const c of ["video_file_id", "video_poster_id", "video_proxy_id"]) {
      expect(size("health_holds", c)).toBeGreaterThanOrEqual(size("sets", c));
    }
  });

  it("is not tempted by a column nobody decided about: every note-, clip- or weight-like column is either gated or listed as not gated", () => {
    const gated = new Set([
      ...Object.entries(HEALTH_FIELD_COLUMNS).flatMap(([t, cols]) => cols.map((c) => `${t}.${c}`)),
      ...HEALTH_ROW_TABLES.flatMap((t) => columns(t).map((c) => `${t}.${c}`)),
      // The athlete's own replies: gated by re-stamping the row (HEALTH_AUTHORED_ROW_TABLES).
      "set_comments.body",
    ]);
    const looksHealthy = /(^|_)(notes?|body|weight|video|injury|pain)(_|$)/;
    const decided = new Set([
      "reference_maxes.value_kg", // a training max, not a body weight
      "programs.notes", "program_blocks.notes", "program_weeks.notes", "program_days.notes", "prescriptions.notes", // the coach's
      "exercises.is_bodyweight", // an exercise's load flag
      "exercises.video_default", "prescriptions.video_required", // the coach's ask for a clip, not a clip
      "push_subscriptions.notify_clips",
      // The coach's own record of which clip id it cleared: an identifier in the
      // coach's row, not footage. The clip behind it is withheld.
      "set_reviews.video_file_id",
      // The hold table is where the gated values wait, readable by the athlete alone.
      "health_holds.notes", "health_holds.video_file_id", "health_holds.video_poster_id", "health_holds.video_proxy_id",
    ]);
    const undecided: string[] = [];
    for (const t of schema.tables) {
      for (const c of t.columns) {
        const key = `${t.id}.${c.key}`;
        if (looksHealthy.test(c.key) && !gated.has(key) && !decided.has(key)) undecided.push(key);
      }
    }
    expect(undecided, "gate it in lib/legal/health-gate.ts, or decide it here and in NOT_GATED").toEqual([]);
  });

  it("lists every not-gated item that docs/health-consent-gate.md names, so the two read the same list", () => {
    const doc = readFileSync(join(process.cwd(), "docs/health-consent-gate.md"), "utf8");
    for (const entry of ["sex", "self-reported maxes"]) {
      expect(NOT_GATED.map((e) => e.what)).toContain(entry);
      expect(doc.toLowerCase()).toContain(`**${entry}`);
    }
  });

  it("says why each thing it leaves alone is left alone", () => {
    expect(NOT_GATED.length).toBeGreaterThan(5);
    for (const entry of NOT_GATED) {
      expect(entry.what && entry.where && entry.why).toBeTruthy();
      expect(entry.why).not.toMatch(/—/);
    }
  });
});

describe("whether the features are open", () => {
  it("only on a grant to today's wording", () => {
    expect(healthAllowed(state(record(true)))).toBe(true);
    expect(healthAllowed(state(record(false)))).toBe(false);
    expect(healthAllowed(state(record(true, "2020-01-01")))).toBe(false);
    expect(healthAllowed(NO_CONSENT)).toBe(false);
  });

  it("says which way it is shut", () => {
    expect(healthGateStatus(state(record(true)))).toBe("open");
    expect(healthGateStatus(state(record(false)))).toBe("withdrawn");
    expect(healthGateStatus(state(record(true, "2020-01-01")))).toBe("outdated");
    expect(healthGateStatus(NO_CONSENT)).toBe("never");
  });
});

describe("heldValuesOf", () => {
  it("returns only the gated columns that hold something", () => {
    expect(heldValuesOf("sets", { notes: "knee", video_file_id: "c", video_poster_id: "  ", load_kg: 100 })).toEqual({ notes: "knee", video_file_id: "c" });
    expect(heldValuesOf("sessions", { notes: "x", name: "Heavy" })).toEqual({ notes: "x" });
    expect(heldValuesOf("bodyweight_entries", { weight_kg: 90 })).toEqual({});
  });
});

describe("the refusal", () => {
  it("is a 400 so the offline queue keeps it as evidence and moves on", () => {
    const error = new HealthConsentRequiredError("video");
    expect(error.code).toBe(400);
    expect(isHealthConsentRequired(error)).toBe(true);
    expect(isHealthConsentRequired({ message: "health-consent-required" })).toBe(true);
    expect(isHealthConsentRequired(new Error("other"))).toBe(false);
  });
});

describe("the copy", () => {
  const all = (): string[] => [
    ...Object.values(HEALTH_SWITCH_COPY),
    HEALTH_GATE_COPY.videoOff,
    HEALTH_GATE_COPY.noteFieldOff,
    ...(["bodyweight", "notes", "video"] as const).flatMap((k) => Object.values(HEALTH_GATE_COPY[k])),
  ];

  it("has no em dash and no hype word", () => {
    for (const line of all()) {
      expect(line).not.toMatch(/—|–/);
      expect(line).not.toMatch(/\b(seamless|robust|unlock|leverage|amazing)\b/i);
    }
  });

  it("always says nothing is deleted and where to turn it back on", () => {
    for (const k of ["bodyweight", "notes", "video"] as const) {
      for (const line of Object.values(HEALTH_GATE_COPY[k])) {
        expect(line).toMatch(/Nothing is deleted/);
        expect(line).toMatch(/Me, under Privacy/);
      }
    }
  });
});
