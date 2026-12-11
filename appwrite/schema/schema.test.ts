import { SERVER_ONLY_TABLES, USER_WRITABLE_TABLES } from "@/appwrite/documents/policy";
import { DATABASE_ID, schema } from "./index";
import type { TableSpec } from "./types";
import { LOGGED_RPE_VALUES } from "@/lib/logging/set";
import { REACTION_EMOJI_MAX, REACTION_EMOJIS } from "@/appwrite/documents/reaction";
import { CONSENT_KINDS, CONSENT_SOURCES } from "@/lib/legal/versions";

const table = (id: string): TableSpec => {
  const found = schema.tables.find((t) => t.id === id);
  if (!found) throw new Error(`No table ${id} in the schema`);
  return found;
};

const columnKeys = (id: string) => table(id).columns.map((c) => c.key);

describe("schema shape", () => {
  it("declares the database the rest of the app reads from", () => {
    expect(schema.id).toBe(DATABASE_ID);
    expect(schema.version).toBeGreaterThanOrEqual(1);
  });

  // Titled by what it asserts rather than by which phase happens to be done:
  // the old title named the phases and went stale twice in three tickets.
  it("holds every table the build has agreed on, and none it has not", () => {
    expect(schema.tables.map((t) => t.id).sort()).toEqual([
      "access_codes",
      "api_requests",
      "api_tokens",
      "bodyweight_entries",
      "coach_athlete_links",
      "comment_reactions",
      "consents",
      "early_access_requests",
      "email_outbox",
      "email_prefs",
      "exercises",
      "health_holds",
      "invite_codes",
      "prescriptions",
      "profiles",
      "program_blocks",
      "program_days",
      "program_weeks",
      "programs",
      "push_subscriptions",
      "reference_maxes",
      "sessions",
      "set_comments",
      "set_reviews",
      "sets",
      "sick_days",
      "stats_rollups",
      "thread_reads",
    ]);
    // Templates are programs with no athlete, not a table of their own. A
    // second model for "the same block, unassigned" is the retrofit to avoid.
    expect(schema.tables.map((t) => t.id)).not.toContain("workout_templates");
  });

  /**
   * The drift this catches bit mid-ticket: reference_maxes was designed
   * client-writable, inverted to server-only when the probe proved a stranger
   * could forge a row, and the live table kept its create("users") until the
   * applier ran again. A build-time assertion is cheaper than finding it in a
   * probe against a live instance.
   */
  it("gives no table-level create to a server-only table", () => {
    for (const table of schema.tables.filter((t) => SERVER_ONLY_TABLES.includes(t.id as never))) {
      expect(table.permissions, `${table.id} must be written only with the API key`).toEqual([]);
    }
  });

  it("names every table uniquely, with unique columns and indexes inside each", () => {
    const ids = schema.tables.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of schema.tables) {
      const cols = t.columns.map((c) => c.key);
      expect(new Set(cols).size, `duplicate column in ${t.id}`).toBe(cols.length);
      const idx = t.indexes.map((i) => i.key);
      expect(new Set(idx).size, `duplicate index in ${t.id}`).toBe(idx.length);
    }
  });

  it("only indexes columns that exist", () => {
    for (const t of schema.tables) {
      const cols = new Set(t.columns.map((c) => c.key));
      for (const index of t.indexes) {
        for (const column of index.columns) {
          expect(cols.has(column), `${t.id}.${index.key} indexes missing column ${column}`).toBe(true);
        }
      }
    }
  });

  it("gives every index an order list matching its column count, or none at all", () => {
    for (const t of schema.tables) {
      for (const index of t.indexes) {
        if (!index.orders) continue;
        expect(index.orders.length, `${t.id}.${index.key}`).toBe(index.columns.length);
      }
    }
  });
});

describe("Appwrite constraints the server enforces", () => {
  it("never puts a default on a required column", () => {
    // Appwrite rejects this outright with column_default_unsupported. Caught
    // here rather than halfway through a live apply.
    for (const t of schema.tables) {
      for (const c of t.columns) {
        const hasDefault = "default" in c && c.default !== undefined;
        expect(c.required && hasDefault, `${t.id}.${c.key}`).toBe(false);
      }
    }
  });

  it("sizes every string column", () => {
    for (const t of schema.tables) {
      for (const c of t.columns) {
        if (c.type !== "string") continue;
        expect(c.size, `${t.id}.${c.key}`).toBeGreaterThan(0);
      }
    }
  });

  it("gives every enum at least two elements", () => {
    for (const t of schema.tables) {
      for (const c of t.columns) {
        if (c.type !== "enum") continue;
        expect(c.elements.length, `${t.id}.${c.key}`).toBeGreaterThanOrEqual(2);
      }
    }
  });
});

describe("permission invariants", () => {
  it("puts row security on every table, because the reader differs per row", () => {
    for (const t of schema.tables) {
      expect(t.rowSecurity, t.id).toBe(true);
    }
  });

  it("never pairs row security with a blanket table-level read", () => {
    // Appwrite grants access on table-level OR row-level permission. A
    // table-level read alongside row security makes every row readable by
    // every signed-in user, silently. This is the sev-1 shape.
    for (const t of schema.tables) {
      const reads = t.permissions.filter((p) => p.startsWith("read("));
      expect(reads, `${t.id} would expose every row`).toEqual([]);
    }
  });

  it("lets no user create a rollup, a coach link or an invite code", () => {
    // Rollups are written by a Function. Link redemption runs server side,
    // never client side, or an athlete could grant themselves a coach -- and a
    // code someone can mint is a code they can mint naming another coach.
    expect(table("stats_rollups").permissions).toEqual([]);
    expect(table("coach_athlete_links").permissions).toEqual([]);
    expect(table("invite_codes").permissions).toEqual([]);
    expect(table("access_codes").permissions).toEqual([]);
  });

  it("keeps the coach's suggestion switch on the server-only link row, defaulting to direct", () => {
    // Order 28. Coach-authored and it decides what an athlete sees, so it must
    // not live anywhere a browser can create or update. Optional with a
    // default, so adding it to rows linked before Order 28 rewrites nothing.
    const column = table("coach_athlete_links").columns.find((c) => c.key === "suggestions_mode");
    expect(column).toMatchObject({ type: "enum", elements: ["direct", "held"], required: false, default: "direct" });
    expect(table("coach_athlete_links").permissions).toEqual([]);
  });

  it("lets a signed-in user create their own logging rows", () => {
    for (const id of ["profiles", "exercises", "sessions", "sets"]) {
      expect(table(id).permissions, id).toContain('create("users")');
    }
  });
});

