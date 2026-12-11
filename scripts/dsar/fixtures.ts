/**
 * A small world for the DSAR tests: one coach with two athletes, one athlete
 * nobody coaches, and a row in every table. Every stamp comes from the real
 * policy, so the CSV export's authorship check and the file ownership check
 * see what they would see on the instance.
 */
import { circleTeamId } from "../../appwrite/documents/circle";
import {
  accessCodePermissions,
  apiRequestPermissions,
  apiTokenPermissions,
  avatarPermissions,
  bodyweightPermissions,
  commentPermissions,
  consentPermissions,
  exercisePermissions,
  invitePermissions,
  linkPermissions,
  posterPermissions,
  profilePermissions,
  programPermissions,
  proxyPermissions,
  pushSubscriptionPermissions,
  reactionPermissions,
  referenceMaxPermissions,
  reviewPermissions,
  rollupPermissions,
  sessionPermissions,
  setPermissions,
  sickDayPermissions,
  threadReadPermissions,
  videoPermissions,
  healthHoldPermissions,
  emailOutboxPermissions,
  emailPrefsPermissions,
} from "../../appwrite/documents/policy";
import { FakeStore } from "./fake-store";

export const A = "athA";
export const B = "athB";
export const C = "coachC";
export const Z = "athZ";

const bytes = (text: string) => new TextEncoder().encode(text);

