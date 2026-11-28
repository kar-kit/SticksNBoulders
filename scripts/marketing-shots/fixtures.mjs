/**
 * Invented data for the marketing screenshots.
 *
 * Every name, id, number and clip here is made up. Nobody on this list exists,
 * every address is @example.com, and no row was read from a real account. The
 * numbers are kept plausible for raw powerlifters of the stated bodyweight and
 * consistent with each other: a set's stored e1RM follows from its load, reps
 * and RPE; a reference max sits near what the athlete's work implies; a
 * session's sets add up to the rollup the Roster shows.
 *
 * "Now" is a fixed instant (Thursday 26 Nov 2026), set by capture.mjs, so
 * "this week", "Week 3 of 8" and "9 days ago" mean the same thing every time
 * the script runs.
 */

export const DAY = 86_400_000;
/** Monday 23 Nov 2026, 00:00 UTC (London is on GMT in late November). */
export const MON = Date.UTC(2026, 10, 23);

const iso = (ms) => new Date(ms).toISOString();
const dayStr = (ms) => iso(ms).slice(0, 10);
/** An instant: week offset (0 = this week), weekday (0 = Monday), "HH:MM" UTC. */
export const at = (week, weekday, hhmm = "00:00") => {
  const [h, m] = hhmm.split(":").map(Number);
  return MON + (week * 7 + weekday) * DAY + (h * 60 + m) * 60_000;
};

const user = (id) => `update("user:${id}")`;
const readUsers = `read("users")`;

export const COACH = { id: "u_coach_dana", name: "Dana Whitfield", email: "dana.whitfield@example.com" };

export const ATHLETES = [
  { id: "u_ath_aiden", key: "aiden", name: "Aiden R.", email: "aiden.r@example.com", sex: "male", bw: [82.1, 82.9], max: { squat: 195, bench: 128, deadlift: 230 } },
  { id: "u_ath_priya", key: "priya", name: "Priya S.", email: "priya.s@example.com", sex: "female", bw: [63.9, 63.0], max: { squat: 142, bench: 80, deadlift: 168 } },
  { id: "u_ath_tomas", key: "tomas", name: "Tomas K.", email: "tomas.k@example.com", sex: "male", bw: [106.2, 104.6], max: { squat: 230, bench: 162, deadlift: 262 } },
  { id: "u_ath_leah", key: "leah", name: "Leah M.", email: "leah.m@example.com", sex: "female", bw: [70.3, 71.2], max: { squat: 152, bench: 86, deadlift: 178 } },
  { id: "u_ath_marcus", key: "marcus", name: "Marcus D.", email: "marcus.d@example.com", sex: "male", bw: [116.9, 118.5], max: { squat: 226, bench: 172, deadlift: 272 } },
  { id: "u_ath_sofia", key: "sofia", name: "Sofia B.", email: "sofia.b@example.com", sex: "female", bw: [56.8, 56.4], max: { squat: 140, bench: 77, deadlift: 162 } },
];
const A = Object.fromEntries(ATHLETES.map((a) => [a.key, a]));

/* ---------------------------------------------------------------- exercises */

export const EX = {
  squat: { id: "ex_squat", name: "Squat" },
  bench: { id: "ex_bench", name: "Bench Press" },
  deadlift: { id: "ex_deadlift", name: "Deadlift" },
  pausesq: { id: "ex_pause_squat", name: "Pause Squat" },
  cgbench: { id: "ex_cg_bench", name: "Close Grip Bench Press" },
  rdl: { id: "ex_rdl", name: "Romanian Deadlift" },
  frontsq: { id: "ex_front_squat", name: "Front Squat" },
  legpress: { id: "ex_leg_press", name: "Leg Press" },
  row: { id: "ex_bb_row", name: "Barbell Row" },
  pullup: { id: "ex_pull_up", name: "Pull-Up", bodyweight: true },
  ohp: { id: "ex_ohp", name: "Overhead Press" },
};

const exerciseRows = () =>
  Object.values(EX).map((e) => ({
    $id: e.id,
    name: e.name,
    normalised_name: e.name.toLowerCase(),
    is_global: true,
    is_bodyweight: e.bodyweight === true,
    kind: "strength",
    created_at: iso(at(-12, 0, "09:00")),
    $permissions: [readUsers, `update("team:library")`],
  }));

/* ------------------------------------------------------------ e1RM and sets */