describe("exercises' video default", () => {
  it("is a nullable boolean with no default, so applying it rewrites no row", () => {
    const column = table("exercises").columns.find((c) => c.key === "video_default");
    expect(column).toEqual({ key: "video_default", type: "boolean", required: false });
  });
});

describe("invite codes", () => {
  it("holds no code column, because the code is the row id", () => {
    // Uniqueness then comes from the primary key rather than from an index
    // anyone has to trust, and redeeming one is a point read, not a query.
    expect(columnKeys("invite_codes")).toEqual(["coach_id", "created_at"]);
  });

  it("allows a coach only one code, so the one they gave out stays the one", () => {
    const index = table("invite_codes").indexes.find((i) => i.columns.includes("coach_id"));
    expect(index?.type).toBe("unique");
  });
});

describe("access codes (v29)", () => {
  const column = (key: string) => table("access_codes").columns.find((c) => c.key === key);

  it("is the table v29 appended, directly before v30's, so applying it rewrites no existing row", () => {
    expect(schema.version).toBeGreaterThanOrEqual(30);
    const ids = schema.tables.map((t) => t.id);
    expect(ids[ids.indexOf("access_codes") + 1]).toBe("health_holds");
  });

  it("holds exactly the columns the claim and the dashboard read, and none for the code", () => {
    // The code IS the row id, as for invite codes.
    expect(columnKeys("access_codes")).toEqual([
      "coach_id",
      "label",
      "created_at",
      "expires_at",
      "status",
      "uses",
      "claimed_by",
      "claimed_at",
    ]);
  });

  it("is server-only: no table-level create, and row security on", () => {
    expect(table("access_codes").permissions).toEqual([]);
    expect(table("access_codes").rowSecurity).toBe(true);
    expect(SERVER_ONLY_TABLES).toContain("access_codes");
  });

  it("stores only active or revoked, because claimed and expired are derived", () => {
    expect(column("status")).toMatchObject({ type: "enum", elements: ["active", "revoked"], required: true });
  });

  it("bounds uses to 0 or 1 in the database itself, the backstop under the atomic claim", () => {
    // Appwrite forbids a default on a required column, so this is optional
    // with default 0. The max is what refuses a second claim if a caller ever
    // omits the bound on incrementRowColumn.
    expect(column("uses")).toEqual({ key: "uses", type: "integer", required: false, default: 0, min: 0, max: 1 });
  });

  it("requires an expiry, so no code lives forever", () => {
    expect(column("expires_at")).toMatchObject({ type: "datetime", required: true });
    expect(column("created_at")).toMatchObject({ type: "datetime", required: true });
  });

  it("leaves the coach, the label and the claim record optional", () => {
    // A code for nobody's coach is normal; a claim is recorded in a second
    // step, after the account exists.
    for (const key of ["coach_id", "label", "claimed_by", "claimed_at"]) {
      expect(column(key)?.required, key).toBe(false);
    }
  });

  it("sizes every id column to an Appwrite id, and the label to what the dashboard accepts", () => {
    expect(column("coach_id")).toMatchObject({ type: "string", size: 36 });
    expect(column("claimed_by")).toMatchObject({ type: "string", size: 36 });
    expect(column("label")).toMatchObject({ type: "string", size: 64 });
  });

  it("indexes the two person columns DSAR and the dashboard look rows up by", () => {
    const indexes = table("access_codes").indexes;
    expect(indexes.find((i) => i.columns.join() === "claimed_by")).toBeDefined();
    expect(indexes.find((i) => i.columns.join() === "coach_id")).toBeDefined();
  });
});

describe("early-access requests (v32)", () => {
  const column = (key: string) => table("early_access_requests").columns.find((c) => c.key === key);

  it("is the table v32 appended, directly before v34's two, so applying it rewrote no existing row", () => {
    expect(schema.version).toBeGreaterThanOrEqual(32);
    expect(schema.tables.at(-3)?.id).toBe("early_access_requests");
  });

  it("holds the form's fields, a timestamp, the consent record and the email state, and nothing that identifies a device", () => {
    expect(columnKeys("early_access_requests")).toEqual([
      "email",
      "athletes",
      "source",
      "created_at",
      "consent_version",
      "consent_text",
      "reply_status",
      "reply_at",
      "notify_status",
      "notify_at",
      "email_error",
      "email_attempts",
    ]);
    expect(columnKeys("early_access_requests").join(" ")).not.toMatch(/ip|agent|referr|name|header|token/i);
  });

  it("is server-only: no table-level permission, row security on, and a policy that grants nothing", () => {
    expect(table("early_access_requests").permissions).toEqual([]);
    expect(table("early_access_requests").rowSecurity).toBe(true);
    expect(SERVER_ONLY_TABLES).toContain("early_access_requests");
    expect(USER_WRITABLE_TABLES).not.toContain("early_access_requests");
  });

  it("sizes the address to RFC 5321 and the source to the pattern the route enforces", () => {
    expect(column("email")).toMatchObject({ type: "string", size: 254, required: true });
    expect(column("source")).toMatchObject({ type: "string", size: 24, required: true });
  });

  it("offers exactly the athlete bands the form offers, and requires nothing the form does not ask", () => {
    expect(column("athletes")).toMatchObject({ type: "enum", elements: ["1-5", "6-15", "16-30", "30+"], required: false });
    expect(column("consent_version")?.required).toBe(true);
    expect(column("consent_text")).toMatchObject({ type: "string", size: 300, required: true });
  });

  it("has three email states, defaulting to pending, because Appwrite forbids a default on a required column", () => {
    for (const key of ["reply_status", "notify_status"]) {
      expect(column(key)).toMatchObject({ type: "enum", elements: ["pending", "sent", "failed"], required: false, default: "pending" });
    }
    expect(column("email_attempts")).toMatchObject({ type: "integer", required: false, default: 0, min: 0 });
  });

  it("indexes the time the dashboard sorts and the cap counts by, and the two states it filters on", () => {
    const indexes = table("early_access_requests").indexes;
    expect(indexes.find((i) => i.columns.join() === "created_at")).toBeDefined();
    expect(indexes.find((i) => i.columns.join() === "reply_status")).toBeDefined();
    expect(indexes.find((i) => i.columns.join() === "notify_status")).toBeDefined();
  });
});

