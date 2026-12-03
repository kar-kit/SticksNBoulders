import { schema } from "@/appwrite/schema";
import { NO_CONSENT, type ConsentState } from "./consent";
import {
  HEALTH_BUCKETS,
  HEALTH_FEATURES,
  HEALTH_FIELD_COLUMNS,
  HEALTH_ROW_TABLES,
  HOLD_COLUMNS,
  HealthConsentRequiredError,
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
    const gated = new Set(Object.values(HEALTH_FIELD_COLUMNS).flat());
    expect([...gated].sort()).toEqual([...HOLD_COLUMNS].sort());
    const holdColumns = columns("health_holds");
    for (const col of HOLD_COLUMNS) expect(holdColumns).toContain(col);
    expect(holdColumns.filter((c) => !HOLD_COLUMNS.includes(c as never)).sort()).toEqual(["athlete_id", "held_at", "source_id", "source_table"]);
  });

  it("sizes each hold column to hold what it came from", () => {
    const size = (t: string, c: string) => (table(t).columns.find((x) => x.key === c) as { size: number }).size;
    expect(size("health_holds", "notes")).toBeGreaterThanOrEqual(Math.max(size("sets", "notes"), size("sessions", "notes")));
    for (const c of ["video_file_id", "video_poster_id", "video_proxy_id"]) {
      expect(size("health_holds", c)).toBeGreaterThanOrEqual(size("sets", c));
    }
  });

  it("is not tempted by a column nobody decided about: every note-, clip- or weight-like column is either gated or listed as not gated", () => {
    const gated = new Set([
      ...Object.entries(HEALTH_FIELD_COLUMNS).flatMap(([t, cols]) => cols.map((c) => `${t}.${c}`)),
      ...HEALTH_ROW_TABLES.flatMap((t) => columns(t).map((c) => `${t}.${c}`)),
    ]);
    const looksHealthy = /(^|_)(notes?|body|weight|video|injury|pain)(_|$)/;
    const decided = new Set([
      "sick_days.note", // NOT_GATED: sick-day note
      "set_comments.body", // NOT_GATED: comments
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