/** RPE-adjusted Epley: what the stored e1RM of an invented set is. */
const e1rm = (load, reps, rpe) => Math.round(load * (1 + (reps + (10 - (rpe ?? 10))) / 30) * 10) / 10;
const round25 = (kg) => Math.round(kg / 2.5) * 2.5;

/* ----------------------------------------------------------------- programs */

/**
 * Each athlete has one published block. `days` are weekday offsets (0 = Mon).
 * `done` is how many of the days before today they trained, matching what the
 * Roster should say; `started` is the Monday offset of week 1.
 */
const PLANS = {
  aiden: { name: "Volume block 2", startW: -2, weeks: 8, days: [0, 2, 3, 5] },
  priya: { name: "Strength block", startW: -3, weeks: 6, days: [0, 1, 3, 5] },
  tomas: { name: "Peak prep", startW: -1, weeks: 6, days: [0, 1, 2, 4] },
  leah: { name: "Volume block 1", startW: -2, weeks: 8, days: [0, 2, 4, 5] },
  marcus: { name: "Intensity block", startW: -4, weeks: 8, days: [0, 2, 4] },
  sofia: { name: "Base block", startW: 0, weeks: 4, days: [0, 1, 2, 4] },
};

/** Sessions finished this week, by athlete: weekday offsets. Matches the Roster story. */
const TRAINED = {
  aiden: [0, 2],
  priya: [0, 1],
  tomas: [0, 1, 2],
  leah: [0],
  marcus: [0, 2],
  sofia: [0, 1, 2],
};
/** Working sets per finished session, so the Roster's "sets this week" is the sum. */
const SETS_PER = { aiden: 11, priya: 12, tomas: 13, leah: 12, marcus: 11, sofia: 11 };

const DAY_LABELS = {
  aiden: ["Squat, heavy", "Bench, heavy", "Deadlift + squat", "Bench, volume"],
};

/**
 * Aiden's template, one entry per prescribed day. Loads are written the way
 * a coach types them: `@8`, `75%`, `70%`, a fixed number, or free text.
 */
const AIDEN_DAYS = [
  [
    { ex: "squat", sets: 1, reps: 3, load: "@8", kind: "rpe", note: "Top set, then back off.", video: true, backoff: "3 x 90%" },
    { ex: "pausesq", sets: 3, reps: 4, load: "65%", kind: "percent", pause: 2, ref: "squat" },
    { ex: "rdl", sets: 3, reps: 8, load: "100", kind: "fixed" },
    { ex: "legpress", sets: 3, reps: 12, load: "RPE 8 or less", kind: "freeform" },
  ],
  [
    { ex: "bench", sets: 1, reps: 3, load: "@8", kind: "rpe", video: true },
    { ex: "bench", sets: 4, reps: 5, load: "75%", kind: "percent" },
    { ex: "cgbench", sets: 3, reps: 8, load: "65%", kind: "percent", ref: "bench" },
    { ex: "row", sets: 4, reps: 8, load: "@8", kind: "rpe" },
  ],
  [
    { ex: "deadlift", sets: 1, reps: 3, load: "@8", kind: "rpe", warm: 3, video: true },
    { ex: "deadlift", sets: 3, reps: 4, load: "75%", kind: "percent" },
    { ex: "squat", sets: 3, reps: 6, load: "70%", kind: "percent" },
    { ex: "pullup", sets: 3, reps: 8, load: "Bodyweight", kind: "freeform" },
  ],
  [
    { ex: "bench", sets: 4, reps: 6, load: "70%", kind: "percent" },
    { ex: "ohp", sets: 3, reps: 8, load: "@7.5", kind: "rpe" },
    { ex: "cgbench", sets: 3, reps: 10, load: "60%", kind: "percent", ref: "bench" },
    { ex: "row", sets: 3, reps: 10, load: "@8", kind: "rpe" },
  ],
];

const DEFAULT_LABELS = ["Day 1", "Day 2", "Day 3", "Day 4"];

/* ------------------------------------------------------------------ builder */

/**
 * @param scenario "roster" | "review" | "today" | "log" | "editor": what the
 *   capture needs. Only differences are the athlete's own live session and
 *   which clips exist.
 */