describe("the two Appwrite rules from CLAUDE.md", () => {
  it("denormalises athlete_id onto sets, because there is no join", () => {
    expect(columnKeys("sets")).toContain("athlete_id");
    expect(columnKeys("sets")).toContain("session_id");
  });

  it("stores e1rm on the set rather than deriving it on read", () => {
    expect(columnKeys("sets")).toContain("e1rm_kg");
  });

  it("indexes every field the coach side filters or sorts by", () => {
    const setIndexes = table("sets").indexes.map((i) => i.columns.join(","));
    expect(setIndexes).toContain("athlete_id,logged_at");
    expect(setIndexes).toContain("athlete_id,exercise_id,logged_at");
    expect(setIndexes).toContain("session_id");
  });

  it("keys rollups one per athlete per exercise per week, uniquely", () => {
    const unique = table("stats_rollups").indexes.find((i) => i.type === "unique");
    expect(unique?.columns).toEqual(["athlete_id", "exercise_id", "week_start"]);
  });

  it("holds the aggregates every chart reads", () => {
    const keys = columnKeys("stats_rollups");
    for (const key of ["set_count", "volume_reps", "tonnage_kg", "best_e1rm_kg"]) {
      expect(keys, key).toContain(key);
    }
  });
});

describe("offline safety", () => {
  it.each([
    ["sets", "client_set_id"],
    ["sessions", "client_session_id"],
  ])("unique-indexes %s.%s so a retry cannot duplicate a row", (tableId, key) => {
    // The write-ahead queue retries on reconnect. Without a unique index, a
    // retried set is logged twice and the athlete's tonnage is wrong.
    expect(columnKeys(tableId)).toContain(key);
    const index = table(tableId).indexes.find((i) => i.columns.join(",") === key);
    expect(index?.type).toBe("unique");
  });

  it.each([
    ["sets", "client_set_id"],
    ["sessions", "client_session_id"],
  ])("requires %s.%s, so a row cannot be written without one", (tableId, key) => {
    const column = table(tableId).columns.find((c) => c.key === key);
    expect(column?.required).toBe(true);
  });
});

describe("logging rules encoded in the schema", () => {
  it("allows a null RPE, because 'not sure' is a real answer", () => {
    const rpe = table("sets").columns.find((c) => c.key === "rpe");
    expect(rpe?.required).toBe(false);
    expect(rpe).toMatchObject({ type: "float", max: 10 });
  });

  it("takes the sheet's Under 6 answers, down to 3 and no lower (v16, F10)", () => {
    expect(schema.version).toBeGreaterThanOrEqual(16);
    const rpe = table("sets").columns.find((c) => c.key === "rpe");
    expect(rpe).toEqual({ key: "rpe", type: "float", required: false, min: 3, max: 10 });
    expect(Math.min(...LOGGED_RPE_VALUES)).toBe(rpe && "min" in rpe ? rpe.min : undefined);
  });

  it("carries the warm-up flag that excludes a set from PRs", () => {
    expect(columnKeys("sets")).toContain("is_warmup");
  });

  it("lets a session stay open, so the logger can resume one", () => {
    const finished = table("sessions").columns.find((c) => c.key === "finished_at");
    expect(finished?.required).toBe(false);
  });

  it("lets sex be unset, but keeps it for DOTS", () => {
    const sex = table("profiles").columns.find((c) => c.key === "sex");
    expect(sex?.required).toBe(false);
    expect(sex).toMatchObject({ type: "enum", elements: ["male", "female"] });
  });

  it("gives exercises a fulltext index, because the rule is type, never hunt", () => {
    const search = table("exercises").indexes.find((i) => i.type === "fulltext");
    expect(search?.columns).toEqual(["name"]);
    expect(columnKeys("exercises")).toContain("normalised_name");
  });
});

describe("the video bucket", () => {
  const bucket = schema.buckets.find((b) => b.id === "set_videos")!;

  it("exists, because infrastructure is not clicked into a console", () => {
    expect(bucket).toBeDefined();
    expect(schema.buckets.map((b) => b.id).sort()).toEqual(["avatars", "set_video_posters", "set_video_proxies", "set_videos"]);
  });

  /**
   * Per-file, for the same reason tables use row security: the reader differs
   * per clip. A bucket-wide read would make every athlete's video visible to
   * every signed-in user on the instance.
   */
  it("secures each file rather than the bucket", () => {
    expect(bucket.fileSecurity).toBe(true);
    expect(bucket.permissions.join(" ")).not.toContain("read(");
  });

  /**
   * The instance's _APP_STORAGE_LIMIT is the hard ceiling -- Appwrite rejects
   * a bucket asking for more than the instance allows -- so this has to track
   * it rather than what we would like. Raised from Appwrite's 30MB default
   * when uploads moved to the NAS, because 30MB does not hold a 60-second
   * 1080p clip.
   */
  it("caps files at what the instance will actually accept", () => {
    expect(bucket.maximumFileSizeBytes).toBe(200_000_000);
  });

  it("accepts only what a phone camera produces", () => {
    expect([...bucket.allowedFileExtensions].sort()).toEqual(["m4v", "mov", "mp4", "webm"]);
  });

  /**
   * Appwrite skips encryption above 20MB, so enabling it would encrypt short
   * clips and silently not long ones. A guarantee that holds only sometimes is
   * worse than one that does not exist.
   */
  it("claims no encryption or antivirus it cannot actually deliver", () => {
    expect(bucket.encryption).toBe(false);
    expect(bucket.antivirus).toBe(false);
  });

  it("does not waste CPU compressing already-compressed video", () => {
    expect(bucket.compression).toBe("none");
  });
});

