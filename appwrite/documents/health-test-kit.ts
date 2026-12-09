import { stateFromRows } from "@/lib/legal/consent";
import { CURRENT_VERSIONS } from "@/lib/legal/versions";
import { circleTeamId } from "./circle";
import type { HealthFnPort } from "./health-gate-fn";
import type { HealthPruneStore } from "./health-prune";
import { FileCursorNotFound } from "./health-sync";
import {
  bodyweightPermissions,
  commentPermissions,
  consentPermissions,
  sessionPermissions,
  setPermissions,
  sickDayPermissions,
  videoPermissions,
} from "./policy";
import type { Row } from "./provenance";
import type { RowWriter } from "./row-writer";

/**
 * An in-memory Appwrite for the health-gate tests: rows with stamped
 * permissions, files with stamped permissions, consent rows, and the one
 * question the gate exists to answer, "what can this coach read?". Not a test
 * file, so vitest never runs it on its own.
 *
 * `canRead` is Appwrite's rule for a session, the same one
 * app/api/route-test-kit.ts applies: the user's own role, `users`, `any`, or
 * a team they belong to. A test that asks `coachSees` is asking what a coach
 * gets by going straight to Appwrite, UI or no UI.
 */

export type Perms = string[];
const perms = (row: Row): Perms => (Array.isArray(row.$permissions) ? (row.$permissions as Perms) : []);

export class HealthWorld {
  tables: Record<string, Row[]> = {};
  files = new Map<string, { bucketId: string; $id: string; $permissions: Perms; $updatedAt?: string }>();
  /** Team id -> member user ids. The circle is how a coach reads an athlete's rows. */
  teams: Record<string, string[]> = {};
  log: string[] = [];
  /** Make the next call to any of these methods throw once. */
  failNext = new Set<string>();
  /** How `filesPage` answers a cursor that names a file that is not there: Appwrite's behaviour is live-only, so both are covered. */
  missingCursor: "refuse" | "empty" | "not-found" = "refuse";
  /**
   * Runs just before a write, to stage a concurrent actor: keys are
   * "createRow:<table>", "updateRow:<table>", "deleteRow:<table>". Each runs
   * until it returns something other than false.
   */
  before = new Map<string, (rowId: string) => void | false>();
  private fire(op: string, table: string, rowId: string) {
    const key = `${op}:${table}`;
    const fn = this.before.get(key);
    // Stays registered until it returns something other than false.
    if (fn && fn(rowId) !== false) this.before.delete(key);
  }
  private tick = 0;

  constructor(public athleteId = "athlete_a", public coachId = "coach_c") {
    this.teams[circleTeamId(athleteId)] = [athleteId, coachId];
  }

  private rowsOf = (t: string) => (this.tables[t] ??= []);
  private maybeFail(what: string) {
    if (this.failNext.delete(what)) throw Object.assign(new Error(`${what} failed`), { code: 500 });
  }

  /* ---- reading as a user, the way Appwrite decides it ---- */
  canRead(stamp: Perms, userId: string): boolean {
    return stamp.some((p) => {
      const m = /^read\("(.*)"\)$/.exec(p);
      if (!m) return false;
      const role = m[1];
      if (role === "any" || role === "users" || role === `user:${userId}`) return true;
      const team = /^team:(.+)$/.exec(role);
      return Boolean(team && (this.teams[team[1]] ?? []).includes(userId));
    });
  }
  /** Rows of `table` this user can list, straight from Appwrite. */
  seenBy(userId: string, table: string): Row[] {
    return this.rowsOf(table).filter((r) => this.canRead(perms(r), userId)).map((r) => ({ ...r }));
  }
  coachSees = (table: string) => this.seenBy(this.coachId, table);
  fileReadableBy(bucketId: string, id: string, userId: string): boolean {
    const f = this.files.get(`${bucketId}/${id}`);
    return Boolean(f && this.canRead(f.$permissions, userId));
  }