export function buildDb() {
  const db = {};
  const put = (table, row) => (db[table] ??= []).push(row);
  const COACH_ID = COACH.id;

  // exercises
  db.exercises = exerciseRows();

  // profiles + links
  put("profiles", {
    $id: COACH_ID, user_id: COACH_ID, display_name: COACH.name, sex: "female", units: "kg",
    created_at: iso(at(-14, 1, "10:00")), avatar_file_id: null, $permissions: [readUsers, user(COACH_ID)],
  });
  for (const a of ATHLETES) {
    put("profiles", {
      $id: a.id, user_id: a.id, display_name: a.name, sex: a.sex, units: "kg",
      created_at: iso(at(-10, 2, "18:00")), avatar_file_id: null, $permissions: [readUsers, user(a.id)],
    });
    put("coach_athlete_links", {
      $id: `lnk_${a.key}`, coach_id: COACH_ID, athlete_id: a.id, status: "active",
      linked_at: iso(at(-9, 3, "12:00")), suggestions_mode: "direct", $permissions: [`read("user:${a.id}")`, `read("user:${COACH_ID}")`],
    });
  }

  // bodyweight: daily-ish for 21 days, a gentle drift from bw[0] to bw[1]
  const bwDays = { aiden: 0, priya: 0, tomas: 0, leah: 5, marcus: 1, sofia: 0 };
  for (const a of ATHLETES) {
    const last = 3 - bwDays[a.key]; // weekday offset of the last weigh-in (Thu = 3)
    const lastMs = at(0, 3) - bwDays[a.key] * DAY;
    for (let back = 0; back < 20; back += 1) {
      const ms = lastMs - back * DAY;
      if (back % 3 === 2) continue; // not every day
      const t = 1 - back / 20; // 0 old .. 1 new
      const wobble = Math.sin(back * 1.7 + a.bw[0]) * 0.25;
      const kg = Math.round((a.bw[0] + (a.bw[1] - a.bw[0]) * t + wobble) * 10) / 10;
      put("bodyweight_entries", {
        $id: `bw_${a.key}_${dayStr(ms).replaceAll("-", "")}`, athlete_id: a.id, weight_kg: kg,
        measured_on: dayStr(ms), recorded_at: iso(ms + 7 * 3_600_000), $permissions: [user(a.id), `read("team:circle_${a.id}")`],
      });
    }
    void last;
  }

  // programs: published block for each athlete, weeks and days. Aiden's days
  // also get prescription lines and the references they price off.
  const maxFor = (a, lift) => a.max[lift];
  for (const a of ATHLETES) {
    const plan = PLANS[a.key];
    const pid = `prog_${a.key}`;
    const circle = `read("team:circle_${a.id}")`;
    const perms = [`read("user:${COACH_ID}")`, circle];
    put("programs", {
      $id: pid, coach_id: COACH_ID, athlete_id: a.id, name: plan.name, status: "published",
      start_on: dayStr(at(plan.startW, 0)), notes: null, template_id: null,
      created_at: iso(at(plan.startW - 1, 4, "15:00")), updated_at: iso(at(-1, 4, "15:00") + ATHLETES.indexOf(a) * 60_000), $permissions: perms,
    });
    put("program_blocks", { $id: `blk_${a.key}`, program_id: pid, coach_id: COACH_ID, athlete_id: a.id, position: 0, name: plan.name, notes: null, $permissions: perms });
    for (let w = 0; w < plan.weeks; w += 1) {
      const wid = `wk_${a.key}_${w}`;
      put("program_weeks", {
        $id: wid, program_id: pid, block_id: `blk_${a.key}`, coach_id: COACH_ID, athlete_id: a.id,
        position: w, label: w === plan.weeks - 1 && plan.weeks >= 6 ? `Week ${w + 1} (deload)` : `Week ${w + 1}`,
        status: "published", notes: null, $permissions: perms,
      });
      plan.days.forEach((wd, k) => {
        const did = `day_${a.key}_${w}_${k}`;
        const label = a.key === "aiden" ? DAY_LABELS.aiden[k] : DEFAULT_LABELS[k];
        const scheduled = dayStr(at(plan.startW + w, wd));
        put("program_days", {
          $id: did, program_id: pid, block_id: `blk_${a.key}`, week_id: wid, coach_id: COACH_ID, athlete_id: a.id,
          position: k, label, scheduled_on: scheduled, notes: a.key === "aiden" && k === 2 ? "Keep the top set honest: stop at RPE 8, not past it. Film it." : null, $permissions: perms,
        });
        if (a.key !== "aiden") return;
        // Aiden's lines. The block builds 2.5% a week on the backoffs.
        const wk = w;
        AIDEN_DAYS[k].forEach((line, p) => {
          const pct = line.kind === "percent" ? parseFloat(line.load) : null;
          const load = pct !== null ? `${Math.min(pct + wk * 2.5, 92.5)}%` : line.load;
          put("prescriptions", {
            $id: `rx_${a.key}_${w}_${k}_${p}`, program_id: pid, week_id: wid, day_id: did, coach_id: COACH_ID, athlete_id: a.id,
            exercise_id: EX[line.ex].id, position: p, set_count: line.sets, reps: line.reps, rep_max: null,
            load, load_kind: line.kind, rest_seconds: line.ex === "squat" || line.ex === "deadlift" || line.ex === "bench" ? 180 : 120,
            notes: line.note ?? null, backoff: line.backoff ?? null, video_required: line.video === true,
            reference_exercise_id: line.ref ? EX[line.ref].id : null, warmup_sets: line.warm ?? null,
            pause_seconds: line.pause ?? null, updated_at: iso(at(-1, 4, "15:00")), $permissions: perms,
          });
        });
      });
    }
    // Reference maxes: training maxes a touch under the tested ones.
    for (const lift of ["squat", "bench", "deadlift"]) {
      const m = maxFor(a, lift);
      put("reference_maxes", {
        $id: `rm_${a.key}_${lift}_t`, athlete_id: a.id, exercise_id: EX[lift].id, kind: "tested", value_kg: m,
        effective_from: iso(at(-8, 5, "11:00")), recorded_by: COACH_ID, created_at: iso(at(-8, 5, "11:00")), $permissions: perms,
      });
      put("reference_maxes", {
        $id: `rm_${a.key}_${lift}_tr`, athlete_id: a.id, exercise_id: EX[lift].id, kind: "training", value_kg: Math.round((m * 0.97) / 2.5) * 2.5,
        effective_from: iso(at(plan.startW, 0, "08:00")), recorded_by: COACH_ID, created_at: iso(at(plan.startW, 0, "08:00")), $permissions: perms,
      });
    }
  }

  // sessions this week for everyone (finished), and the sets the Roster reads.
  const sessionStart = (a, weekday) => at(0, weekday, a.key === "tomas" ? "06:45" : "17:10");
  for (const a of ATHLETES) {
    const plan = PLANS[a.key];
    for (const wd of TRAINED[a.key]) {
      const k = plan.days.indexOf(wd);
      const start = sessionStart(a, wd);
      const finished = start + 78 * 60_000;
      put("sessions", {
        $id: `cs-${a.key}-w0-${wd}`, athlete_id: a.id, started_at: iso(start), finished_at: iso(finished),
        notes: null, set_count: SETS_PER[a.key], tonnage_kg: 0, client_session_id: `cs-${a.key}-w0-${wd}`,
        program_day_id: `day_${a.key}_${-plan.startW}_${k}`, name: null, $permissions: [user(a.id), `read("team:circle_${a.id}")`],
      });
    }
    // rollups: split the week's working sets across the three lifts.
    const total = SETS_PER[a.key] * TRAINED[a.key].length;
    const split = [Math.round(total * 0.42), Math.round(total * 0.33)];
    split.push(total - split[0] - split[1]);
    ["squat", "bench", "deadlift"].forEach((lift, i) => {
      put("stats_rollups", {
        $id: `ru_${a.key}_${lift}_w0`, athlete_id: a.id, exercise_id: EX[lift].id, week_start: iso(MON),
        set_count: split[i], volume_reps: split[i] * 5, tonnage_kg: Math.round(split[i] * 5 * a.max[lift] * 0.7),
        best_e1rm_kg: Math.round(a.max[lift] * 0.97), best_single_kg: null, best_single_reps: null, best_reps: 5,
        best_reps_load_kg: round25(a.max[lift] * 0.72), rebuilt_at: iso(at(0, 3, "08:00")),
        $permissions: [user(a.id), `read("team:circle_${a.id}")`],
      });
    });
  }

  /* ------------------------------------------------------------- clip sets */
  // The waiting clips. Newest last (the queue sorts oldest first).
  const CLIPS = [
    { id: "set_c1", a: "aiden", ex: "squat", wd: 0, hhmm: "17:46", load: 170, reps: 3, rpe: 8.5, idx: 1, notes: "Felt tight out of the hole, but the depth was there.", presc: "1 x 3 @8", rx: "rx_aiden_2_0_0" },
    { id: "set_c2", a: "priya", ex: "squat", wd: 1, hhmm: "18:20", load: 120, reps: 4, rpe: 8, idx: 2, notes: null, presc: "3 x 4 @ 85%" },
    { id: "set_c3", a: "marcus", ex: "deadlift", wd: 2, hhmm: "17:58", load: 250, reps: 2, rpe: 9.5, idx: 1, notes: "Grinder. Grip went before the back did.", presc: "1 x 2 @9", rx: "rx_marcus_dl" },
    { id: "set_c4", a: "aiden", ex: "bench", wd: 2, hhmm: "18:09", load: 112.5, reps: 5, rpe: 8, idx: 1, notes: null, presc: "4 x 5 @ 80%" },
  ];
  for (const c of CLIPS) {
    const ath = A[c.a];
    const sid = `cs-${c.a}-w0-${c.wd}`;
    const loggedAt = at(0, c.wd, c.hhmm);
    const fileId = `clip_${c.id.slice(4)}`;
    put("sets", {
      $id: c.id, session_id: sid, athlete_id: ath.id, exercise_id: EX[c.ex].id, set_index: c.idx, load_kg: c.load, reps: c.reps,
      rpe: c.rpe, is_warmup: false, failed: false, e1rm_kg: e1rm(c.load, c.reps, c.rpe), logged_at: iso(loggedAt), client_set_id: c.id,
      video_file_id: fileId, video_poster_id: `${fileId}_poster`, video_proxy_id: null, notes: c.notes, prescription_id: c.rx ?? null,
      prescribed: c.presc, $permissions: [user(ath.id), `read("team:circle_${ath.id}")`],
    });
    // Last week's work on the same lift, so "last sets" and the e1RM comparison have a past to refer to.
    const prevSid = `cs-${c.a}-wm1-${c.wd}`;
    if (!db.sessions.some((x) => x.$id === prevSid)) {
      const ps = at(-1, c.wd, "17:15");
      put("sessions", {
        $id: prevSid, athlete_id: ath.id, started_at: iso(ps), finished_at: iso(ps + 80 * 60_000), notes: null, set_count: 4, tonnage_kg: 0,
        client_session_id: prevSid, program_day_id: null, name: null, $permissions: [user(ath.id), `read("team:circle_${ath.id}")`],
      });
    }
    [[0.86, c.reps + 2, 7.5], [0.9, c.reps + 1, 8], [0.92, c.reps, 8.5]].forEach(([f, r, rp], i) => {
      const l = round25(c.load * f);
      put("sets", {
        $id: `${c.id}_prev${i}`, session_id: prevSid, athlete_id: ath.id, exercise_id: EX[c.ex].id, set_index: i + 1, load_kg: l, reps: r,
        rpe: rp, is_warmup: false, failed: false, e1rm_kg: e1rm(l, r, rp), logged_at: iso(at(-1, c.wd, "17:30") + i * 4 * 60_000),
        client_set_id: `${c.id}_prev${i}`, video_file_id: null, video_poster_id: null, notes: null, prescription_id: null, prescribed: null,
        $permissions: [user(ath.id), `read("team:circle_${ath.id}")`],
      });
    });
    // The rest of that exercise's working sets, so "set 1 of 4" and the "last 4 sets" panel have something to say.
    const siblings = c.ex === "bench" && c.a === "aiden" ? 4 : c.ex === "deadlift" ? 3 : c.ex === "squat" && c.a === "aiden" ? 4 : 3;
    for (let s = 1; s <= siblings; s += 1) {
      if (s === c.idx) continue;
      put("sets", {
        $id: `${c.id}_s${s}`, session_id: sid, athlete_id: ath.id, exercise_id: EX[c.ex].id, set_index: s, load_kg: round25(c.load * 0.88),
        reps: c.reps + 1, rpe: 7.5, is_warmup: false, failed: false, e1rm_kg: e1rm(round25(c.load * 0.88), c.reps + 1, 7.5),
        logged_at: iso(loggedAt + (s - c.idx) * 4 * 60_000), client_set_id: `${c.id}_s${s}`, video_file_id: null, video_poster_id: null,
        notes: null, prescription_id: null, prescribed: null, $permissions: [user(ath.id), `read("team:circle_${ath.id}")`],
      });
    }
  }
  // Marcus's deadlift line (the clip points at it).
  put("prescriptions", {
    $id: "rx_marcus_dl", program_id: "prog_marcus", week_id: "wk_marcus_4", day_id: "day_marcus_4_1", coach_id: COACH_ID, athlete_id: A.marcus.id,
    exercise_id: EX.deadlift.id, position: 0, set_count: 1, reps: 2, rep_max: null, load: "@9", load_kind: "rpe", rest_seconds: 180,
    notes: null, backoff: null, video_required: true, reference_exercise_id: null, warmup_sets: null, pause_seconds: null,
    updated_at: iso(at(-1, 4, "15:00")), $permissions: [`read("user:${COACH_ID}")`, `read("team:circle_${A.marcus.id}")`],
  });
  // Two sessions of Marcus's reference the same prescription day; fix the ids to ones that exist.
  const marcusDay = db.program_days.find((d) => d.athlete_id === A.marcus.id && d.week_id === "wk_marcus_4" && d.position === 1);
  if (marcusDay) db.prescriptions.find((r) => r.$id === "rx_marcus_dl").day_id = marcusDay.$id;

  // Leah: her Wednesday was prescribed and never logged. Nothing to add: the
  // missing session row is the signal.

  // A table nobody wrote to is an empty table, not a missing one.
  for (const t of ["profiles", "exercises", "sessions", "sets", "set_reviews", "set_comments", "comment_reactions", "thread_reads",
    "bodyweight_entries", "stats_rollups", "reference_maxes", "programs", "program_blocks", "program_weeks", "program_days",
    "prescriptions", "invite_codes", "coach_athlete_links", "push_subscriptions", "api_tokens", "api_requests"]) db[t] ??= [];
  return db;
}