describe("the program tables (Order 19)", () => {
  const PROGRAM_TABLES = ["programs", "program_blocks", "program_weeks", "program_days", "prescriptions"];

  it("are written only with the API key", () => {
    // Appwrite polices who reads a row, not what a row claims: a client-side
    // create would let anyone put a day on anyone's Today.
    for (const id of PROGRAM_TABLES) expect(table(id).permissions, id).toEqual([]);
  });

  it("denormalise the program, coach and athlete onto every row", () => {
    for (const id of PROGRAM_TABLES.slice(1)) {
      expect(columnKeys(id), id).toEqual(expect.arrayContaining(["program_id", "coach_id", "athlete_id"]));
    }
  });

  it("let athlete_id be null, so a template is a program nobody is assigned to", () => {
    for (const id of PROGRAM_TABLES) {
      expect(table(id).columns.find((c) => c.key === "athlete_id")?.required, id).toBe(false);
    }
  });

  it("order every child by an explicit position", () => {
    for (const id of PROGRAM_TABLES.slice(1)) {
      expect(table(id).columns.find((c) => c.key === "position"), id).toMatchObject({ type: "integer", required: true });
    }
  });

  it("give each week its own status, so a week can be published on its own", () => {
    expect(table("program_weeks").columns.find((c) => c.key === "status")).toMatchObject({
      type: "enum",
      elements: ["draft", "published"],
    });
  });

  it("put the calendar on the day, and index Today's question", () => {
    expect(table("program_days").columns.find((c) => c.key === "scheduled_on")?.required).toBe(false);
    const index = table("program_days").indexes.find((i) => i.key === "idx_athlete_scheduled");
    expect(index?.columns).toEqual(["athlete_id", "scheduled_on"]);
  });

  it("keep the load cell as typed, with its kind derived beside it", () => {
    expect(columnKeys("prescriptions")).toEqual(expect.arrayContaining(["load", "load_kind"]));
  });

  it("hold a backoff rule as an optional column, so existing lines are untouched (Order 21)", () => {
    expect(table("prescriptions").columns.find((c) => c.key === "backoff")).toMatchObject({
      type: "string",
      required: false,
    });
  });

  it("point a percentage at another lift's max with one nullable id, so every existing line keeps its own (v12)", () => {
    expect(schema.version).toBeGreaterThanOrEqual(12);
    expect(table("prescriptions").columns.find((c) => c.key === "reference_exercise_id")).toEqual({
      key: "reference_exercise_id",
      type: "string",
      size: 36,
      required: false,
    });
    expect(table("prescriptions").indexes.some((i) => i.columns.includes("reference_exercise_id"))).toBe(false);
  });

  it("add only optional columns to the tables athletes already write", () => {
    // Additive, and never required: a required column on sets would reject
    // every queued write from a phone still running last week's build.
    const added = [
      ["sessions", "program_day_id"],
      ["sets", "prescription_id"],
      ["sets", "prescribed"],
    ] as const;
    for (const [tableId, key] of added) {
      expect(table(tableId).columns.find((c) => c.key === key)?.required, `${tableId}.${key}`).toBe(false);
    }
  });
});

describe("prescribed warm-ups and pause seconds (v15)", () => {
  it("are two nullable integers with no default, so applying them rewrites no line", () => {
    expect(schema.version).toBeGreaterThanOrEqual(15);
    const columns = table("prescriptions").columns;
    expect(columns.find((c) => c.key === "warmup_sets")).toEqual({
      key: "warmup_sets",
      type: "integer",
      required: false,
      min: 0,
      max: 10,
    });
    expect(columns.find((c) => c.key === "pause_seconds")).toEqual({
      key: "pause_seconds",
      type: "integer",
      required: false,
      min: 0,
      max: 10,
    });
    const indexed = table("prescriptions").indexes.flatMap((i) => i.columns);
    expect(indexed).not.toContain("warmup_sets");
    expect(indexed).not.toContain("pause_seconds");
  });
});

describe("session names (v14)", () => {
  it("are one nullable string with no default, so applying it rewrites no session", () => {
    expect(schema.version).toBeGreaterThanOrEqual(14);
    expect(table("sessions").columns.find((c) => c.key === "name")).toEqual({
      key: "name",
      type: "string",
      size: 80,
      required: false,
    });
    expect(table("sessions").indexes.some((i) => i.columns.includes("name"))).toBe(false);
  });
});

describe("profile pictures (v13)", () => {
  const bucket = schema.buckets.find((b) => b.id === "avatars")!;

  it("point at a file with one nullable id, so every existing profile is untouched", () => {
    expect(schema.version).toBeGreaterThanOrEqual(13);
    expect(table("profiles").columns.find((c) => c.key === "avatar_file_id")).toEqual({
      key: "avatar_file_id",
      type: "string",
      size: 36,
      required: false,
    });
  });

  it("secure each picture per file, with no bucket-wide read", () => {
    // A bucket-level read would show every face to every signed-in stranger.
    expect(bucket.fileSecurity).toBe(true);
    expect(bucket.permissions).toEqual(['create("users")']);
  });

  it("accept only what the browser re-encodes to, under 2MB", () => {
    expect([...bucket.allowedFileExtensions].sort()).toEqual(["jpeg", "jpg", "webp"]);
    expect(bucket.maximumFileSizeBytes).toBe(2_000_000);
  });

  it("encrypt only because the size cap keeps every file under Appwrite's 20MB encryption cutoff", () => {
    expect(bucket.encryption).toBe(true);
    expect(bucket.maximumFileSizeBytes).toBeLessThanOrEqual(20_000_000);
  });
});

describe("clip posters (v17, F12)", () => {
  const bucket = schema.buckets.find((b) => b.id === "set_video_posters")!;
  const clips = schema.buckets.find((b) => b.id === "set_videos")!;

  it("point at a poster with one nullable id, so every existing set is untouched", () => {
    expect(schema.version).toBeGreaterThanOrEqual(17);
    expect(table("sets").columns.find((c) => c.key === "video_poster_id")).toEqual({
      key: "video_poster_id",
      type: "string",
      // A poster id is the clip id plus "_poster", and Appwrite ids stop at 36.
      size: 36,
      required: false,
    });
    expect(table("sets").indexes.some((i) => i.columns.includes("video_poster_id"))).toBe(false);
  });

  it("secure each poster per file, exactly as the clip bucket does", () => {
    expect(bucket.fileSecurity).toBe(true);
    expect(bucket.permissions).toEqual(clips.permissions);
    expect(bucket.permissions.join(" ")).not.toContain("read(");
  });

  it("accept only small images: what a canvas or ffmpeg writes, under 1MB", () => {
    expect([...bucket.allowedFileExtensions].sort()).toEqual(["jpeg", "jpg", "webp"]);
    expect(bucket.maximumFileSizeBytes).toBe(1_000_000);
    expect(bucket.compression).toBe("none");
  });

  it("encrypt only because the size cap keeps every file under Appwrite's 20MB encryption cutoff", () => {
    expect(bucket.encryption).toBe(true);
    expect(bucket.maximumFileSizeBytes).toBeLessThanOrEqual(20_000_000);
  });
});

