import { perm, type DatabaseSpec } from "./types";

export const DATABASE_ID = "sticksnboulders";

/**
 * The schema, as code.
 *
 * Two Appwrite constraints shape almost every decision here, both from
 * CLAUDE.md:
 *
 * 1. Access control is per row, stamped at write time. There is no policy to
 *    audit, only every write path -- so tables an athlete owns carry row
 *    security and no blanket table-level read.
 * 2. There is no GROUP BY. Aggregates cannot be computed on read, so e1rm_kg
 *    is stored on the set and stats_rollups exists at all.
 *
 * Scope is phase 0, phase 1, the coach link, reference maxes, and the program
 * data layer: the write helper needs coach_athlete_links, the athlete logger
 * needs the rest, invite_codes is how a coach reaches an athlete in the first
 * place, reference_maxes is what a percentage is a percentage of, and the five
 * program tables are what a prescription hangs off.
 *
 * The program tables (Order 19) are deliberately the shape that survives any
 * answer to Ruairi's open question -- block up front, week by week, or session
 * by session -- and whether he reuses templates. See docs/programs.md. The
 * editor screen that writes them is still blocked on that answer; the tables
 * are not.
 */
export const schema: DatabaseSpec = {
  id: DATABASE_ID,
  name: "SticksNBoulders",
  version: 34,
  tables: [
    {
      id: "profiles",
      name: "Profiles",
      purpose:
        "One row per user. Sex is required for DOTS coefficients, which is why it blocks the bodyweight screen.",
      rowSecurity: true,
      permissions: [perm.createUsers],
      columns: [
        { key: "user_id", type: "string", size: 36, required: true },
        { key: "display_name", type: "string", size: 64, required: true },
        // Nullable: collected at onboarding, and an athlete may decline. DOTS
        // simply does not render until it is set.
        { key: "sex", type: "enum", elements: ["male", "female"], required: false },
        { key: "units", type: "enum", elements: ["kg", "lb"], required: false, default: "kg" },
        { key: "created_at", type: "datetime", required: true },
        // The profile picture: a file in the `avatars` bucket, named inside
        // this user's own namespace (appwrite/documents/avatar.ts). Null for
        // nobody, which is every row written before v13, so no backfill. 36
        // because that is an Appwrite id. No index: nothing queries by it.
        { key: "avatar_file_id", type: "string", size: 36, required: false },
      ],
      indexes: [{ key: "idx_user_id", type: "unique", columns: ["user_id"] }],
    },

    {
      id: "exercises",
      name: "Exercises",
      purpose:
        "The typeahead library. Global rows are readable by everyone; a row created on the fly belongs to its author and their coach.",
      rowSecurity: true,
      permissions: [perm.createUsers],
      columns: [
        { key: "name", type: "string", size: 64, required: true },
        // Lowercased and stripped, so "Barbell Row" and "barbell row" collide
        // instead of creating a second library entry mid-session.
        { key: "normalised_name", type: "string", size: 64, required: true },
        { key: "is_global", type: "boolean", required: false, default: false },
        // Null on global rows. Present on anything typed in during a session.
        { key: "owner_id", type: "string", size: 36, required: false },
        // Whether the Program Editor pre-ticks `video_required` when a coach
        // adds a line for this exercise. Null on every row written before, and
        // null reads as false: no default, so applying it rewrites nothing.
        { key: "video_default", type: "boolean", required: false },
        // v20 (F20): the movement is done with the body as the load -- pull-up,
        // dip, push-up -- so a set of it may be logged at 0 kg. The only thing
        // it changes is which loads the Log accepts (lib/exercises/bodyweight.ts):
        // 0 kg on a lift without it is still a fat-fingered set, and added load
        // on one with it (a +20 pull-up) is logged exactly as before. No
        // default, like `video_default`: null on every row written before v20
        // reads as false, so applying it rewrites nothing. The seed script
        // flags the library's bodyweight rows; an athlete flags their own from
        // My exercises. No index: nothing filters by it.
        { key: "is_bodyweight", type: "boolean", required: false },
        // v21 (F23): what a set of this exercise records. "cardio" -- a
        // treadmill, a stairmaster -- is logged as a duration and an optional
        // machine level instead of load, reps and RPE (lib/exercises/kind.ts).
        // The machine is the exercise's name, never a field. Like
        // `is_bodyweight` it only decides what the Log asks for: each set says
        // for itself whether it is cardio (`sets.duration_seconds`), so
        // flipping an exercise's kind never re-reads a set already logged. An
        // enum rather than a boolean so a third kind is an element, not a
        // second flag. No default, like `video_default`: null on every row
        // written before v21 reads as strength, so applying it rewrites
        // nothing. No index: nothing filters by it.
        { key: "kind", type: "enum", elements: ["strength", "cardio"], required: false },
        { key: "created_at", type: "datetime", required: true },
      ],
      indexes: [
        { key: "idx_normalised", type: "key", columns: ["normalised_name"] },
        { key: "idx_owner", type: "key", columns: ["owner_id"] },
        // Fuzzy matching needs a text index, not a prefix scan.
        { key: "idx_name_search", type: "fulltext", columns: ["name"] },
      ],
    },

    {
      id: "sessions",
      name: "Sessions",
      purpose: "One training session. Totals are stored, not summed on read.",
      rowSecurity: true,
      permissions: [perm.createUsers],
      columns: [
        { key: "athlete_id", type: "string", size: 36, required: true },
        { key: "started_at", type: "datetime", required: true },
        // Null while the session is live. The logger uses this to resume.
        { key: "finished_at", type: "datetime", required: false },
        { key: "notes", type: "string", size: 1000, required: false },
        { key: "set_count", type: "integer", required: false, min: 0, default: 0 },
        { key: "tonnage_kg", type: "float", required: false, min: 0, default: 0 },
        { key: "client_session_id", type: "string", size: 64, required: true },
        // The prescribed day this session was started from, or null for free
        // logging, which stays first-class. A pointer, never a copy: the
        // session is the athlete's record, and nothing on the program side
        // writes back to it.
        { key: "program_day_id", type: "string", size: 36, required: false },
        // What the athlete called it ("Heavy singles", "Comp prep day 2"),
        // edited from History. Null on every row written before v14 and on any
        // session nobody named: the screens then show the program day's label,
        // or the date. 80, the same as a program day's label. No index:
        // nothing filters or sorts by it.
        { key: "name", type: "string", size: 80, required: false },
      ],
      indexes: [
        { key: "idx_athlete_started", type: "key", columns: ["athlete_id", "started_at"], orders: ["asc", "desc"] },
        // The offline queue retries. Without this, a retry writes a duplicate.
        { key: "idx_client_session_id", type: "unique", columns: ["client_session_id"] },
      ],
    },

    {
      id: "sets",
      name: "Sets",
      purpose:
        "The core record. Logged work is immutable in spirit: a coach editing a block never rewrites what an athlete already did.",
      rowSecurity: true,
      permissions: [perm.createUsers],
      columns: [
        { key: "session_id", type: "string", size: 36, required: true },
        // Denormalised from the session. Every coach-side query filters on it,
        // and Appwrite cannot join. Written by the same helper that stamps
        // permissions so the two cannot drift apart.
        { key: "athlete_id", type: "string", size: 36, required: true },
        { key: "exercise_id", type: "string", size: 36, required: true },
        { key: "set_index", type: "integer", required: true, min: 0 },
        { key: "load_kg", type: "float", required: true, min: 0 },
        { key: "reps", type: "integer", required: true, min: 0 },
        // Null is a real answer: the athlete tapped "Not sure". A forced guess
        // pollutes the personal RPE curve worse than a null does.
        //
        // v16 (F10) lowered the floor from 6 to 3, for the sheet's "Under 6"
        // sub-menu: a set too easy to call a 6 is logged as 5, 4 or 3. This is
        // the logged scale (`RpeValue`), not the prescribable one -- programs
        // store their RPE inside the load text, parsed on the 6-10 scale
        // (`PrescribableRpe`), so nothing here lets a coach ask for a 4. A
        // sub-6 set stores no e1rm_kg (`MIN_ESTIMABLE_RPE`). Widening a float
        // column's bounds rewrites no row, so the planner applies it in place.
        { key: "rpe", type: "float", required: false, min: 3, max: 10 },
        { key: "is_warmup", type: "boolean", required: false, default: false },
        // v19 (F19): the athlete missed the set -- `reps` is what they actually
        // completed, 0 allowed. A failed set counts toward set count, volume
        // and tonnage (its stored reps, as-is) but gets no e1rm_kg and is
        // never a record of any kind. No default, like `video_default`: null
        // on every row written before v19 reads as false, so applying it
        // rewrites nothing and needs no backfill. No index: nothing filters
        // by it. Row-level permissions cover it like every other set column.
        { key: "failed", type: "boolean", required: false },
        // Computed and stored at write time, never derived on read.
        { key: "e1rm_kg", type: "float", required: false, min: 0 },
        { key: "logged_at", type: "datetime", required: true },
        // Idempotency key from the offline queue. Unique-indexed below.
        { key: "client_set_id", type: "string", size: 64, required: true },
        { key: "video_file_id", type: "string", size: 64, required: false },
        // v17 (F12): the clip's poster, a small still in `set_video_posters`,
        // so a set row can show a thumbnail -- Appwrite previews are image-only
        // and a video file has none. Its id is derived from the clip's
        // (appwrite/documents/poster.ts), and readers accept it only when it is
        // the poster OF this row's clip, so a stale one reads as no poster.
        // Nullable, no index: every set before v17 has none and needs no
        // backfill to stay correct (`npm run clips:posters` adds them).
        { key: "video_poster_id", type: "string", size: 36, required: false },
        // v22: the clip's verified proxy, a normalised H.264 copy in
        // `set_video_proxies` (docs/video-proxy.md). Derived id, like the
        // poster's, and readers accept it only when it is the proxy OF this
        // row's clip (appwrite/documents/proxy.ts `proxyOf`). Written only by
        // `npm run clips:proxies`, after ffprobe has passed the file; a row
        // without it plays the original. `video_file_id` stays the clip's
        // identity even after the original is pruned. Nullable, no index:
        // every set before v22 has none and plays exactly as before.
        { key: "video_proxy_id", type: "string", size: 36, required: false },
        { key: "notes", type: "string", size: 500, required: false },
        // The prescription line this set was logged against, or null for a set
        // nobody prescribed. A pointer for "which line was this", not a
        // dependency: the coach may edit or delete the line afterwards.
        { key: "prescription_id", type: "string", size: 36, required: false },
        // What the target said at the moment the set was logged, e.g.
        // "5 x 152.5 kg (75%)". A snapshot on purpose -- constraint 5: a coach
        // editing the block later must never rewrite what this set was an
        // answer to, and a pointer alone would silently start pointing at the
        // new plan.
        { key: "prescribed", type: "string", size: 160, required: false },
        // v21 (F23): a cardio set -- how long, in whole seconds, and the
        // machine's level if the athlete gave one (stairmaster 8, treadmill
        // 2.5). A set with either is cardio, whatever its exercise says now
        // (lib/logging/cardio.ts `isCardioSet`), and is stored with load_kg 0,
        // reps 0, no RPE, no e1RM and never a warm-up or a failure, so a
        // reader that has never heard of these columns still finds nothing in
        // it to total: 0 kg is no tonnage, no e1RM and no weight (F20), 0
        // reps not failed is no volume and no record. Nullable, no default,
        // no index: every set before v21 is strength and needs no backfill.
        // Minimum 1 second because a 0-minute cardio set is not one; 24 hours
        // is past any session. Level is a float because treadmills step in
        // halves; the pad stops at 99.9, and 100 is headroom, not a target.
        { key: "duration_seconds", type: "integer", required: false, min: 1, max: 86400 },
        { key: "level", type: "float", required: false, min: 0, max: 100 },
      ],
      indexes: [
        { key: "idx_athlete_logged", type: "key", columns: ["athlete_id", "logged_at"], orders: ["asc", "desc"] },
        { key: "idx_session", type: "key", columns: ["session_id"] },
        {
          key: "idx_athlete_exercise",
          type: "key",
          columns: ["athlete_id", "exercise_id", "logged_at"],
          orders: ["asc", "asc", "desc"],
        },
        { key: "idx_client_set_id", type: "unique", columns: ["client_set_id"] },
      ],
    },

    {
      id: "set_reviews",
      name: "Set reviews",
      purpose:
        "One row per coach per clip they have cleared. The Review Queue is sets-with-video MINUS these, so a queue emptied on Sunday is still empty on Monday. Per coach on purpose: Ruairi and Louis both coach at Uxbridge, and one clearing a clip must not clear it for the other.",
      rowSecurity: true,
      permissions: [perm.createUsers],
      columns: [
        { key: "coach_id", type: "string", size: 36, required: true },
        // Denormalised from the set, like athlete_id everywhere else: Appwrite
        // cannot join, and the queue filters on who the clip belongs to.
        { key: "athlete_id", type: "string", size: 36, required: true },
        { key: "set_id", type: "string", size: 36, required: true },
        { key: "reviewed_at", type: "datetime", required: true },
        // Derived from coach and set rather than random, so clearing the same
        // clip twice -- a double tap, a replayed request -- is one row.
        { key: "client_review_id", type: "string", size: 80, required: true },
        // Which clip was cleared (v18): the set's `video_file_id` at the time.
        // A review counts only while the set still carries that file, so an
        // athlete replacing a clip the coach already cleared puts it back in
        // the queue. Null on every row written before v18, and null reads as
        // "whatever clip the set has" -- existing reviews stay valid with no
        // backfill (`npm run reviews:clips` stamps them so a later replace
        // re-queues those too). No index: it is compared in memory, never
        // queried by.
        { key: "video_file_id", type: "string", size: 36, required: false },
      ],
      indexes: [
        { key: "idx_coach_reviewed", type: "key", columns: ["coach_id", "reviewed_at"], orders: ["asc", "desc"] },
        { key: "idx_client_review_id", type: "unique", columns: ["client_review_id"] },
      ],
    },

    {
      id: "set_comments",
      name: "Set comments",
      purpose:
        "What the coach says about a filmed set, anchored to the set rather than sitting in an inbox. This is the WhatsApp thread, and the reason it can be short: the set already carries load, reps, RPE and the athlete's note, so none of the context has to be typed.",
      rowSecurity: true,
      permissions: [perm.createUsers],
      columns: [
        { key: "set_id", type: "string", size: 36, required: true },
        // Whose set it is, not who wrote the comment. Denormalised because the
        // athlete's feedback screen at Order 34 reads by athlete, and Appwrite
        // cannot join back to the set to find out.
        { key: "athlete_id", type: "string", size: 36, required: true },
        { key: "author_id", type: "string", size: 36, required: true },
        // Long enough for a paragraph of form feedback. `sets.notes` is 500
        // because an athlete taps it out mid-set; this replaces the essay
        // Joey currently types into WhatsApp, and truncating a coach's
        // correction is the kind of bug that ends with them retyping it.
        { key: "body", type: "string", size: 2000, required: true },
        // Null on the coach's opening comment; the parent's id on a reply.
        // Threading is modelled now even though only Order 34 draws it, because
        // adding the column later means backfilling every comment ever written.
        { key: "parent_id", type: "string", size: 36, required: false },
        { key: "created_at", type: "datetime", required: true },
        { key: "client_comment_id", type: "string", size: 80, required: true },
      ],
      indexes: [
        { key: "idx_set_created", type: "key", columns: ["set_id", "created_at"], orders: ["asc", "asc"] },
        { key: "idx_athlete_created", type: "key", columns: ["athlete_id", "created_at"], orders: ["asc", "desc"] },
        { key: "idx_client_comment_id", type: "unique", columns: ["client_comment_id"] },
      ],
    },

    {
      id: "comment_reactions",
      name: "Comment reactions",
      purpose:
        "One of six emoji on somebody else's message in a set's thread (F25): a coach's thumbs up on the athlete's reply, the athlete's question mark on a correction. Quiet on purpose -- it lights no badge, no New mark and no notification, because the point is to say \"seen\" without starting a conversation the thread is trying not to host. One per person per message.",
      rowSecurity: true,
      permissions: [perm.createUsers],
      columns: [
        // The message it is on. 36 because that is an Appwrite id.
        { key: "comment_id", type: "string", size: 36, required: true },
        // Both denormalised from the comment, like set_comments copies them
        // from the set: Appwrite cannot join, the screens read reactions in
        // one IN query by the set ids they already hold, and the stamp is
        // derived from whose set it is. A reader checks both against the
        // comment it actually loaded (lib/review/reactions.ts), so a reaction
        // claiming a different set or athlete than its comment is dropped.
        { key: "set_id", type: "string", size: 36, required: true },
        { key: "athlete_id", type: "string", size: 36, required: true },
        { key: "author_id", type: "string", size: 36, required: true },
        // The emoji itself, one of six (appwrite/documents/reaction.ts). A
        // string rather than an enum: Appwrite's enum elements are meant for
        // identifiers, and whether it accepts ❤️ -- two code points, one of
        // them a variation selector -- as an element is [Unverified]. A schema
        // apply that fails halfway on a heart is worse than a check in three
        // places: Zod at the write helper, validate-row, and every reader.
        { key: "emoji", type: "string", size: 8, required: true },
        { key: "created_at", type: "datetime", required: true },
        // The idempotency key, as on comments: generated where the tap
        // happens, so a retried request writes the same row rather than a
        // second one. It is also the row id.
        { key: "client_reaction_id", type: "string", size: 80, required: true },
      ],
      indexes: [
        // One reaction per person per message, in the database rather than
        // only in the UI: two phones tapping at once must not leave two.
        // Replacing an emoji updates this row; it never writes another.
        { key: "idx_comment_author", type: "unique", columns: ["comment_id", "author_id"] },
        // How every screen reads them: by the sets whose threads it shows,
        // in the same batch as the comments.
        { key: "idx_set", type: "key", columns: ["set_id"] },
        { key: "idx_client_reaction_id", type: "unique", columns: ["client_reaction_id"] },
      ],
    },

    {
      id: "thread_reads",
      name: "Thread reads",
      purpose:
        "How far into each set's thread a coach has read (F26): one row per coach per set, so an athlete's reply lights the coach's Replies badge until he opens that thread, on his phone and his laptop alike. The coach's alone -- never stamped for the circle, because a read mark the athlete could see is a read receipt, which the blueprint rules out (lib/review/feedback-seen.ts).",
      rowSecurity: true,
      permissions: [perm.createUsers],
      columns: [
        // The reader. Only coaches write here; an athlete's own unread state
        // stays on their device (lib/review/feedback-seen.ts).
        { key: "coach_id", type: "string", size: 36, required: true },
        // Whose set, denormalised like everywhere else, so a reader can drop
        // the marks for an athlete who has since unlinked without a join.
        { key: "athlete_id", type: "string", size: 36, required: true },
        { key: "set_id", type: "string", size: 36, required: true },
        // A watermark, and a SERVER time: the Appwrite `$createdAt` of the
        // newest comment in the thread when the coach opened it. Never the
        // coach's clock and never a comment's client-written `created_at`, so
        // a phone set five minutes slow cannot hide a reply
        // (lib/review/replies.ts). Athlete comments after it are unread.
        { key: "last_read_at", type: "datetime", required: true },
      ],
      indexes: [
        // One mark per coach per thread, in the database itself. The row id
        // is derived from the pair as well (write.ts `markThreadRead`); this
        // is what makes two devices marking the same thread at once one row.
        // Its coach_id prefix is also how the coach reads every mark he has
        // in one query.
        { key: "idx_coach_set", type: "unique", columns: ["coach_id", "set_id"] },
      ],
    },

    {
      id: "bodyweight_entries",
      name: "Bodyweight entries",
      purpose:
        "One weigh-in per athlete per day. Exists because Ruairi said he currently has to ask athletes what they weigh -- so the job is to make the number appear on his Athlete View without him asking.",
      rowSecurity: true,
      permissions: [perm.createUsers],
      columns: [
        { key: "athlete_id", type: "string", size: 36, required: true },
        // Stored in kilograms like every other weight in the product. The
        // profile's units setting is a display preference and never reaches
        // storage, so a switch to pounds cannot rewrite anyone's history.
        { key: "weight_kg", type: "float", required: true, min: 20, max: 400 },
        // The DAY it refers to, as YYYY-MM-DD, not a timestamp. A weigh-in
        // belongs to a morning rather than to an instant, and a date string is
        // what makes "one per day" expressible as an id.
        { key: "measured_on", type: "string", size: 10, required: true },
        // When it was actually typed. Differs from measured_on when somebody
        // catches up on yesterday's weight, and is what a coach would want if
        // two numbers ever disagreed.
        { key: "recorded_at", type: "datetime", required: true },
      ],
      indexes: [
        {
          key: "idx_athlete_measured",
          type: "key",
          columns: ["athlete_id", "measured_on"],
          orders: ["asc", "desc"],
        },
        // Belt and braces. The row id already encodes athlete and day, so a
        // second entry for the same morning cannot be written -- this says so
        // in the schema as well, where the next person looks.
        { key: "idx_one_per_day", type: "unique", columns: ["athlete_id", "measured_on"] },
      ],
    },

    {
      id: "stats_rollups",
      name: "Stats rollups",
      purpose:
        "One row per athlete per exercise per week. Every dashboard and chart reads this, never raw sets, because Appwrite has no GROUP BY. Written by a Function; no user may create one.",
      rowSecurity: true,
      permissions: [],
      columns: [
        { key: "athlete_id", type: "string", size: 36, required: true },
        { key: "exercise_id", type: "string", size: 36, required: true },
        // Monday, midnight UTC, of the week it covers.
        { key: "week_start", type: "datetime", required: true },
        { key: "set_count", type: "integer", required: true, min: 0 },
        { key: "volume_reps", type: "integer", required: true, min: 0 },
        { key: "tonnage_kg", type: "float", required: true, min: 0 },
        { key: "best_e1rm_kg", type: "float", required: false, min: 0 },
        // Heaviest single completed set that week. Warm-ups are excluded here,
        // the same rule the logger applies.
        { key: "best_single_kg", type: "float", required: false, min: 0 },
        { key: "best_single_reps", type: "integer", required: false, min: 0 },
        // The most reps done in one working set that week, and what it was
        // done with. Lift Detail shows it as a personal record, and "most
        // reps ever" is an aggregate -- so it is stored here rather than
        // scanned out of raw sets, like every other aggregate in the product.
        { key: "best_reps", type: "integer", required: false, min: 0 },
        { key: "best_reps_load_kg", type: "float", required: false, min: 0 },
        { key: "rebuilt_at", type: "datetime", required: true },
      ],
      indexes: [
        {
          key: "idx_athlete_exercise_week",
          type: "unique",
          columns: ["athlete_id", "exercise_id", "week_start"],
        },
        { key: "idx_athlete_week", type: "key", columns: ["athlete_id", "week_start"], orders: ["asc", "desc"] },
      ],
    },

    {
      id: "reference_maxes",
      name: "Reference maxes",
      purpose:
        "What a percentage is a percentage OF. Append-only with effective dates, not a number on a profile, so a block written in August still explains itself in October. Only tested and training live here -- estimated is the best e1RM in stats_rollups and is never stored twice. A tested row may carry source self_reported (v33): the athlete's own unproven word from onboarding, which no percentage, record or DOTS score ever reads.",
      rowSecurity: true,
      // No table-level create, like invite_codes: Appwrite can police who
      // reads a row but not what the row claims, so a client that could create
      // one could create it carrying somebody else's athlete_id.
      permissions: [],
      columns: [
        { key: "athlete_id", type: "string", size: 36, required: true },
        // Per exercise, not per base lift: the Order 17 ticket is explicit
        // that "a variation is its own exercise, so a max is held per
        // exercise". A percentage ON a variation may still be priced off the
        // base lift's max -- Ruairi, 6 Oct 2026: Tempo Bench at 70% is 70% of
        // the competition bench -- and that pointer is the prescription's
        // `reference_exercise_id`, not anything here.
        { key: "exercise_id", type: "string", size: 36, required: true },
        // Deliberately two values, not three. "Estimated" is the best e1RM in
        // stats_rollups; making it writable here would be a second
        // implementation of an aggregate, which is how the rebuild script
        // stops being the repair path.
        { key: "kind", type: "enum", elements: ["tested", "training"], required: true },
        { key: "value_kg", type: "float", required: true, min: 0 },
        // The date it applies from, which is not the date it was typed: a
        // coach entering Monday's test on Wednesday means Monday.
        { key: "effective_from", type: "datetime", required: true },
        // Coach or athlete. Kept because "who decided this number" is the
        // first question asked when a percentage looks wrong.
        { key: "recorded_by", type: "string", size: 36, required: true },
        { key: "created_at", type: "datetime", required: true },
        // v33: the athlete's own unproven word for a lift, written at
        // onboarding (docs/onboarding.md). Null on every row written before
        // and on every row a coach or a test writes, so applying it rewrites
        // nothing and a coach's write never carries it. Not a new `kind`: an
        // enum's elements cannot change without a manual column change, and
        // the reader drops a self-reported row from every proven number
        // (lib/strength/reference-max.ts), so a marker fails safe where a new
        // kind that old code skipped would only fail quietly. Two elements
        // because Appwrite will not take an enum of one; "recorded" is the
        // spelled-out other side of the marker and is never written today,
        // null meaning exactly the same thing.
        { key: "source", type: "enum", elements: ["self_reported", "recorded"], required: false },
      ],
      indexes: [
        {
          key: "idx_athlete_exercise_kind",
          type: "key",
          columns: ["athlete_id", "exercise_id", "kind"],
        },
        // The current max is the newest one that has come into effect, so the
        // sort is part of the question and belongs in the index.
        {
          key: "idx_athlete_effective",
          type: "key",
          columns: ["athlete_id", "effective_from"],
          orders: ["asc", "desc"],
        },
      ],
    },

    /* ---------------------------------------------------------------------
     * Programming (Order 19). Coach-authored, server-written only.
     *
     * Every child row carries program_id, coach_id and athlete_id, copied from
     * the program by the write helper -- the same rule as athlete_id on sets.
     * Appwrite cannot join, and the permission stamp needs both ids without a
     * read.
     * ------------------------------------------------------------------ */

    {
      id: "programs",
      name: "Programs",
      purpose:
        "The root of a coach's programming. athlete_id null is a template -- the same rows, unassigned -- so reusable skeletons need no second model if Ruairi turns out to reuse them. Written only by the server: Appwrite can police who reads a row but not what it claims, so a client able to create one could put a program on somebody else's Today.",
      rowSecurity: true,
      permissions: [],
      columns: [
        { key: "coach_id", type: "string", size: 36, required: true },
        // Null for a template. Assigning one is a copy, never an update, so a
        // template edited later cannot reach into an athlete's live block.
        { key: "athlete_id", type: "string", size: 36, required: false },
        { key: "name", type: "string", size: 120, required: true },
        // Draft until published, so a half-written block never reaches an
        // athlete's Today. Archived rather than deleted: sessions point here.
        { key: "status", type: "enum", elements: ["draft", "published", "archived"], required: true },
        // YYYY-MM-DD. Informational: the calendar lives on each day, which is
        // what lets session-by-session writing work without this.
        { key: "start_on", type: "string", size: 10, required: false },
        { key: "notes", type: "string", size: 2000, required: false },
        // The template this was copied from, if any. Lineage only.
        { key: "template_id", type: "string", size: 36, required: false },
        { key: "created_at", type: "datetime", required: true },
        { key: "updated_at", type: "datetime", required: true },
      ],
      indexes: [
        { key: "idx_athlete_status", type: "key", columns: ["athlete_id", "status"] },
        { key: "idx_coach_updated", type: "key", columns: ["coach_id", "updated_at"], orders: ["asc", "desc"] },
      ],
    },

    {
      id: "program_blocks",
      name: "Program blocks",
      purpose:
        "A training block inside a program (volume, intensity, peak). Ordered by position. Week count is not stored -- it is how many weeks point here, and a stored copy is a number that drifts the first time a week is added.",
      rowSecurity: true,
      permissions: [],
      columns: [
        { key: "program_id", type: "string", size: 36, required: true },
        { key: "coach_id", type: "string", size: 36, required: true },
        { key: "athlete_id", type: "string", size: 36, required: false },
        { key: "position", type: "integer", required: true, min: 0 },
        { key: "name", type: "string", size: 80, required: true },
        { key: "notes", type: "string", size: 2000, required: false },
      ],
      indexes: [{ key: "idx_program_position", type: "key", columns: ["program_id", "position"] }],
    },

    {
      id: "program_weeks",
      name: "Program weeks",
      purpose:
        "A week is a row, not a number on a day, so it can be written, published and later duplicated on its own. Per-week status is what makes week-by-week writing possible without a migration: publish week 3 while week 4 is still a draft.",
      rowSecurity: true,
      permissions: [],
      columns: [
        { key: "program_id", type: "string", size: 36, required: true },
        { key: "block_id", type: "string", size: 36, required: true },
        { key: "coach_id", type: "string", size: 36, required: true },
        { key: "athlete_id", type: "string", size: 36, required: false },
        { key: "position", type: "integer", required: true, min: 0 },
        { key: "label", type: "string", size: 80, required: false },
        { key: "status", type: "enum", elements: ["draft", "published"], required: true },
        { key: "notes", type: "string", size: 2000, required: false },
      ],
      indexes: [
        { key: "idx_program", type: "key", columns: ["program_id"] },
        { key: "idx_block_position", type: "key", columns: ["block_id", "position"] },
      ],
    },

    {
      id: "program_days",
      name: "Program days",
      purpose:
        "One prescribed session. Carries its own calendar date rather than deriving it from a start date plus offsets, so a block written up front, a week written on Sunday and a session written the night before are all the same row. Null date on a template.",
      rowSecurity: true,
      permissions: [],
      columns: [
        { key: "program_id", type: "string", size: 36, required: true },
        { key: "block_id", type: "string", size: 36, required: true },
        { key: "week_id", type: "string", size: 36, required: true },
        { key: "coach_id", type: "string", size: 36, required: true },
        { key: "athlete_id", type: "string", size: 36, required: false },
        { key: "position", type: "integer", required: true, min: 0 },
        { key: "label", type: "string", size: 80, required: false },
        // YYYY-MM-DD, the athlete's own calendar day. A date and not a
        // timestamp: a session belongs to a day, and Today asks "what is on
        // 2026-09-27", not "what is between two instants in some timezone".
        { key: "scheduled_on", type: "string", size: 10, required: false },
        // The coach's note for the day, shown under the card on Today -- the
        // closest the app gets to the coach being in the room.
        { key: "notes", type: "string", size: 2000, required: false },
      ],
      indexes: [
        // Today's one question, as an index.
        { key: "idx_athlete_scheduled", type: "key", columns: ["athlete_id", "scheduled_on"] },
        { key: "idx_program", type: "key", columns: ["program_id"] },
        { key: "idx_week_position", type: "key", columns: ["week_id", "position"] },
      ],
    },

    {
      id: "prescriptions",
      name: "Prescriptions",
      purpose:
        "One line of a day: an exercise, a set count, reps, and the load cell exactly as the coach typed it. A top set and its backoffs are two lines, as in the spreadsheet, or one line carrying a backoff rule (Order 21). Mutable by design -- logged sets carry their own snapshot, so editing a line never rewrites what an athlete did.",
      rowSecurity: true,
      permissions: [],
      columns: [
        { key: "program_id", type: "string", size: 36, required: true },
        { key: "week_id", type: "string", size: 36, required: true },
        { key: "day_id", type: "string", size: 36, required: true },
        { key: "coach_id", type: "string", size: 36, required: true },
        { key: "athlete_id", type: "string", size: 36, required: false },
        { key: "exercise_id", type: "string", size: 36, required: true },
        { key: "position", type: "integer", required: true, min: 0 },
        { key: "set_count", type: "integer", required: true, min: 1, max: 50 },
        // Reps, or the bottom of a range when rep_max is set. Null when the
        // load cell says it all ("work up to a heavy single").
        { key: "reps", type: "integer", required: false, min: 1, max: 100 },
        { key: "rep_max", type: "integer", required: false, min: 1, max: 100 },
        // The load cell as typed: "75% @8", "142.5", "@8", or freeform. The
        // text is canonical because freeform has nothing else, and Order 18's
        // parse and format round-trip, so the structured form is derived.
        { key: "load", type: "string", size: 120, required: false },
        // Derived from `load` by the write helper, never by the caller, so it
        // cannot disagree with the text. Stored for the "what did my typing
        // land as" indicator Order 18 owes the coach.
        {
          key: "load_kind",
          type: "enum",
          elements: ["fixed", "percent", "rpe", "capped", "freeform"],
          required: false,
        },
        { key: "rest_seconds", type: "integer", required: false, min: 0, max: 3600 },
        { key: "notes", type: "string", size: 500, required: false },
        // Order 21. The backoff rule in its canonical spelling ("3 x 90%",
        // "-5% until @9"), executed on the athlete's phone against the top
        // set they actually logged. Optional and additive: a line with no
        // backoff is exactly the row it was before.
        { key: "backoff", type: "string", size: 40, required: false },
        // Order 30. The coach asks for a clip of this line. Only ever a nudge
        // in the logger -- nothing blocks on it. Null on rows written before.
        { key: "video_required", type: "boolean", required: false, default: false },
        // The exercise whose max this percentage is OF, when it is not the
        // line's own: "Tempo Bench 70%" of the competition bench (Ruairi,
        // 6 Oct 2026). Null means the line's own exercise, which is every row
        // written before this, so it needs no backfill. Placement on a copy:
        // remapped into the target's library like exercise_id. No index --
        // nothing queries by it. docs/reference-lift.md.
        { key: "reference_exercise_id", type: "string", size: 36, required: false },
        // v15, from athletes following a coach's program (Oct 2026). Warm-up
        // sets the coach asks for before the working sets: a count only, no
        // loads -- the athlete still picks their own ramp. Not part of
        // set_count, which stays working sets. Null means none prescribed,
        // which is every row written before v15, so no backfill.
        { key: "warmup_sets", type: "integer", required: false, min: 0, max: 10 },
        // v15. Seconds to pause on a paused rep. Pause seconds only -- a
        // variation like "Pause Squat" is still its own exercise, and there is
        // still no general tempo system (lib/exercises/seed.ts). Null means no
        // pause prescribed. Copied with the line by the lineContent deny-list.
        { key: "pause_seconds", type: "integer", required: false, min: 0, max: 10 },
        { key: "updated_at", type: "datetime", required: true },
      ],
      indexes: [
        { key: "idx_day_position", type: "key", columns: ["day_id", "position"] },
        { key: "idx_program", type: "key", columns: ["program_id"] },
        { key: "idx_week", type: "key", columns: ["week_id"] },
      ],
    },

    {
      id: "invite_codes",
      name: "Invite codes",
      purpose:
        "A coach's code, shared with an athlete out of band. The code IS the row id, so uniqueness comes from the primary key and redeeming one is a point read rather than a query. Written only server side: a code an athlete could mint is a coach they could invent.",
      rowSecurity: true,
      permissions: [],
      columns: [
        { key: "coach_id", type: "string", size: 36, required: true },
        { key: "created_at", type: "datetime", required: true },
      ],
      // One code per coach. The blueprint shows a single code on Profile, and
      // a unique index is what stops a retried mint from leaving a coach with
      // two live codes and no way to tell which one they gave out.
      indexes: [{ key: "idx_coach", type: "unique", columns: ["coach_id"] }],
    },

    {
      id: "coach_athlete_links",
      name: "Coach-athlete links",
      purpose:
        "The source of truth for who can see whose data. The write helper reads this to stamp every permission, so a wrong row here is a privacy bug, not a display bug. Written only by a Function: redemption never runs client side.",
      rowSecurity: true,
      permissions: [],
      columns: [
        { key: "coach_id", type: "string", size: 36, required: true },
        { key: "athlete_id", type: "string", size: 36, required: true },
        // Revoked rather than deleted, so a coach losing access is auditable.
        // Required with no default: Appwrite forbids defaulting a required
        // column, and a link whose status was implied rather than written is
        // exactly the ambiguity a permissions table must not have.
        { key: "status", type: "enum", elements: ["active", "revoked"], required: true },
        { key: "linked_at", type: "datetime", required: true },
        { key: "revoked_at", type: "datetime", required: false },
        // Order 28: whether this athlete sees next-set load suggestions, or the
        // coach holds them back. Coach-authored, so it lives on the server-only
        // link row and is written only through /api/link/suggestions, never
        // from a browser. Optional with a default so adding it rewrites
        // nothing: rows linked before Order 28 read as "direct".
        { key: "suggestions_mode", type: "enum", elements: ["direct", "held"], required: false, default: "direct" },
      ],
      indexes: [
        { key: "idx_pair", type: "unique", columns: ["coach_id", "athlete_id"] },
        // Looked up on every write: "who coaches this athlete?"
        { key: "idx_athlete_status", type: "key", columns: ["athlete_id", "status"] },
        { key: "idx_coach_status", type: "key", columns: ["coach_id", "status"] },
      ],
    },

    // v25 (F27). Appended last and self-contained so it rebases cleanly onto
    // v24 (F26): nothing above changed for it.
    {
      id: "push_subscriptions",
      name: "Push subscriptions",
      purpose:
        "One row per device a coach turned notifications on for: where the browser's push service wants a message delivered, the two keys it is encrypted with, and which kinds that coach wants -- a new clip, an athlete's reply. Read by the notify Function with the API key; never by anyone but the owner from a session (docs/push-notifications.md).",
      rowSecurity: true,
      // Server-only, like reference_maxes: a session that could create a row
      // here could register its own endpoint under somebody else's user_id and
      // receive their notifications. /api/push is the only way in, and it takes
      // the user from the JWT.
      permissions: [],
      columns: [
        { key: "user_id", type: "string", size: 36, required: true },
        // The push service URL. https and on a known push host, checked
        // before it is stored (appwrite/documents/push.ts isPushEndpoint) --
        // the notify Function POSTs to it with the instance's network, so an
        // arbitrary URL here would be a request forgery waiting to happen.
        // Real ones are 150-300 characters; 1024 is headroom, not a target.
        { key: "endpoint", type: "string", size: 1024, required: true },
        // sha256 of the endpoint, hex. The unique index lives here rather than
        // on `endpoint` because a 1024-character unique index is past what
        // MariaDB will key in full. The row id is derived from the same hash,
        // so one device is one row however often it re-subscribes.
        { key: "endpoint_hash", type: "string", size: 64, required: true },
        // The subscription's keys, base64url. p256dh is a 65-byte point (87
        // characters), auth 16 bytes (22). Not secrets in the API-key sense,
        // but only the push service and this server have any use for them,
        // which is why the row is readable by its owner alone.
        { key: "p256dh", type: "string", size: 128, required: true },
        { key: "auth", type: "string", size: 64, required: true },
        // "iPhone", "Chrome on Mac": so a coach can tell their devices apart.
        // Derived from the user agent on the server, never free text.
        { key: "label", type: "string", size: 64, required: false },
        // Per-type switches. Optional with a default of on: turning the device
        // on is the consent, these narrow it.
        { key: "notify_clips", type: "boolean", required: false, default: true },
        { key: "notify_replies", type: "boolean", required: false, default: true },
        { key: "created_at", type: "datetime", required: true },
        // The last time the push service accepted a message for this device.
        // A row that keeps failing without a 404/410 is visible here.
        { key: "last_success_at", type: "datetime", required: false },
      ],
      indexes: [
        { key: "idx_endpoint_hash", type: "unique", columns: ["endpoint_hash"] },
        // "Which devices does this coach have?" -- on every notification.
        { key: "idx_user", type: "key", columns: ["user_id"] },
      ],
    },

    // v26 (F29). Two tables, appended last and self-contained like v25: the
    // personal read API's tokens and its audit trail. Nothing above changed.
    {
      id: "api_tokens",
      name: "API tokens",
      purpose:
        "Personal access tokens for the read-only API (/api/v1): one row per token a user minted on Me, Connections. Holds the sha256 of the token, never the token, so a copy of the table cannot be replayed against the API. Server-only in every direction, the owner included: /api/tokens lists a user's tokens without the hash (docs/read-api.md).",
      rowSecurity: true,
      // Nobody, from any session. A session that could create a row here could
      // mint a token under somebody else's owner_id; one that could read the
      // hashes could test guesses offline. /api/tokens and /api/v1 are the
      // only ways in, both with the API key.
      permissions: [],
      columns: [
        { key: "owner_id", type: "string", size: 36, required: true },
        // sha256 of the whole token, hex. Unique: checking a token is one
        // indexed lookup on this column.
        { key: "token_hash", type: "string", size: 64, required: true },
        // "Rubble", "laptop script": so the owner can tell tokens apart.
        { key: "label", type: "string", size: 64, required: true },
        // Always "read" in v1. A column rather than an assumption, so a write
        // scope later is a new value, not a rewrite of every row. A string,
        // not an enum: Appwrite wants two elements and v1 has one. The write
        // helper only ever writes "read" and the audit's invariant checks it.
        { key: "scope", type: "string", size: 16, required: true },
        { key: "created_at", type: "datetime", required: true },
        { key: "expires_at", type: "datetime", required: true },
        { key: "last_used_at", type: "datetime", required: false },
        // Set once, never cleared. A revoked token is refused exactly like an
        // unknown one.
        { key: "revoked_at", type: "datetime", required: false },
      ],
      indexes: [
        { key: "idx_token_hash", type: "unique", columns: ["token_hash"] },
        // "Which tokens does this user have?" -- the list and the 5-token cap.
        { key: "idx_owner", type: "key", columns: ["owner_id"] },
      ],
    },
    {
      id: "api_requests",
      name: "API requests",
      purpose:
        "The read API's audit trail: one row per call to /api/v1 made with a token that exists, saying which token, whose data, the method, the path and the status. Written by the route with the API key and never edited; no pruning in v1. Server-only, so no session can read, forge or erase a trail, its own included (docs/read-api.md).",
      rowSecurity: true,
      permissions: [],
      columns: [
        { key: "token_id", type: "string", size: 36, required: true },
        { key: "owner_id", type: "string", size: 36, required: true },
        { key: "method", type: "string", size: 8, required: true },
        // The path plus only the query parameters the endpoint accepts, so a
        // caller cannot write arbitrary text into the trail through the URL.
        { key: "path", type: "string", size: 512, required: true },
        { key: "status", type: "integer", required: true, min: 100, max: 599 },
        { key: "at", type: "datetime", required: true },
      ],
      indexes: [
        // "What has this token been used for?" and "what was read of mine?"
        { key: "idx_token_at", type: "key", columns: ["token_id", "at"] },
        { key: "idx_owner_at", type: "key", columns: ["owner_id", "at"] },
      ],
    },

    // v27 (F31). One table, appended last and self-contained like v25 and v26:
    // nothing above changed for it, so applying it rewrites no existing row.
    {
      id: "sick_days",
      name: "Sick days",
      purpose:
        "An athlete calling in sick (F31): a run of calendar days and an optional note, written by the athlete and read by them and their coach. It is what puts an athlete off sick on the Roster, what tells Ruairi by push, and what makes a prescribed session inside the range read as skipped rather than missed (docs/call-in-sick.md). It pauses and moves nothing: no program day, session or prescription is touched.",
      rowSecurity: true,
      permissions: [perm.createUsers],
      columns: [
        { key: "athlete_id", type: "string", size: 36, required: true },
        // The ATHLETE's own calendar days, YYYY-MM-DD, both included -- the
        // convention `sessions` and `bodyweight_entries.measured_on` already
        // use, and the shape of a program day's `scheduled_on`, so "is this
        // prescribed day inside the range" is a string comparison with no
        // timezone in it. Strings, not datetimes: a sick day belongs to a
        // date rather than to an instant, and a datetime would put the
        // athlete's midnight on a UTC clock that disagrees with them for
        // part of every day. Real, ordered and at most 31 days apart is
        // checked in the write helper, by the readers and by validate-row
        // (appwrite/documents/sick.ts); Appwrite cannot express it.
        { key: "starts_on", type: "string", size: 10, required: true },
        { key: "ends_on", type: "string", size: 10, required: true },
        // "Flu, back Thursday." A line, not a diary: the coach reads it on the
        // Roster. Null for none. 200 because it is shown beside a name, and a
        // column sized for a sentence is one nobody can park an essay in.
        { key: "note", type: "string", size: 200, required: false },
        { key: "created_at", type: "datetime", required: true },
        // The idempotency key, as on sessions and comments: generated where
        // the tap happens, so a queued write that is retried is the same row.
        // It is also the row id.
        { key: "client_sick_id", type: "string", size: 64, required: true },
      ],
      indexes: [
        // How every screen reads them: "this athlete's call-ins that have not
        // finished before a given day". Newest end first.
        { key: "idx_athlete_ends", type: "key", columns: ["athlete_id", "ends_on"], orders: ["asc", "desc"] },
        { key: "idx_client_sick_id", type: "unique", columns: ["client_sick_id"] },
      ],
    },

    // v28 (GDPR consent evidence). One table, appended last and self-contained
    // like v25 to v27: nothing above changed for it, so applying it rewrites no
    // existing row.
    {
      id: "consents",
      name: "Consents",
      purpose:
        "UK GDPR consent evidence: one row per thing a user agreed to or withdrew -- the Terms, having read the Privacy Policy, being 18 or over, and the separate, withdrawable consent to health data. Append-only: a withdrawal is a new row with granted false, never an edit, so the history is the evidence and the current state is the latest row per kind. Written only by POST /api/consent with the API key, user from the JWT; read by its owner alone, never by a coach (docs/consent.md).",
      rowSecurity: true,
      // Server-only, like push_subscriptions: a session that could create a
      // row here could record a consent in somebody else's name, or plant a
      // withdrawal. Nobody updates or deletes, the owner included.
      permissions: [],
      columns: [
        { key: "user_id", type: "string", size: 36, required: true },
        // lib/legal/versions.ts CONSENT_KINDS. An enum, so the database refuses
        // a kind the app does not know as well as the route does.
        { key: "kind", type: "enum", elements: ["terms", "privacy", "age18", "health"], required: true },
        // The ISO date of the wording agreed to (lib/legal/versions.ts). 32 is
        // headroom over "2026-11-28"; the route only ever writes a current one.
        { key: "version", type: "string", size: 32, required: true },
        // false is a withdrawal. Required with no default: a consent whose
        // answer was implied rather than written is not evidence of anything.
        { key: "granted", type: "boolean", required: true },
        // Which screen asked: the first run, the re-consent screen after a
        // version bump, or the switch on Me.
        { key: "source", type: "enum", elements: ["welcome", "reconsent", "settings"], required: true },
        // Stamped by the server, never taken from the browser.
        { key: "accepted_at", type: "datetime", required: true },
      ],
      indexes: [
        // "What has this user agreed to?" -- the gate, Me and the route.
        { key: "idx_user", type: "key", columns: ["user_id"] },
      ],
    },

    // v29 (early-access code gate). One table, appended last and
    // self-contained like v25 to v28: nothing above changed for it, so applying
    // it rewrites no existing row. docs/access-codes.md.
    {
      id: "access_codes",
      name: "Access codes",
      purpose:
        "Early-access codes: who may create an account while the gate is on (NEXT_PUBLIC_ACCESS_CODE_GATE). Issued by Joey from the tailnet-only dashboard, single use, expiring by time or on claim. The code IS the row id, so uniqueness comes from the primary key and claiming one is a point read plus one atomic increment. A code issued for a coach links the new athlete to that coach on claim. Written only server side with the API key; no session reads it, not even the coach it names.",
      rowSecurity: true,
      // Server-only, like invite_codes and for the same reason, one step
      // stronger: a code a session could mint is an account it could open, and
      // a code a session could read is one it could spend. No row grants a
      // read either (policy.ts accessCodePermissions), so the dashboard and the
      // signup route are the only readers, both with the API key.
      permissions: [],
      columns: [
        // The coach a claiming athlete is linked to, or null for a code that
        // links nobody (a coach's own account, a friend). Null rather than
        // an empty string, so "no coach" cannot be confused with a bad id.
        // DSAR erasure overwrites it with the placeholder (scripts/dsar).
        { key: "coach_id", type: "string", size: 36, required: false },
        // The issuer's note, so a table of codes is readable: a first name or
        // initials, never an email. Cleared if the person it names is erased.
        { key: "label", type: "string", size: 64, required: false },
        { key: "created_at", type: "datetime", required: true },
        // Required: every code expires. "Never" is not a value an early-access
        // code gets, and the dashboard caps the lifetime at 90 days.
        { key: "expires_at", type: "datetime", required: true },
        // Only ever active or revoked. Claimed and expired are DERIVED
        // (access-code-admin.ts derivedStatus), never stored: a stored
        // "expired" is a row a clock has to remember to update.
        { key: "status", type: "enum", elements: ["active", "revoked"], required: true },
        // The atomic claim. 0 or 1 and nothing else: the signup route claims
        // with incrementRowColumn(max 1), so of two simultaneous requests
        // exactly one gets 1 and the other is refused by the database, not by
        // a read-then-write that two requests can both pass. The column's own
        // max is the backstop if a caller ever forgets to pass one. Optional
        // with a default of 0 rather than required, because Appwrite forbids
        // defaulting a required column; the writer sends 0 explicitly anyway,
        // so the default only matters to a row written around it.
        { key: "uses", type: "integer", required: false, default: 0, min: 0, max: 1 },
        // Written in a second step after the user exists, so a claim whose
        // account creation failed (and was released) leaves no claimant.
        { key: "claimed_by", type: "string", size: 36, required: false },
        { key: "claimed_at", type: "datetime", required: false },
      ],
      indexes: [
        // DSAR finds a person's rows by these (scripts/dsar/collect.ts), and
        // the dashboard asks "which code did these people claim?".
        { key: "idx_claimed_by", type: "key", columns: ["claimed_by"] },
        { key: "idx_coach", type: "key", columns: ["coach_id"] },
      ],
    },

    // v30 (health-consent gate, B1). One table, appended last and
    // self-contained like v25 to v29: nothing above changed for it, so applying
    // it rewrites no existing row, and with the consent flow off nothing ever
    // writes to it. docs/health-consent-gate.md.
    {
      id: "health_holds",
      name: "Health holds",
      purpose:
        "Health data held back from the coach: a set's or a session's note and clip pointers, moved here from the shared row while the athlete does not hold the health consent, and moved back when they do. One row per held value set: the first hold for a source row has that row's id, and a row written again while it waited gets a second hold under a derived id. Nothing is deleted by a withdrawal; this is where it waits. Written only server side with the API key (the withdrawal sync behind POST /api/consent); read by its athlete alone, never by a coach, so the athlete can still export it.",
      rowSecurity: true,
      // Server-only, like consents and for the same reason: a session that
      // could create or edit a row here could move somebody else's note, or
      // change what comes back onto a set when consent is given again.
      permissions: [],
      columns: [
        { key: "athlete_id", type: "string", size: 36, required: true },
        // Which table the value came from.
        // v31 adds "sick_days": a sick-day note is held here too, the call-in
        // itself staying on its row. NOT APPLIED. v30 is not applied either, so
        // setup creates the table with all three at once. If v30 was ever
        // applied from an earlier commit, this one element list differs from
        // the live column and the planner reports a manual-column-change
        // (Appwrite cannot widen an enum in place): widen it in the console,
        // then re-run setup. docs/health-consent-gate.md, "Schema v31".
        { key: "source_table", type: "enum", elements: ["sets", "sessions", "sick_days"], required: true },
        { key: "source_id", type: "string", size: 36, required: true },
        // The values held. Each is null when the source row had none, and the
        // sizes match the columns they came from (sessions.notes is the
        // longest note, 1000). A hold with all four null is never written.
        { key: "notes", type: "string", size: 1000, required: false },
        { key: "video_file_id", type: "string", size: 64, required: false },
        { key: "video_poster_id", type: "string", size: 36, required: false },
        { key: "video_proxy_id", type: "string", size: 36, required: false },
        { key: "held_at", type: "datetime", required: true },
      ],
      indexes: [
        // The sync lists one athlete's holds to restore them, and DSAR finds
        // a person's rows by it (scripts/dsar/collect.ts).
        { key: "idx_athlete", type: "key", columns: ["athlete_id"] },
        // Not unique, on purpose. A row's own hold has the row's id, but a row
        // written again while that hold waited gets a second hold under a
        // derived id, so neither value is overwritten or left visible
        // (appwrite/documents/health-sync.ts `ensureHold`). Cascading a deleted
        // set's holds, and the sync, find them by this.
        { key: "idx_source", type: "key", columns: ["source_table", "source_id"] },
      ],
    },

    // v32 (early-access requests from the public page). One table, appended
    // last and self-contained like v25 to v29: nothing above changed for it, so
    // applying it rewrites no existing row. docs/early-access.md.
    {
      id: "early_access_requests",
      name: "Early-access requests",
      purpose:
        "Someone asked for founding-coach access on the public page: the address they gave, the optional athlete band, which form it came from, when, and the exact promise the form made when they sent it. One row per address: the row id is derived from the address, so a second request from the same address is a conflict, not a second row and not a second email. Also carries where each of the two emails (the auto-reply to them, the notification to Joey) got to, so the dashboard can flag one that did not go and resend it. Written only server side with the API key; no session reads it. Shown to Joey alone, in the tailnet-only dashboard.",
      rowSecurity: true,
      // Server-only, and server-only harder than most: this is a list of
      // strangers' email addresses. No table-level permission and no row grants a
      // read (policy.ts earlyAccessPermissions), so the public route (create),
      // the dashboard (read, resend, delete) and nothing else touch it.
      permissions: [],
      columns: [
        // The address as normalised (trimmed, lower-cased) by parseLead. 254 is
        // the longest an address can be (RFC 5321 path limit). Also the only
        // contact detail stored: no name, no IP, no user agent.
        { key: "email", type: "string", size: 254, required: true },
        // Optional context the form asks for. Dropped, not refused, when the
        // value is not one of these (leads.ts), so the enum never rejects a row.
        { key: "athletes", type: "enum", elements: ["1-5", "6-15", "16-30", "30+"], required: false },
        // Which form on the public site sent it (hero, about, pricing, ...).
        // Matches the same pattern parseLead enforces: lowercase and hyphens.
        { key: "source", type: "string", size: 24, required: true },
        { key: "created_at", type: "datetime", required: true },
        // The consent record: a version id and the words the form showed. The
        // text is stored rather than looked up by version so the record stays
        // true after the form's wording changes. lib/marketing/leads.ts
        // EARLY_ACCESS_CONSENT is the one source for both the form and this.
        { key: "consent_version", type: "string", size: 16, required: true },
        { key: "consent_text", type: "string", size: 300, required: true },
        // Where each email got to. Optional with a default of "pending" because
        // Appwrite forbids defaulting a required column; the writer sends
        // "pending" explicitly. "pending" older than a couple of minutes means
        // the request died between the write and the send, and the dashboard
        // treats it as not sent.
        { key: "reply_status", type: "enum", elements: ["pending", "sent", "failed"], required: false, default: "pending" },
        { key: "reply_at", type: "datetime", required: false },
        { key: "notify_status", type: "enum", elements: ["pending", "sent", "failed"], required: false, default: "pending" },
        { key: "notify_at", type: "datetime", required: false },
        // A short class of the last failure ("not-configured", "timeout",
        // "http-422"), never a provider message: those can quote the address.
        { key: "email_error", type: "string", size: 40, required: false },
        // Send attempts so far, across the public route and the dashboard's
        // resend button. Bounds how often a re-submit may retry a failed send.
        { key: "email_attempts", type: "integer", required: false, default: 0, min: 0, max: 100 },
      ],
      indexes: [
        // The dashboard lists newest first, and the hourly cap counts by time.
        { key: "idx_created", type: "key", columns: ["created_at"], orders: ["desc"] },
        // "Which requests have an email that did not go".
        { key: "idx_reply_status", type: "key", columns: ["reply_status"] },
        { key: "idx_notify_status", type: "key", columns: ["notify_status"] },
      ],
    },

    // v34 (email notifications). Two tables, appended last and self-contained
    // like v25 to v32: nothing above changed for them, so applying them
    // rewrites no existing row. NOT APPLIED. docs/email-notifications.md and
    // the design in SticksNBoulders HQ Resources, "Email Notifications Design".
    {
      id: "email_prefs",
      name: "Email preferences",
      purpose:
        "Which emails a user has switched off: one row per user, the row id IS the user id. A missing row means every switch is on, so there is no backfill and no write at signup; a row exists only once somebody has changed a switch, in Me or through the signed link in an email. Written only server side with the API key (POST/PUT /api/email-prefs and the unsubscribe route), user from the JWT or the signed token; read by its owner alone. The flusher reads it again at send time, so a switch turned off inside a batching window still suppresses the email.",
      rowSecurity: true,
      // Server-only, like consents and push_subscriptions: a session that
      // could write a row here could switch off somebody else's emails, or
      // switch them back on after they opted out. The owner can read theirs.
      permissions: [],
      columns: [
        { key: "user_id", type: "string", size: 36, required: true },
        // The master switch. false stops every email below. Optional with a
        // default of on, because Appwrite forbids defaulting a required column;
        // the writer sends every switch explicitly, so the default only matters
        // to a row written around it.
        { key: "email_on", type: "boolean", required: false, default: true },
        // Per kind group. Coach side: an athlete joined with the coach's code,
        // an athlete finished a session, clips are ready to review.
        { key: "em_access_redeemed", type: "boolean", required: false, default: true },
        { key: "em_workout_completed", type: "boolean", required: false, default: true },
        { key: "em_clips_ready", type: "boolean", required: false, default: true },
        // Athlete side: the coach changed the program, the weekly summary (on
        // by default, skipped for a week with no finished session, and carrying
        // no promotion: design G4), a coach comment on a clip.
        { key: "em_program_updated", type: "boolean", required: false, default: true },
        { key: "em_weekly_summary", type: "boolean", required: false, default: true },
        { key: "em_comment", type: "boolean", required: false, default: true },
        // A reply in a clip thread, either direction. Role is a relationship,
        // not an account type, so this one switch serves both.
        { key: "em_thread_reply", type: "boolean", required: false, default: true },
        { key: "updated_at", type: "datetime", required: true },
        // Which door the last change came through. "admin" is for a change an
        // operator makes by hand, such as a DSAR objection handled outside the app.
        { key: "updated_via", type: "enum", elements: ["settings", "link", "admin"], required: false },
      ],
      indexes: [
        // One row per user. The row id is the user id as well, so this is the
        // backstop for a row written around the helper, and what DSAR reads.
        { key: "idx_user_id", type: "unique", columns: ["user_id"] },
      ],
    },

    {
      id: "email_outbox",
      name: "Email outbox",
      purpose:
        "One row per planned email to one recipient: what kind, for whom (a user id, never an address), about which set, session, program or week, when it is due, and where it got to. Producers write a row and nothing else; one flusher on forge resolves the address, re-checks preferences and consent, renders, sends and records the outcome. No address, no name and no comment text is stored here, so an export of it shows only ids and timings. The row id is derived from the batch (kind, subject, recipient, seq), so a replayed event is a conflict, not a second email. Written only server side with the API key; no session reads it. Rows that are over are pruned after 90 days.",
      rowSecurity: true,
      // Server-only in every direction, the recipient included: a row a
      // session could create is an email it could make us send, to anyone.
      permissions: [],
      columns: [
        { key: "kind", type: "enum", elements: ["access_redeemed", "welcome", "program_updated", "workout_completed", "weekly_summary", "clips_ready", "thread"], required: true },
        // Who it goes to. 36 because that is an Appwrite id. Never an address.
        { key: "recipient_id", type: "string", size: 36, required: true },
        // What it is about, by kind: a set, session, program, code hash or the
        // London Monday of a week. The batch key with kind, recipient and seq.
        { key: "subject_id", type: "string", size: 36, required: true },
        // Optional second id, e.g. the week published, or the athlete who
        // joined, so wording can be chosen without a second lookup.
        { key: "ref_id", type: "string", size: 36, required: false },
        // The batch number within (kind, subject, recipient). Starts at 1.
        { key: "seq", type: "integer", required: true, min: 1, max: 100000 },
        { key: "status", type: "enum", elements: ["pending", "sending", "sent", "skipped", "failed"], required: true },
        // Not before this time.
        { key: "due_at", type: "datetime", required: true },
        // The window the email covers, in Appwrite's own clock ($createdAt),
        // so a move to Appwrite Cloud needs no skew margin.
        { key: "since", type: "datetime", required: false },
        { key: "cutoff", type: "datetime", required: false },
        // Send attempts so far. The flusher gives up (failed) at 5.
        { key: "attempts", type: "integer", required: false, default: 0, min: 0, max: 100 },
        // Why a row was not sent: opted-out, no-consent, unlinked, empty, late,
        // capped, not-allowed, no-address, no-content. A short class, never a
        // provider message, which can quote an address.
        { key: "skip_reason", type: "string", size: 40, required: false },
        { key: "claimed_at", type: "datetime", required: false },
        { key: "sent_at", type: "datetime", required: false },
        // Resend's message id. Not personal data.
        { key: "provider_id", type: "string", size: 64, required: false },
      ],
      indexes: [
        // The flusher: "what is pending and due".
        { key: "idx_status_due", type: "key", columns: ["status", "due_at"] },
        // Producers: "is a window already open for this batch".
        { key: "idx_batch", type: "key", columns: ["kind", "subject_id", "recipient_id", "seq"] },
        // DSAR and the per-recipient daily cap read by recipient.
        { key: "idx_recipient", type: "key", columns: ["recipient_id"] },
      ],
    },
  ],

  buckets: [
    {
      id: "set_videos",
      name: "Set videos",
      purpose:
        "A clip attached to one logged set. The highest-value thing in the product -- neither RTS nor Excel does it -- and the reason the essay-length WhatsApp message disappears: the set already carries load, reps, RPE and notes, so the context writes itself.",
      // Per file, like row security on a table: the reader differs per clip.
      // An athlete's video is theirs and their circle's, never the roster's.
      fileSecurity: true,
      permissions: [perm.createUsers],
      /**
       * Tracks `_APP_STORAGE_LIMIT` on the instance, which is the hard ceiling
       * -- Appwrite rejects a bucket asking for more than the instance allows.
       *
       * It was 30,000,000 (Appwrite's default) until 15 Sep 2026, which is not
       * enough for a 60-second 1080p phone clip. Joey raised the instance to
       * 200MB when uploads moved to the NAS, so this follows. Client-side
       * compression at Order 31 should bring real clips far below it; this is
       * the ceiling, not the target.
       *
       * If a bucket create or update starts failing with "Invalid
       * maximumFileSize", the instance limit moved and this is what has to
       * change.
       */
      maximumFileSizeBytes: 200_000_000,
      // What a phone camera produces. Deliberately narrow: an athlete who
      // manages to attach a PDF has found a bug, not a feature.
      allowedFileExtensions: ["mp4", "mov", "m4v", "webm"],
      // Video is already compressed; gzip over it burns CPU at both ends to
      // save nothing.
      compression: "none",
      /**
       * Both off deliberately. Appwrite skips encryption above 20MB, so
       * turning it on would encrypt short clips and silently not long ones --
       * a guarantee that holds only sometimes is worse than none. Antivirus
       * needs ClamAV running beside the instance, which this one does not
       * have, and claiming it here would make every apply report drift it
       * cannot fix.
       */
      encryption: false,
      antivirus: false,
    },
    {
      id: "avatars",
      name: "Avatars",
      purpose:
        "Profile pictures, coaches and athletes alike. Seen by the owner and their circle -- the same audience as the profile row that points at the file -- so a coach sees each athlete's face in the rail, the roster and the queue.",
      // Per file, for the reason every bucket and table here is: the reader
      // differs per file. A bucket-wide read would put every user's face in
      // front of every signed-in stranger.
      fileSecurity: true,
      permissions: [perm.createUsers],
      /**
       * 2MB, and real files are a small fraction of it. The browser crops to a
       * square and re-encodes at 512px before uploading (lib/profile/avatar.ts),
       * which lands around 20-80KB. The cap is what stops a client that skips
       * that step from parking a 12MP original here.
       */
      maximumFileSizeBytes: 2_000_000,
      // What the browser re-encodes to. Never HEIC or PNG: those are inputs,
      // and nothing is uploaded without being redrawn first.
      allowedFileExtensions: ["webp", "jpg", "jpeg"],
      // Already compressed.
      compression: "none",
      /**
       * Encrypted, unlike clips, because here the guarantee actually holds:
       * Appwrite skips encryption above 20MB and this bucket refuses anything
       * over 2MB, so every file is covered. It is a face, which is the most
       * identifying thing the product stores.
       */
      encryption: true,
      // No ClamAV beside the instance. Same reason as the clips.
      antivirus: false,
    },
    {
      id: "set_video_posters",
      name: "Set video posters",
      purpose:
        "One small still per clip, so a logged set, a History row and the coach's clip lists can show a thumbnail instead of a bare camera icon (F12, athlete feedback: \"No preview in sets like thumbnail\"). Grabbed on the phone at upload; backfilled for older clips by npm run clips:posters.",
      // Per file, and stamped exactly like the clip it was taken from
      // (`posterPermissions` is `videoPermissions`): a frame of a clip is the
      // clip's to show, to the athlete and their circle, nobody else.
      fileSecurity: true,
      permissions: [perm.createUsers],
      /**
       * 1MB, and real files are a small fraction of it: a 320px-wide WebP or
       * JPEG frame lands around 10-40KB. The cap is what stops a client that
       * skips the resize from parking a full-resolution frame grab here.
       */
      maximumFileSizeBytes: 1_000_000,
      // What the phone's canvas encodes to (WebP, JPEG where it cannot) and
      // what the backfill's ffmpeg writes (JPEG). No PNG: a lossless 320px
      // frame is ten times the bytes for nothing a thumbnail can show.
      allowedFileExtensions: ["webp", "jpg", "jpeg"],
      // Already compressed.
      compression: "none",
      /**
       * Encrypted, like avatars and unlike clips, because here the guarantee
       * holds for every file: Appwrite skips encryption above 20MB and this
       * bucket refuses anything over 1MB. It is a frame of the athlete, as
       * revealing as the clip's first second.
       */
      encryption: true,
      // No ClamAV beside the instance. Same reason as the clips.
      antivirus: false,
    },
    {
      id: "set_video_proxies",
      name: "Set video proxies",
      purpose:
        "A normalised copy of each clip -- H.264, at most 1080p and 60fps, moov atom first -- made beside the instance by npm run clips:proxies, so a coach on any browser can start an iPhone HEVC clip at once instead of waiting on 100-150MB of a codec it may not decode (docs/video-proxy.md).",
      // Per file, stamped exactly like the clip it was made from
      // (`proxyPermissions` is `videoPermissions`): the same footage, so the
      // same audience.
      fileSecurity: true,
      // No create for anyone. Unlike the clip and poster buckets, nothing a
      // session does ever writes here: only the worker, with the API key,
      // which Appwrite does not hold to bucket permissions. So no session can
      // plant a file at a clip's proxy id for the worker to find.
      permissions: [],
      // The clip bucket's ceiling, and for the same reason: it tracks
      // `_APP_STORAGE_LIMIT`. A proxy is far smaller than its original -- 10
      // Mbps peak is about 75MB a minute at worst -- so this is never the cap
      // a real one meets.
      maximumFileSizeBytes: 200_000_000,
      // What the worker writes. Nothing else belongs here.
      allowedFileExtensions: ["mp4"],
      // Already compressed.
      compression: "none",
      /**
       * Off, as for clips. Appwrite skips encryption above 20MB, and a
       * minute of proxy is over that, so turning it on would encrypt short
       * proxies and silently not long ones.
       */
      encryption: false,
      // No ClamAV beside the instance. Same reason as the clips.
      antivirus: false,
    },
  ],
} as const;

export const TABLES = Object.fromEntries(schema.tables.map((t) => [t.id, t.id])) as Record<
  (typeof schema.tables)[number]["id"],
  string
>;