  /* ---- seeding ---- */
  addSet(id: string, extra: Row = {}): Row {
    const row: Row = {
      $id: id, athlete_id: this.athleteId, session_id: "ses1", exercise_id: "squat", set_index: 0,
      load_kg: 100, reps: 5, notes: null, video_file_id: null, video_poster_id: null, video_proxy_id: null,
      $permissions: setPermissions({ athleteId: this.athleteId }), ...extra,
    };
    this.rowsOf("sets").push(row);
    return row;
  }
  addSession(id: string, extra: Row = {}): Row {
    const row: Row = { $id: id, athlete_id: this.athleteId, started_at: "2026-12-01T10:00:00.000Z", notes: null, $permissions: sessionPermissions({ athleteId: this.athleteId }), ...extra };
    this.rowsOf("sessions").push(row);
    return row;
  }
  addSickDay(id: string, extra: Row = {}): Row {
    const row: Row = {
      $id: id, athlete_id: this.athleteId, starts_on: "2026-12-01", ends_on: "2026-12-03", note: null,
      $permissions: sickDayPermissions({ athleteId: this.athleteId }), ...extra,
    };
    this.rowsOf("sick_days").push(row);
    return row;
  }
  /** A comment on one of the athlete's sets; by default the athlete's own reply (`authorId` the athlete). */
  addComment(id: string, extra: Row = {}): Row {
    const authorId = typeof extra.author_id === "string" ? extra.author_id : this.athleteId;
    const row: Row = {
      $id: id, set_id: "s1", athlete_id: this.athleteId, author_id: authorId, body: "Felt fine", created_at: "2026-12-01T10:00:00.000Z", $createdAt: "2026-12-02T00:00:00.000Z",
      $permissions: commentPermissions({ athleteId: this.athleteId, authorId }), ...extra,
    };
    this.rowsOf("set_comments").push(row);
    return row;
  }
  addWeighIn(day: string, kg = 90): Row {
    const row: Row = { $id: `${this.athleteId}_${day}`, athlete_id: this.athleteId, weight_kg: kg, measured_on: day, $createdAt: "2026-12-02T00:00:00.000Z", $permissions: bodyweightPermissions({ athleteId: this.athleteId }) };
    this.rowsOf("bodyweight_entries").push(row);
    return row;
  }
  addClip(id: string, withPosterAndProxy = true, owner = this.athleteId) {
    const stamp = videoPermissions({ athleteId: owner });
    this.files.set(`set_videos/${id}`, { bucketId: "set_videos", $id: id, $permissions: stamp });
    if (withPosterAndProxy) {
      this.files.set(`set_video_posters/${id}_poster`, { bucketId: "set_video_posters", $id: `${id}_poster`, $permissions: stamp });
      this.files.set(`set_video_proxies/${id}_proxy`, { bucketId: "set_video_proxies", $id: `${id}_proxy`, $permissions: stamp });
    }
  }
  /** Writes a consent row `ms` after the last one, as the route does. */
  consent(kind: "terms" | "privacy" | "age18" | "health", granted: boolean, version?: string): void {
    this.tick += 1000;
    this.rowsOf("consents").push({
      $id: `con${this.tick}`, user_id: this.athleteId, kind, version: version ?? CURRENT_VERSIONS[kind], granted, source: "settings",
      accepted_at: new Date(Date.UTC(2026, 11, 1, 0, 0, 0) + this.tick).toISOString(),
      $permissions: consentPermissions({ userId: this.athleteId }),
    });
  }
  /** A consent row dated `at` (ISO), for the hold limit's clock. */
  consentAt(kind: "terms" | "privacy" | "age18" | "health", granted: boolean, at: string, appwriteCreatedAt?: string): void {
    this.tick += 1000;
    this.rowsOf("consents").push({
      $id: `con${this.tick}`, user_id: this.athleteId, kind, version: CURRENT_VERSIONS[kind], granted, source: "settings", accepted_at: at,
      // Appwrite's own stamp on the consent row, which the app's `at` can disagree with by its host's clock skew (round-4 N5).
      ...(appwriteCreatedAt ? { $createdAt: appwriteCreatedAt } : {}),
      $permissions: consentPermissions({ userId: this.athleteId }),
    });
  }
  get(table: string, id: string): Row | undefined {
    return this.rowsOf(table).find((r) => r.$id === id);
  }

  /* ---- the write path the gate uses ---- */
  writer: RowWriter = {
    createRow: async ({ tableId, rowId, data, permissions }) => {
      this.maybeFail("createRow");
      this.fire("createRow", tableId, rowId);
      if (this.get(tableId, rowId)) throw Object.assign(new Error("exists"), { code: 409 });
      const row: Row = { ...data, $id: rowId, $permissions: permissions ?? [] };
      this.rowsOf(tableId).push(row);
      this.log.push(`create ${tableId}/${rowId}`);
      return { ...row, $id: rowId };
    },
    updateRow: async ({ tableId, rowId, data, permissions }) => {
      this.maybeFail("updateRow");
      this.fire("updateRow", tableId, rowId);
      const row = this.get(tableId, rowId);
      if (!row) throw Object.assign(new Error("not found"), { code: 404 });
      for (const [k, v] of Object.entries(data ?? {})) if (v !== undefined) row[k] = v;
      if (permissions) row.$permissions = permissions;
      this.log.push(`update ${tableId}/${rowId}`);
      return { ...row, $id: rowId };
    },
    deleteRow: async ({ tableId, rowId }) => {
      this.maybeFail("deleteRow");
      this.fire("deleteRow", tableId, rowId);
      this.tables[tableId] = this.rowsOf(tableId).filter((r) => r.$id !== rowId);
      this.log.push(`delete ${tableId}/${rowId}`);
      return {};
    },
  };
  deps = { writer: this.writer, databaseId: "sticksnboulders", newId: () => "id", now: () => new Date("2026-12-02T00:00:00.000Z") };