describe("re-queueing a replaced clip (v18)", () => {
  it("records which clip a review cleared, as one nullable id, so every existing review is untouched", () => {
    expect(schema.version).toBeGreaterThanOrEqual(18);
    expect(table("set_reviews").columns.find((c) => c.key === "video_file_id")).toEqual({
      key: "video_file_id",
      type: "string",
      // An Appwrite file id, like sets.video_file_id.
      size: 36,
      required: false,
    });
    // Compared in memory against the set's clip, never queried by.
    expect(table("set_reviews").indexes.some((i) => i.columns.includes("video_file_id"))).toBe(false);
  });
});

describe("failed sets (v19, F19)", () => {
  it("record a miss as one nullable boolean with no default, so every existing set is untouched", () => {
    expect(schema.version).toBeGreaterThanOrEqual(19);
    // No default: a default would have Appwrite stamp a value on every row
    // when the column is created. Null reads as not failed everywhere.
    expect(table("sets").columns.find((c) => c.key === "failed")).toEqual({
      key: "failed",
      type: "boolean",
      required: false,
    });
    // Read with the row, never filtered or sorted by.
    expect(table("sets").indexes.some((i) => i.columns.includes("failed"))).toBe(false);
  });

  it("let reps go to 0, which is how a missed single is logged", () => {
    expect(table("sets").columns.find((c) => c.key === "reps")).toMatchObject({ type: "integer", min: 0 });
  });
});

describe("bodyweight exercises (v20, F20)", () => {
  it("flag a bodyweight movement with one nullable boolean and no default, so every existing exercise is untouched", () => {
    expect(schema.version).toBeGreaterThanOrEqual(20);
    // No default, like video_default: null reads as not bodyweight, and
    // applying the column rewrites no row.
    expect(table("exercises").columns.find((c) => c.key === "is_bodyweight")).toEqual({
      key: "is_bodyweight",
      type: "boolean",
      required: false,
    });
    expect(table("exercises").indexes.some((i) => i.columns.includes("is_bodyweight"))).toBe(false);
  });

  it("already let a set's load be 0, so a 0 kg pull-up needs no change to the sets table", () => {
    expect(table("sets").columns.find((c) => c.key === "load_kg")).toMatchObject({ type: "float", min: 0 });
  });
});

describe("cardio (v21, F23)", () => {
  it("adds an exercise kind as a nullable enum with no default, so every existing exercise stays strength", () => {
    expect(schema.version).toBeGreaterThanOrEqual(21);
    expect(table("exercises").columns.find((c) => c.key === "kind")).toEqual({
      key: "kind",
      type: "enum",
      elements: ["strength", "cardio"],
      required: false,
    });
    expect(table("exercises").indexes.some((i) => i.columns.includes("kind"))).toBe(false);
  });

  it("puts a cardio set in the sets table with two nullable columns and no default, so no set is rewritten", () => {
    const columns = table("sets").columns;
    expect(columns.find((c) => c.key === "duration_seconds")).toEqual({
      key: "duration_seconds",
      type: "integer",
      required: false,
      min: 1,
      max: 86400,
    });
    expect(columns.find((c) => c.key === "level")).toEqual({ key: "level", type: "float", required: false, min: 0, max: 100 });
    expect(table("sets").indexes.some((i) => i.columns.some((c) => c === "duration_seconds" || c === "level"))).toBe(false);
  });

  it("already lets a set store load 0 and reps 0, the inert pair a cardio set carries", () => {
    expect(table("sets").columns.find((c) => c.key === "load_kg")).toMatchObject({ required: true, min: 0 });
    expect(table("sets").columns.find((c) => c.key === "reps")).toMatchObject({ required: true, min: 0 });
  });
});

describe("clip proxies (v22)", () => {
  const bucket = schema.buckets.find((b) => b.id === "set_video_proxies")!;
  const clips = schema.buckets.find((b) => b.id === "set_videos")!;

  it("point at a proxy with one nullable id, so every existing set is untouched", () => {
    expect(schema.version).toBeGreaterThanOrEqual(22);
    expect(table("sets").columns.find((c) => c.key === "video_proxy_id")).toEqual({
      key: "video_proxy_id",
      type: "string",
      // A proxy id is the clip id plus "_proxy", and Appwrite ids stop at 36.
      size: 36,
      required: false,
    });
    expect(table("sets").indexes.some((i) => i.columns.includes("video_proxy_id"))).toBe(false);
  });

  it("let no session create a file: only the worker's API key writes proxies", () => {
    expect(bucket.fileSecurity).toBe(true);
    expect(bucket.permissions).toEqual([]);
  });

  it("accept only mp4, up to the clip bucket's own ceiling, uncompressed", () => {
    expect(bucket.allowedFileExtensions).toEqual(["mp4"]);
    expect(bucket.maximumFileSizeBytes).toBe(clips.maximumFileSizeBytes);
    expect(bucket.compression).toBe("none");
  });

  it("stay unencrypted like the clips, because Appwrite skips encryption above 20MB", () => {
    expect(bucket.encryption).toBe(false);
    expect(bucket.maximumFileSizeBytes).toBeGreaterThan(20_000_000);
    expect(bucket.antivirus).toBe(false);
  });
});