export function world(): FakeStore {
  const s = new FakeStore();
  s.addAccount(A, "Alex Athlete", "alex@private.test")
    .addAccount(B, "Bea Athlete", "bea@private.test")
    .addAccount(C, "Coach Cee", "cee@private.test")
    .addAccount(Z, "Zed Solo", "zed@private.test");

  for (const id of [A, B, C, Z]) s.addMember(circleTeamId(id), id, "athlete");
  s.addMember(circleTeamId(A), C, "coach").addMember(circleTeamId(B), C, "coach");

  for (const [id, name] of [[A, "Alex"], [B, "Bea"], [C, "Cee"], [Z, "Zed"]] as const) {
    s.addRow("profiles", {
      $id: id,
      $permissions: profilePermissions({ athleteId: id }),
      user_id: id,
      display_name: name,
      sex: "female",
      units: "kg",
      created_at: "2026-09-20T08:00:00.000Z",
      avatar_file_id: id === A ? "athA_abcd1234" : null,
    });
  }

  s.addRow("exercises", { $id: "exSquat", $permissions: exercisePermissions({ athleteId: "", isGlobal: true }), name: "Squat", normalised_name: "squat", is_global: true, owner_id: null, created_at: "2026-09-01T00:00:00.000Z" });
  s.addRow("exercises", { $id: "exA", $permissions: exercisePermissions({ athleteId: A, isGlobal: false }), name: "Alex Pause Bench", normalised_name: "alex pause bench", is_global: false, owner_id: A, created_at: "2026-10-01T00:00:00.000Z" });
  s.addRow("exercises", { $id: "exC", $permissions: exercisePermissions({ athleteId: C, isGlobal: false }), name: "Cee Tempo Squat", normalised_name: "cee tempo squat", is_global: false, owner_id: C, created_at: "2026-10-01T00:00:00.000Z" });

  const session = (id: string, athlete: string) =>
    s.addRow("sessions", { $id: id, $permissions: sessionPermissions({ athleteId: athlete }), athlete_id: athlete, started_at: "2026-10-02T07:00:00.000Z", finished_at: "2026-10-02T08:00:00.000Z", notes: "felt good", set_count: 1, tonnage_kg: 500, client_session_id: `c-${id}`, program_day_id: null, name: null });
  const set = (id: string, sessionId: string, athlete: string, extra: Record<string, unknown> = {}) =>
    s.addRow("sets", { $id: id, $permissions: setPermissions({ athleteId: athlete }), session_id: sessionId, athlete_id: athlete, exercise_id: "exSquat", set_index: 1, load_kg: 100, reps: 5, rpe: 8, is_warmup: false, failed: null, e1rm_kg: 116.7, logged_at: "2026-10-02T07:10:00.000Z", client_set_id: `c-${id}`, video_file_id: null, video_poster_id: null, video_proxy_id: null, notes: null, prescription_id: null, prescribed: null, duration_seconds: null, level: null, ...extra });

  session("sesA", A);
  set("setA1", "sesA", A, { video_file_id: "clipA1", video_poster_id: "clipA1_poster", video_proxy_id: "clipA1_proxy" });
  // Points at B's clip. A set row only claims a clip; the clip's stamp decides.
  set("setA2", "sesA", A, { exercise_id: "exA", video_file_id: "clipB1", set_index: 2 });
  session("sesB", B);
  set("setB1", "sesB", B, { video_file_id: "clipB1", exercise_id: "exC" });
  session("sesZ", Z);
  set("setZ1", "sesZ", Z);

  s.addRow("set_reviews", { $id: "revA", $permissions: reviewPermissions({ athleteId: A, coachId: C }), coach_id: C, athlete_id: A, set_id: "setA1", reviewed_at: "2026-10-03T00:00:00.000Z", client_review_id: "r-A", video_file_id: "clipA1" });
  s.addRow("set_reviews", { $id: "revB", $permissions: reviewPermissions({ athleteId: B, coachId: C }), coach_id: C, athlete_id: B, set_id: "setB1", reviewed_at: "2026-10-03T00:00:00.000Z", client_review_id: "r-B", video_file_id: "clipB1" });

  s.addRow("set_comments", { $id: "cmtCA", $permissions: commentPermissions({ athleteId: A, authorId: C }), set_id: "setA1", athlete_id: A, author_id: C, body: "Hips shot up at 100", parent_id: null, created_at: "2026-10-03T00:00:00.000Z", client_comment_id: "cc-1" });
  s.addRow("set_comments", { $id: "cmtAA", $permissions: commentPermissions({ athleteId: A, authorId: A }), set_id: "setA1", athlete_id: A, author_id: A, body: "Will fix", parent_id: "cmtCA", created_at: "2026-10-03T01:00:00.000Z", client_comment_id: "cc-2" });
  s.addRow("set_comments", { $id: "cmtCB", $permissions: commentPermissions({ athleteId: B, authorId: C }), set_id: "setB1", athlete_id: B, author_id: C, body: "Good depth", parent_id: null, created_at: "2026-10-03T00:00:00.000Z", client_comment_id: "cc-3" });
  s.addRow("set_comments", { $id: "cmtBB", $permissions: commentPermissions({ athleteId: B, authorId: B }), set_id: "setB1", athlete_id: B, author_id: B, body: "Thanks", parent_id: "cmtCB", created_at: "2026-10-03T01:00:00.000Z", client_comment_id: "cc-4" });

  s.addRow("comment_reactions", { $id: "rxA", $permissions: reactionPermissions({ athleteId: A, authorId: A }), comment_id: "cmtCA", set_id: "setA1", athlete_id: A, author_id: A, emoji: "👍", created_at: "2026-10-03T02:00:00.000Z", client_reaction_id: "rxA" });
  s.addRow("thread_reads", { $id: "trA", $permissions: threadReadPermissions({ coachId: C }), coach_id: C, athlete_id: A, set_id: "setA1", last_read_at: "2026-10-03T02:00:00.000Z" });
  s.addRow("bodyweight_entries", { $id: "bwA", $permissions: bodyweightPermissions({ athleteId: A }), athlete_id: A, weight_kg: 63.2, measured_on: "2026-10-02", recorded_at: "2026-10-02T07:00:00.000Z" });
  s.addRow("stats_rollups", { $id: "suA", $permissions: rollupPermissions({ athleteId: A }), athlete_id: A, exercise_id: "exSquat", week_start: "2026-09-28T00:00:00.000Z", set_count: 1, volume_reps: 5, tonnage_kg: 500, rebuilt_at: "2026-10-02T08:00:00.000Z" });
  s.addRow("reference_maxes", { $id: "rmA", $permissions: referenceMaxPermissions({ athleteId: A }), athlete_id: A, exercise_id: "exSquat", kind: "tested", value_kg: 120, effective_from: "2026-09-01T00:00:00.000Z", recorded_by: C, created_at: "2026-09-01T00:00:00.000Z" });
  s.addRow("reference_maxes", { $id: "rmB", $permissions: referenceMaxPermissions({ athleteId: B }), athlete_id: B, exercise_id: "exSquat", kind: "tested", value_kg: 90, effective_from: "2026-09-01T00:00:00.000Z", recorded_by: C, created_at: "2026-09-01T00:00:00.000Z" });

  // v33: the athlete's own unproven word, recorded by the athlete, so the coach-anonymise rule must leave it alone.
  s.addRow("reference_maxes", { $id: "rmA2", $permissions: referenceMaxPermissions({ athleteId: A }), athlete_id: A, exercise_id: "exBench", kind: "tested", source: "self_reported", value_kg: 100, effective_from: "2026-12-01T00:00:00.000Z", recorded_by: A, created_at: "2026-12-01T00:00:00.000Z" });

  const program = (id: string, athlete: string | null) => {
    const perms = programPermissions({ coachId: C, athleteId: athlete });
    s.addRow("programs", { $id: id, $permissions: perms, coach_id: C, athlete_id: athlete, name: `Block ${id}`, status: athlete ? "published" : "draft", start_on: athlete ? "2026-10-05" : null, notes: `Coach note on ${id}`, template_id: null, created_at: "2026-10-01T00:00:00.000Z", updated_at: "2026-10-01T00:00:00.000Z" });
    s.addRow("program_blocks", { $id: `${id}-blk`, $permissions: perms, program_id: id, coach_id: C, athlete_id: athlete, position: 0, name: "Volume", notes: `Block note on ${id}` });
    s.addRow("program_weeks", { $id: `${id}-wk`, $permissions: perms, program_id: id, block_id: `${id}-blk`, coach_id: C, athlete_id: athlete, position: 0, label: "W1", status: "published", notes: `Week note on ${id}` });
    s.addRow("program_days", { $id: `${id}-day`, $permissions: perms, program_id: id, block_id: `${id}-blk`, week_id: `${id}-wk`, coach_id: C, athlete_id: athlete, position: 0, label: "Day 1", scheduled_on: athlete ? "2026-10-06" : null, notes: `Day note on ${id}` });
    s.addRow("prescriptions", { $id: `${id}-rx`, $permissions: perms, program_id: id, week_id: `${id}-wk`, day_id: `${id}-day`, coach_id: C, athlete_id: athlete, exercise_id: "exC", position: 0, set_count: 3, reps: 5, load: "75%", notes: `Line note on ${id}`, updated_at: "2026-10-01T00:00:00.000Z" });
  };
  program("prgA", A);
  program("prgB", B);
  program("prgT", null);

  s.addRow("invite_codes", { $id: "CODE1234", $permissions: invitePermissions({ coachId: C }), coach_id: C, created_at: "2026-09-25T00:00:00.000Z" });
  // Early-access codes (v29). Joey's record of who he let in: one claimed by each
  // athlete under the coach, one live and unclaimed for the coach, and one with
  // no coach claimed by the athlete nobody coaches. No permissions on any.
  const accessCode = (id: string, extra: Record<string, unknown>) =>
    s.addRow("access_codes", { $id: id, $permissions: accessCodePermissions(), created_at: "2026-09-20T00:00:00.000Z", expires_at: "2026-10-04T00:00:00.000Z", status: "active", uses: 0, ...extra });
  accessCode("EA-4F7K2X9M", { coach_id: C, label: "Alex", uses: 1, claimed_by: A, claimed_at: "2026-09-21T00:00:00.000Z" });
  accessCode("EA-8HJQ3W2N", { coach_id: C, label: "Bea", uses: 1, claimed_by: B, claimed_at: "2026-09-22T00:00:00.000Z" });
  accessCode("EA-PQRSTVWX", { coach_id: C, label: "Next friend", expires_at: "2099-01-01T00:00:00.000Z" });
  accessCode("EA-23456789", { label: "Zed", uses: 1, claimed_by: Z, claimed_at: "2026-09-23T00:00:00.000Z" });
  s.addRow("coach_athlete_links", { $id: "lnkA", $permissions: linkPermissions({ coachId: C, athleteId: A }), coach_id: C, athlete_id: A, status: "active", linked_at: "2026-09-26T00:00:00.000Z", revoked_at: null, suggestions_mode: "direct" });
  s.addRow("coach_athlete_links", { $id: "lnkB", $permissions: linkPermissions({ coachId: C, athleteId: B }), coach_id: C, athlete_id: B, status: "active", linked_at: "2026-09-26T00:00:00.000Z", revoked_at: null, suggestions_mode: "direct" });
  s.addRow("push_subscriptions", { $id: "pushA", $permissions: pushSubscriptionPermissions({ userId: A }), user_id: A, endpoint: "https://fcm.googleapis.com/fcm/send/SECRETENDPOINT", endpoint_hash: "e".repeat(64), p256dh: "P256DHSECRET", auth: "AUTHSECRET", label: "iPhone", notify_clips: true, notify_replies: true, created_at: "2026-10-01T00:00:00.000Z", last_success_at: null });
  s.addRow("api_tokens", { $id: "tokA", $permissions: apiTokenPermissions({ ownerId: A }), owner_id: A, token_hash: "f".repeat(64), label: "laptop", scope: "read", created_at: "2026-10-01T00:00:00.000Z", expires_at: "2027-01-01T00:00:00.000Z", last_used_at: null, revoked_at: null });
  s.addRow("api_requests", { $id: "reqA", $permissions: apiRequestPermissions({ ownerId: A }), token_id: "tokA", owner_id: A, method: "GET", path: "/api/v1/me", status: 200, at: "2026-10-02T00:00:00.000Z" });
  s.addRow("sick_days", { $id: "sickA", $permissions: sickDayPermissions({ athleteId: A }), athlete_id: A, starts_on: "2026-10-10", ends_on: "2026-10-12", note: "Flu", created_at: "2026-10-10T00:00:00.000Z", client_sick_id: "sick-1" });
  // v30: a note held back from the coach while A does not hold the health consent.
  s.addRow("health_holds", { $id: "setA2", $permissions: healthHoldPermissions({ athleteId: A }), athlete_id: A, source_table: "sets", source_id: "setA2", notes: "Left knee twinged on the third rep", held_at: "2026-11-30T00:00:00.000Z" });
  // v34: A's email switches, and two planned emails: one TO A (their weekly summary)
  // and one TO the coach about A's session (the coach's row, not A's).
  s.addRow("email_prefs", { $id: A, $permissions: emailPrefsPermissions({ userId: A }), user_id: A, email_on: true, em_weekly_summary: false, updated_at: "2026-12-11T00:00:00.000Z", updated_via: "settings" });
  s.addRow("email_outbox", { $id: "eo_a_weekly", $permissions: emailOutboxPermissions(), kind: "weekly_summary", recipient_id: A, subject_id: "2026-12-07", seq: 1, status: "sent", due_at: "2026-12-13T18:00:00.000Z", attempts: 1, sent_at: "2026-12-13T18:00:05.000Z", provider_id: "re_123" });
  s.addRow("email_outbox", { $id: "eo_c_workout", $permissions: emailOutboxPermissions(), kind: "workout_completed", recipient_id: C, subject_id: "sessA1", seq: 1, status: "pending", due_at: "2026-12-12T18:00:00.000Z", attempts: 0 });
  s.addRow("consents", { $id: "conA", $permissions: consentPermissions({ userId: A }), user_id: A, kind: "terms", version: "2026-11-28", granted: true, source: "welcome", accepted_at: "2026-11-28T00:00:00.000Z" });

  s.addFile({ $id: "clipA1", bucketId: "set_videos", $permissions: videoPermissions({ athleteId: A }), name: "squat.mov", mimeType: "video/quicktime" }, bytes("clip A1 bytes"));
  s.addFile({ $id: "clipA1_poster", bucketId: "set_video_posters", $permissions: posterPermissions({ athleteId: A }), name: "poster.webp", mimeType: "image/webp" }, bytes("poster"));
  s.addFile({ $id: "clipA1_proxy", bucketId: "set_video_proxies", $permissions: proxyPermissions({ athleteId: A }), name: "proxy.mp4", mimeType: "video/mp4" }, bytes("proxy bytes"));
  // Detached from its set: found only by its stamp.
  s.addFile({ $id: "clipA2", bucketId: "set_videos", $permissions: videoPermissions({ athleteId: A }), name: "old.mp4", mimeType: "video/mp4" }, bytes("detached clip"));
  s.addFile({ $id: "clipB1", bucketId: "set_videos", $permissions: videoPermissions({ athleteId: B }), name: "b.mp4", mimeType: "video/mp4" }, bytes("B's clip"));
  s.addFile({ $id: "athA_abcd1234", bucketId: "avatars", $permissions: avatarPermissions({ userId: A }), name: "me.webp", mimeType: "image/webp" }, bytes("face"));
  s.addFile({ $id: "coachC_abcd1234", bucketId: "avatars", $permissions: avatarPermissions({ userId: C }), name: "c.webp", mimeType: "image/webp" }, bytes("coach face"));
  return s;
}

/** Every row and file left on the instance that names `userId` in a column or a permission. */
export function mentions(store: FakeStore, userId: string): string[] {
  const grants = (permissions: unknown) =>
    Array.isArray(permissions) &&
    permissions.some((p) => String(p).includes(`"user:${userId}"`) || String(p).includes(`"team:${circleTeamId(userId)}`));
  const found: string[] = [];
  for (const [tableId, rows] of store.rows) {
    for (const row of rows.values()) {
      const named = Object.entries(row).some(([key, value]) => !key.startsWith("$") && value === userId);
      if (named || grants(row.$permissions)) found.push(`${tableId}/${row.$id}`);
    }
  }
  for (const [bucketId, files] of store.files) {
    for (const file of files.values()) if (grants(file.meta.$permissions)) found.push(`${bucketId}/${file.meta.$id}`);
  }
  return found.sort();
}