  private page(table: string, athleteId: string, after: string | null, limit: number, keep: (r: Row) => boolean): Row[] {
    let rows = this.rowsOf(table).filter((r) => r.athlete_id === athleteId).sort((a, b) => String(a.$id).localeCompare(String(b.$id)));
    if (after) {
      // The cursor is looked up in the table, not in the filtered result, as
      // Appwrite does; a row that is gone is refused, as Appwrite refuses it.
      const at = rows.findIndex((r) => r.$id === after);
      if (at < 0) throw Object.assign(new Error(`cursor ${after} not found`), { code: 400 });
      rows = rows.slice(at + 1);
    }
    return rows.filter(keep).slice(0, limit).map((r) => ({ ...r }));
  }
  private has = (r: Row, cols: readonly string[]) => cols.some((c) => typeof r[c] === "string" && (r[c] as string).trim() !== "");

  /** The sync's store, and the prune's. */
  store: HealthPruneStore = {
    deps: this.deps,
    consentState: async (athleteId) => stateFromRows(this.rowsOf("consents").filter((r) => r.user_id === athleteId)),
    bodyweightPage: async (a, after, n) => this.page("bodyweight_entries", a, after, n, () => true),
    setsPage: async (a, after, n) => this.page("sets", a, after, n, (r) => this.has(r, ["notes", "video_file_id", "video_poster_id", "video_proxy_id"])),
    sessionsPage: async (a, after, n) => this.page("sessions", a, after, n, (r) => this.has(r, ["notes"])),
    sickDaysPage: async (a, after, n) => this.page("sick_days", a, after, n, (r) => this.has(r, ["note"])),
    commentsPage: async (a, after, n) => this.page("set_comments", a, after, n, (r) => r.author_id === a),
    holdsPage: async (a, after, n) => this.page("health_holds", a, after, n, () => true),
    filesPage: async (bucketId, after, limit) => {
      let files = [...this.files.values()].filter((f) => f.bucketId === bucketId).sort((a, b) => a.$id.localeCompare(b.$id));
      if (after) {
        // As for rows: the cursor must be a file that is still there.
        const at = files.findIndex((f) => f.$id === after);
        if (at < 0) {
          if (this.missingCursor === "empty") return [];
          if (this.missingCursor === "not-found") throw new FileCursorNotFound(bucketId, after);
          throw Object.assign(new Error(`cursor ${after} not found`), { code: 400 });
        }
        files = files.slice(at + 1);
      }
      return files.slice(0, limit).map((f) => ({ $id: f.$id, $permissions: [...f.$permissions], $updatedAt: f.$updatedAt }));
    },
    getRow: async (t, id) => {
      const row = this.get(t, id);
      return row ? { ...row } : null;
    },
    getFilePermissions: async (bucketId, fileId) => {
      const f = this.files.get(`${bucketId}/${fileId}`);
      return f ? [...f.$permissions] : null;
    },
    setFilePermissions: async (bucketId, fileId, permissions) => {
      this.maybeFail("setFilePermissions");
      const f = this.files.get(`${bucketId}/${fileId}`);
      if (!f) return "missing";
      f.$permissions = permissions;
      return "ok";
    },
    deleteFile: async (bucketId, fileId) => {
      this.maybeFail("deleteFile");
      this.files.delete(`${bucketId}/${fileId}`);
      this.log.push(`delete file ${bucketId}/${fileId}`);
    },
  };

  /** The validate-row Function's port. */
  port: HealthFnPort = {
    deps: this.deps,
    getRow: this.store.getRow,
    setFilePermissions: this.store.setFilePermissions,
    getFilePermissions: this.store.getFilePermissions,
    listConsents: async (athleteId) => {
      this.maybeFail("listConsents");
      return this.rowsOf("consents").filter((r) => r.user_id === athleteId).map((r) => ({ ...r }));
    },
    listHolds: async (tableId, sourceId) =>
      this.rowsOf("health_holds").filter((r) => r.source_table === tableId && r.source_id === sourceId).map((r) => ({ ...r })),
    deleteFile: async (bucketId, fileId) => {
      this.files.delete(`${bucketId}/${fileId}`);
      this.log.push(`delete file ${bucketId}/${fileId}`);
    },
  };
}