/** The coach's account, signed in on desktop. */
export const coachUser = () => ({
  $id: COACH.id, name: COACH.name, email: COACH.email, $createdAt: iso(at(-14, 1)), $updatedAt: iso(at(0, 0)),
  emailVerification: true, status: true, registration: iso(at(-14, 1)),
  prefs: { snb_mode: "coach", snb_chose_coach: true },
});

export const athleteUser = (key = "aiden") => {
  const a = A[key];
  return {
    $id: a.id, name: a.name, email: a.email, $createdAt: iso(at(-10, 2)), $updatedAt: iso(at(0, 0)),
    emailVerification: true, status: true, registration: iso(at(-10, 2)),
    prefs: { snb_mode: "athlete" },
  };
};

export { A as ATHLETE_BY_KEY, e1rm, round25, EX as EXERCISES, AIDEN_DAYS, PLANS, TRAINED };


/* ------------------------------------------------------- Aiden, the athlete */

const BASE_KG = { row: 85, ohp: 60, rdl: 120, legpress: 220, pullup: 0 };

/**
 * Adds Aiden's own training history (the athlete screens read it) and, for the
 * "log" scenario, a session in progress. `nowMs` is the page's "now".
 */
export function buildAthleteDb(scenario, nowMs) {
  const db = buildDb(scenario);
  const put = (table, row) => db[table].push(row);
  const a = A.aiden;
  const perms = [user(a.id), `read("team:circle_${a.id}")`];
  const plan = PLANS.aiden;
  const trainingMax = (lift) => Math.round((a.max[lift] * 0.97) / 2.5) * 2.5;
  let n = 0;

  const addSets = (sid, w, k, startMs, upTo = Infinity) => {
    let t = startMs;
    let idx = 0;
    let done = 0;
    AIDEN_DAYS[k].forEach((line, p) => {
      const rx = `rx_aiden_${w + 2}_${k}_${p}`;
      const refLift = line.ref ?? line.ex;
      const pct = line.kind === "percent" ? Math.min(parseFloat(line.load) + (w + 2) * 2.5, 92.5) : null;
      const topLoad = ["squat", "bench", "deadlift"].includes(line.ex) ? round25(trainingMax(line.ex) * (0.855 + 0.01 * (w + 2))) : null;
      const loadOf = () => {
        if (pct !== null) return round25((trainingMax(refLift) * pct) / 100);
        if (line.kind === "fixed") return parseFloat(line.load);
        if (topLoad !== null) return topLoad;
        return BASE_KG[line.ex] ?? 60;
      };
      const rows = [];
      for (let wu = 0; wu < (line.warm ?? 0); wu += 1) rows.push({ load: round25(loadOf() * [0.4, 0.6, 0.8][wu]), reps: [5, 3, 2][wu], rpe: null, warm: true });
      for (let s = 0; s < line.sets; s += 1) rows.push({ load: loadOf(), reps: line.reps, rpe: line.kind === "rpe" ? 8 : [7.5, 8, 8, 8.5][s % 4], warm: false });
      const bo = line.backoff ? /^(\d+) x (\d+)%$/.exec(line.backoff) : null;
      if (bo) for (let s = 0; s < Number(bo[1]); s += 1) rows.push({ load: round25((loadOf() * Number(bo[2])) / 100), reps: line.reps + 2, rpe: [7.5, 8, 8.5][s % 3], warm: false });
      for (const r of rows) {
        if (done >= upTo) return;
        done += 1;
        idx += 1;
        t += (r.warm ? 2.5 : 4) * 60_000;
        n += 1;
        put("sets", {
          $id: `set_aiden_${n}`, session_id: sid, athlete_id: a.id, exercise_id: EX[line.ex].id, set_index: idx, load_kg: r.load, reps: r.reps,
          rpe: r.rpe, is_warmup: r.warm, failed: false, e1rm_kg: r.warm || r.rpe === null ? null : e1rm(r.load, r.reps, r.rpe),
          logged_at: iso(t), client_set_id: `set_aiden_${n}`, video_file_id: null, video_poster_id: null, video_proxy_id: null, notes: null,
          prescription_id: r.warm ? null : rx, prescribed: null, $permissions: perms,
        });
      }
    });
    return done;
  };

  for (const w of [-2, -1, 0]) {
    plan.days.forEach((wd, k) => {
      if (w === 0 && wd >= 3) return; // today and later: not trained yet
      const start = at(w, wd, "17:10");
      const sid = w === 0 ? `cs-aiden-w0-${wd}` : `cs-aiden-w${w}-${wd}`;
      if (w !== 0) {
        put("sessions", {
          $id: sid, athlete_id: a.id, started_at: iso(start), finished_at: iso(start + 80 * 60_000), notes: null, set_count: 11, tonnage_kg: 0,
          client_session_id: sid, program_day_id: `day_aiden_${w + 2}_${k}`, name: null, $permissions: perms,
        });
      }
      addSets(sid, w, k, start);
    });
  }
  // Rollups for the earlier weeks, so charts and Lift detail have a history.
  for (const w of [-2, -1]) {
    ["squat", "bench", "deadlift"].forEach((lift, i) => {
      put("stats_rollups", {
        $id: `ru_aiden_${lift}_w${w}`, athlete_id: a.id, exercise_id: EX[lift].id, week_start: iso(MON + w * 7 * DAY), set_count: [9, 8, 7][i],
        volume_reps: 40, tonnage_kg: Math.round(40 * trainingMax(lift) * 0.7), best_e1rm_kg: a.max[lift] - 8 + (w + 2) * 3,
        best_single_kg: null, best_single_reps: null, best_reps: 5, best_reps_load_kg: round25(trainingMax(lift) * 0.75),
        rebuilt_at: iso(MON + w * 7 * DAY + 6 * DAY), $permissions: perms,
      });
    });
  }

  if (scenario === "log") {
    const start = nowMs - 58 * 60_000;
    put("sessions", {
      $id: "cs-aiden-live", athlete_id: a.id, started_at: iso(start), finished_at: null, notes: null, set_count: 0, tonnage_kg: 0,
      client_session_id: "cs-aiden-live", program_day_id: "day_aiden_2_2", name: null, $permissions: perms,
    });
    // Deadlift: 3 warm-ups, the top set, and two of three back-offs. Set 3 is the one in hand.
    const before = db.sets.length;
    addSets("cs-aiden-live", 0, 2, start, 6);
    // Re-time them so the last one landed about a minute ago and nothing is in the future.
    const live = db.sets.slice(before);
    live.forEach((s, i) => { s.logged_at = iso(nowMs - 70_000 - (live.length - 1 - i) * 3.4 * 60_000); });
  }
  return db;
}