describe("comment reactions (v23, F25)", () => {
  const reactions = () => table("comment_reactions");

  it("is a new table, so applying v23 rewrites no existing row", () => {
    expect(schema.version).toBeGreaterThanOrEqual(23);
    // Nothing on set_comments changed: reactions hang off it, not inside it.
    expect(columnKeys("set_comments")).toEqual([
      "set_id",
      "athlete_id",
      "author_id",
      "body",
      "parent_id",
      "created_at",
      "client_comment_id",
    ]);
  });

  it("carries the comment, the denormalised set and athlete, who reacted, which emoji, when, and a client id", () => {
    expect(columnKeys("comment_reactions")).toEqual([
      "comment_id",
      "set_id",
      "athlete_id",
      "author_id",
      "emoji",
      "created_at",
      "client_reaction_id",
    ]);
    for (const column of reactions().columns) expect(column.required, column.key).toBe(true);
  });

  it("sizes the emoji column for one of the six and not for a message", () => {
    const emoji = reactions().columns.find((c) => c.key === "emoji")!;
    expect(emoji).toMatchObject({ type: "string", size: REACTION_EMOJI_MAX });
    // Appwrite counts characters as code points; ❤️ is two of them.
    for (const e of REACTION_EMOJIS) expect([...e].length).toBeLessThanOrEqual(REACTION_EMOJI_MAX);
  });

  it("allows one reaction per person per message in the database itself", () => {
    expect(reactions().indexes).toContainEqual({
      key: "idx_comment_author",
      type: "unique",
      columns: ["comment_id", "author_id"],
    });
    expect(reactions().indexes.find((i) => i.key === "idx_client_reaction_id")).toMatchObject({ type: "unique" });
  });

  it("indexes the set, which is how every screen reads them alongside comments", () => {
    expect(reactions().indexes.some((i) => i.columns[0] === "set_id")).toBe(true);
  });

  it("is stamped per row and created by sessions, like comments", () => {
    expect(reactions().rowSecurity).toBe(true);
    expect(reactions().permissions).toEqual(table("set_comments").permissions);
    expect(USER_WRITABLE_TABLES).toContain("comment_reactions");
    expect(reactions().purpose).toMatch(/quiet/i);
  });
});

describe("thread reads (v24, F26)", () => {
  const reads = () => table("thread_reads");

  it("is a new table, so applying v24 rewrites no existing row", () => {
    expect(schema.version).toBeGreaterThanOrEqual(24);
    // Replies hang off comments as they are: nothing on set_comments changed.
    expect(columnKeys("set_comments")).toEqual([
      "set_id",
      "athlete_id",
      "author_id",
      "body",
      "parent_id",
      "created_at",
      "client_comment_id",
    ]);
  });

  it("carries the coach, the denormalised athlete, the set and a watermark, all required", () => {
    expect(columnKeys("thread_reads")).toEqual(["coach_id", "athlete_id", "set_id", "last_read_at"]);
    for (const column of reads().columns) expect(column.required, column.key).toBe(true);
    expect(reads().columns.find((c) => c.key === "last_read_at")).toMatchObject({ type: "datetime" });
  });

  it("allows one mark per coach per thread in the database itself", () => {
    expect(reads().indexes).toEqual([{ key: "idx_coach_set", type: "unique", columns: ["coach_id", "set_id"] }]);
  });

  it("is stamped per row and created by sessions, and says it is never a read receipt", () => {
    expect(reads().rowSecurity).toBe(true);
    expect(reads().permissions).toEqual(table("set_reviews").permissions);
    expect(USER_WRITABLE_TABLES).toContain("thread_reads");
    expect(reads().purpose).toMatch(/read receipt/i);
  });
});

describe("push subscriptions (v25, F27)", () => {
  const push = () => table("push_subscriptions");

  it("is v25, a new table appended after every earlier one, so applying it rewrites no existing row", () => {
    expect(schema.version).toBeGreaterThanOrEqual(25);
    const ids = schema.tables.map((t) => t.id);
    // Everything before it predates v25; only later versions come after.
    expect(ids.slice(ids.indexOf("push_subscriptions") + 1)).toEqual(["api_tokens", "api_requests", "sick_days", "consents", "access_codes", "health_holds", "early_access_requests", "email_prefs", "email_outbox"]);
  });

  it("carries the owner, the endpoint and its hash, both keys, a label, the two switches and two times", () => {
    expect(columnKeys("push_subscriptions")).toEqual([
      "user_id",
      "endpoint",
      "endpoint_hash",
      "p256dh",
      "auth",
      "label",
      "notify_clips",
      "notify_replies",
      "created_at",
      "last_success_at",
    ]);
  });

  it("is unique per endpoint, through its hash, and indexed by owner", () => {
    expect(push().indexes).toContainEqual({ key: "idx_endpoint_hash", type: "unique", columns: ["endpoint_hash"] });
    expect(push().indexes.some((i) => i.columns[0] === "user_id")).toBe(true);
    expect(push().columns.find((c) => c.key === "endpoint_hash")).toMatchObject({ type: "string", size: 64 });
  });

  it("defaults both switches on, so a device row that predates a switch still notifies", () => {
    for (const key of ["notify_clips", "notify_replies"]) {
      expect(push().columns.find((c) => c.key === key)).toMatchObject({ type: "boolean", required: false, default: true });
    }
  });

  it("is stamped per row and written by no session, the owner included", () => {
    expect(push().rowSecurity).toBe(true);
    expect(push().permissions).toEqual([]);
    expect(SERVER_ONLY_TABLES).toContain("push_subscriptions");
    expect(USER_WRITABLE_TABLES).not.toContain("push_subscriptions");
  });
});

describe("read API tokens and audit trail (v26, F29)", () => {
  const tokens = () => table("api_tokens");
  const requests = () => table("api_requests");

  it("is v26, two new tables appended after v25's, so applying it rewrites no existing row", () => {
    expect(schema.version).toBeGreaterThanOrEqual(26);
    const ids = schema.tables.map((t) => t.id);
    expect(ids.slice(ids.indexOf("api_tokens"), ids.indexOf("api_tokens") + 2)).toEqual(["api_tokens", "api_requests"]);
  });

  it("stores a token's hash and lifecycle, never the token", () => {
    expect(columnKeys("api_tokens")).toEqual([
      "owner_id",
      "token_hash",
      "label",
      "scope",
      "created_at",
      "expires_at",
      "last_used_at",
      "revoked_at",
    ]);
    expect(columnKeys("api_tokens").some((key) => /^(token|secret|plaintext)$/.test(key))).toBe(false);
    expect(tokens().columns.find((c) => c.key === "token_hash")).toMatchObject({ type: "string", size: 64, required: true });
    expect(tokens().columns.find((c) => c.key === "scope")).toMatchObject({ type: "string", required: true });
  });

  it("finds a token by its hash, uniquely, and a user's tokens by owner", () => {
    expect(tokens().indexes).toContainEqual({ key: "idx_token_hash", type: "unique", columns: ["token_hash"] });
    expect(tokens().indexes.some((i) => i.columns[0] === "owner_id")).toBe(true);
  });

  it("records who, which token, what and how it went, per call", () => {
    expect(columnKeys("api_requests")).toEqual(["token_id", "owner_id", "method", "path", "status", "at"]);
    expect(requests().columns.find((c) => c.key === "status")).toMatchObject({ type: "integer", min: 100, max: 599 });
    expect(requests().indexes.map((i) => i.columns[0]).sort()).toEqual(["owner_id", "token_id"]);
  });

  it("is server-only in every direction: no table-level grant, no session writes", () => {
    for (const t of [tokens(), requests()]) {
      expect(t.rowSecurity).toBe(true);
      expect(t.permissions).toEqual([]);
      expect(SERVER_ONLY_TABLES).toContain(t.id);
      expect(USER_WRITABLE_TABLES).not.toContain(t.id);
    }
  });
});

describe("sick days (v27, F31)", () => {
  const sick = () => table("sick_days");

  it("is v27, one new table appended after v26's, so applying it rewrites no existing row", () => {
    expect(schema.version).toBeGreaterThanOrEqual(27);
    const ids = schema.tables.map((t) => t.id);
    // Only later versions come after it.
    expect(ids.slice(ids.indexOf("sick_days") + 1)).toEqual(["consents", "access_codes", "health_holds", "early_access_requests", "email_prefs", "email_outbox"]);
  });

  it("carries the athlete, a run of days, an optional note, a time and an idempotency key", () => {
    expect(columnKeys("sick_days")).toEqual(["athlete_id", "starts_on", "ends_on", "note", "created_at", "client_sick_id"]);
    for (const key of ["athlete_id", "starts_on", "ends_on", "created_at", "client_sick_id"]) {
      expect(sick().columns.find((c) => c.key === key)?.required, key).toBe(true);
    }
    expect(sick().columns.find((c) => c.key === "note")).toMatchObject({ type: "string", size: 200, required: false });
  });

  it("holds days as YYYY-MM-DD strings, like measured_on, never as instants", () => {
    for (const key of ["starts_on", "ends_on"]) {
      expect(sick().columns.find((c) => c.key === key)).toMatchObject({ type: "string", size: 10 });
    }
    expect(table("bodyweight_entries").columns.find((c) => c.key === "measured_on")).toMatchObject({ type: "string", size: 10 });
  });

  it("is read by athlete, finishing day, and unique by its client id", () => {
    expect(sick().indexes).toContainEqual({ key: "idx_athlete_ends", type: "key", columns: ["athlete_id", "ends_on"], orders: ["asc", "desc"] });
    expect(sick().indexes).toContainEqual({ key: "idx_client_sick_id", type: "unique", columns: ["client_sick_id"] });
  });

  it("is stamped per row and created by sessions, like a weigh-in, and says it pauses nothing", () => {
    expect(sick().rowSecurity).toBe(true);
    expect(sick().permissions).toEqual(table("bodyweight_entries").permissions);
    expect(USER_WRITABLE_TABLES).toContain("sick_days");
    expect(SERVER_ONLY_TABLES).not.toContain("sick_days");
    expect(sick().purpose).toMatch(/pauses and moves nothing/i);
  });

  it("changes no table that was already there", () => {
    expect(columnKeys("push_subscriptions")).not.toContain("notify_sick");
    expect(columnKeys("sessions")).not.toContain("sick");
    expect(columnKeys("program_days").some((k) => /sick/.test(k))).toBe(false);
  });
});

describe("consents (v28, GDPR)", () => {
  const consents = () => table("consents");

  it("is v28, one new table appended after v27's, so applying it rewrites no existing row", () => {
    expect(schema.version).toBeGreaterThanOrEqual(28);
    const ids = schema.tables.map((t) => t.id);
    // Only v29 (access_codes), v30 (health_holds) and v32 (early_access_requests) come after it.
    expect(ids.slice(ids.indexOf("consents") + 1)).toEqual(["access_codes", "health_holds", "early_access_requests", "email_prefs", "email_outbox"]);
  });

  it("carries who, what, which wording, yes or no, which screen, and the server's time", () => {
    expect(columnKeys("consents")).toEqual(["user_id", "kind", "version", "granted", "source", "accepted_at"]);
    for (const column of consents().columns) expect(column.required, column.key).toBe(true);
    expect(consents().columns.find((c) => c.key === "granted")).toMatchObject({ type: "boolean", required: true });
    expect(consents().columns.find((c) => c.key === "accepted_at")).toMatchObject({ type: "datetime" });
  });

  it("refuses, in the database, a kind or a source the app does not know", () => {
    expect(consents().columns.find((c) => c.key === "kind")).toMatchObject({ type: "enum", elements: [...CONSENT_KINDS] });
    expect(consents().columns.find((c) => c.key === "source")).toMatchObject({ type: "enum", elements: [...CONSENT_SOURCES] });
  });

  it("is indexed by user, which is how every reader asks", () => {
    expect(consents().indexes).toEqual([{ key: "idx_user", type: "key", columns: ["user_id"] }]);
  });

  it("is stamped per row and written by no session, the owner included", () => {
    expect(consents().rowSecurity).toBe(true);
    expect(consents().permissions).toEqual([]);
    expect(SERVER_ONLY_TABLES).toContain("consents");
    expect(USER_WRITABLE_TABLES).not.toContain("consents");
    expect(consents().purpose).toMatch(/append-only/i);
  });

  it("collects no date of birth: 18+ is a tick, by decision", () => {
    for (const t of schema.tables) {
      expect(t.columns.some((c) => /birth|dob|age$/i.test(c.key)), t.id).toBe(false);
    }
  });
});


describe("health holds (v30, B1)", () => {
  const holds = () => table("health_holds");

  it("is the table v30 appended (v31 added sick days to its source enum), directly before v32's, so applying it rewrites no existing row", () => {
    expect(schema.version).toBeGreaterThanOrEqual(31);
    const ids = schema.tables.map((t) => t.id);
    expect(ids.at(ids.indexOf("health_holds") + 1)).toBe("early_access_requests");
  });

  it("names the three tables a hold can come from", () => {
    const column = holds().columns.find((c) => c.key === "source_table") as unknown as { elements: string[] };
    expect(column.elements).toEqual(["sets", "sessions", "sick_days"]);
  });

  it("is server-only with row security, like consents", () => {
    expect(holds().permissions).toEqual([]);
    expect(holds().rowSecurity).toBe(true);
    expect(SERVER_ONLY_TABLES).toContain("health_holds");
    expect(USER_WRITABLE_TABLES).not.toContain("health_holds" as never);
  });

  it("has exactly these columns", () => {
    expect(columnKeys("health_holds")).toEqual([
      "athlete_id",
      "source_table",
      "source_id",
      "notes",
      "video_file_id",
      "video_poster_id",
      "video_proxy_id",
      "held_at",
    ]);
    const required = holds().columns.filter((c) => c.required).map((c) => c.key);
    expect(required).toEqual(["athlete_id", "source_table", "source_id", "held_at"]);
  });

  it("indexes by athlete and by source, and the source index is not unique because a second hold may follow a first", () => {
    expect(holds().indexes).toEqual([
      { key: "idx_athlete", type: "key", columns: ["athlete_id"] },
      { key: "idx_source", type: "key", columns: ["source_table", "source_id"] },
    ]);
  });
});

describe("self-reported maxes (v33)", () => {
  const column = (key: string) => table("reference_maxes").columns.find((c) => c.key === key);

  it("is schema version 33 or later", () => {
    expect(schema.version).toBeGreaterThanOrEqual(33);
  });

  it("adds one optional enum column to reference_maxes, last, so applying it rewrites no existing row", () => {
    expect(columnKeys("reference_maxes").at(-1)).toBe("source");
    expect(column("source")).toMatchObject({ type: "enum", required: false });
    // No default and not required: a coach's write never carries it, and every
    // row written before it reads as null.
    expect(column("source")).not.toHaveProperty("default");
  });

  it("names the self-reported marker, and keeps `kind` exactly what it was", () => {
    const source = column("source");
    expect(source?.type === "enum" ? source.elements : []).toContain("self_reported");
    // An enum's elements cannot change without a manual column change, which
    // is why the marker is a column and not a third kind.
    const kind = column("kind");
    expect(kind?.type === "enum" ? kind.elements : []).toEqual(["tested", "training"]);
  });

  it("leaves the table's permissions alone: still server-only, with no table-level create", () => {
    expect(table("reference_maxes").permissions).toEqual([]);
    expect(table("reference_maxes").rowSecurity).toBe(true);
    expect(SERVER_ONLY_TABLES).toContain("reference_maxes");
  });
});

describe("email notifications (v34)", () => {
  const prefs = (key: string) => table("email_prefs").columns.find((c) => c.key === key);
  const outbox = (key: string) => table("email_outbox").columns.find((c) => c.key === key);
  const SWITCHES = [
    "email_on",
    "em_access_redeemed",
    "em_workout_completed",
    "em_clips_ready",
    "em_program_updated",
    "em_weekly_summary",
    "em_comment",
    "em_thread_reply",
  ];

  it("is schema version 34, two new tables appended last, so applying it rewrites no existing row", () => {
    expect(schema.version).toBe(34);
    const ids = schema.tables.map((t) => t.id);
    expect(ids.slice(-2)).toEqual(["email_prefs", "email_outbox"]);
    // Nothing else in the plan: every other table is exactly what v33 had.
    expect(ids.slice(0, -2)).not.toContain("email_prefs");
    expect(ids).toHaveLength(28);
  });

  it("is server-only: no table-level permission, row security on, and neither table user-writable", () => {
    for (const id of ["email_prefs", "email_outbox"]) {
      expect(table(id).permissions, id).toEqual([]);
      expect(table(id).rowSecurity, id).toBe(true);
      expect(SERVER_ONLY_TABLES, id).toContain(id);
      expect(USER_WRITABLE_TABLES, id).not.toContain(id);
    }
  });

  it("email_prefs: one row per user, every switch optional and defaulting on, so a missing row means all on", () => {
    expect(columnKeys("email_prefs")).toEqual(["user_id", ...SWITCHES, "updated_at", "updated_via"]);
    for (const key of SWITCHES) expect(prefs(key), key).toMatchObject({ type: "boolean", required: false, default: true });
    expect(prefs("user_id")).toMatchObject({ type: "string", size: 36, required: true });
    expect(prefs("updated_via")).toMatchObject({ type: "enum", elements: ["settings", "link", "admin"], required: false });
    expect(table("email_prefs").indexes).toEqual([{ key: "idx_user_id", type: "unique", columns: ["user_id"] }]);
  });

  it("email_outbox: ids and timings only, no address, name or text column", () => {
    expect(columnKeys("email_outbox")).toEqual([
      "kind",
      "recipient_id",
      "subject_id",
      "ref_id",
      "seq",
      "status",
      "due_at",
      "since",
      "cutoff",
      "attempts",
      "skip_reason",
      "claimed_at",
      "sent_at",
      "provider_id",
    ]);
    expect(columnKeys("email_outbox").join(" ")).not.toMatch(/mail|address|name|body|text|content|subject_line|note|comment/i);
    expect(outbox("kind")).toMatchObject({
      type: "enum",
      elements: ["access_redeemed", "welcome", "program_updated", "workout_completed", "weekly_summary", "clips_ready", "thread"],
    });
    expect(outbox("status")).toMatchObject({ type: "enum", elements: ["pending", "sending", "sent", "skipped", "failed"], required: true });
    expect(outbox("recipient_id")).toMatchObject({ type: "string", size: 36, required: true });
    expect(outbox("attempts")).toMatchObject({ type: "integer", required: false, default: 0, min: 0 });
    expect(outbox("skip_reason")).toMatchObject({ type: "string", size: 40, required: false });
  });

  it("email_outbox: indexes the flusher's scan, the producers' batch lookup and the per-recipient reads", () => {
    const indexes = table("email_outbox").indexes;
    expect(indexes.find((i) => i.key === "idx_status_due")?.columns).toEqual(["status", "due_at"]);
    expect(indexes.find((i) => i.key === "idx_batch")?.columns).toEqual(["kind", "subject_id", "recipient_id", "seq"]);
    expect(indexes.find((i) => i.key === "idx_recipient")?.columns).toEqual(["recipient_id"]);
  });
});
