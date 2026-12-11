import { circleTeamId } from "./circle";
import {
  POLICIES,
  SERVER_ONLY_TABLES,
  USER_WRITABLE_TABLES,
  exercisePermissions,
  writtenByServer,
  writtenByUser,
} from "./policy";
import {
  VALIDATED_TABLES,
  authenticRows,
  cascadeFor,
  contentProblem,
  expectedStamp,
  isAuthentic,
  ownerProof,
  verdictFor,
} from "./provenance";

const A = "athlete_a";
const B = "athlete_b";
const C = "coach_c";

/** What every session may stamp, and what the forgeries in the finding used. */
const EVERYONE = ['read("users")'];

const stamped = (tableId: string, data: Record<string, unknown>, $id = "row") => ({
  $id,
  ...data,
  $permissions: expectedStamp(tableId, { $id, ...data })!,
});

describe("the proof of authorship", () => {
  it.each([
    ["profiles", { user_id: A }, writtenByUser(A)],
    ["exercises", { owner_id: A, is_global: false }, writtenByUser(A)],
    ["exercises", { is_global: true }, writtenByServer()],
    ["sessions", { athlete_id: A }, writtenByUser(A)],
    ["sets", { athlete_id: A }, writtenByUser(A)],
    ["bodyweight_entries", { athlete_id: A }, writtenByUser(A)],
    ["sick_days", { athlete_id: A }, writtenByUser(A)],
    ["set_reviews", { athlete_id: A, coach_id: C }, writtenByUser(C)],
    ["set_comments", { athlete_id: A, author_id: C }, writtenByUser(C)],
    ["comment_reactions", { athlete_id: A, author_id: C }, writtenByUser(C)],
  ])("%s: is a permission the policy stamps, so an honest write always carries it", (table, row, proof) => {
    expect(ownerProof(table, row)).toEqual([proof]);
    expect(expectedStamp(table, row)).toContain(proof);
  });

  it("is a role only the named owner holds, never one every session has", () => {
    for (const table of USER_WRITABLE_TABLES) {
      const row = { user_id: A, owner_id: A, athlete_id: A, coach_id: C, author_id: C, is_global: false };
      for (const proof of ownerProof(table, row)!) {
        expect(proof).toMatch(/^update\("user:/);
        expect(proof).not.toMatch(/"(users|any|guests)"/);
      }
    }
    // The library's proof is a team nobody is in.
    expect(ownerProof("exercises", { is_global: true })).toEqual(['update("team:library")']);
  });

  it("names the author on a comment and the coach on a review, not the athlete the row is about", () => {
    expect(ownerProof("set_comments", { athlete_id: A, author_id: C })).toEqual([writtenByUser(C)]);
    expect(ownerProof("set_reviews", { athlete_id: A, coach_id: C })).toEqual([writtenByUser(C)]);
  });

  it("is empty for a server-only table, where no session can write at all", () => {
    for (const table of SERVER_ONLY_TABLES) expect(ownerProof(table, { athlete_id: A })).toEqual([]);
  });

  it("expects a consent row to carry its owner's read and nothing else (v28)", () => {
    expect(expectedStamp("consents", { user_id: A, kind: "health" })).toEqual([`read("user:${A}")`]);
    expect(expectedStamp("consents", { kind: "health" })).toBeNull();
  });

  it("is null for a row with no owner, and for a table it does not know", () => {
    expect(ownerProof("sets", {})).toBeNull();
    expect(ownerProof("widgets", { athlete_id: A })).toBeNull();
  });
});

describe("isAuthentic", () => {
  it("trusts every row the write helper would produce", () => {
    expect(isAuthentic("profiles", stamped("profiles", { user_id: A }, A))).toBe(true);
    expect(isAuthentic("exercises", stamped("exercises", { owner_id: A, is_global: false }))).toBe(true);
    expect(isAuthentic("exercises", stamped("exercises", { is_global: true }))).toBe(true);
    expect(isAuthentic("sets", stamped("sets", { athlete_id: A }))).toBe(true);
    expect(isAuthentic("set_reviews", stamped("set_reviews", { athlete_id: A, coach_id: C }))).toBe(true);
    expect(isAuthentic("set_comments", stamped("set_comments", { athlete_id: A, author_id: C }))).toBe(true);
    expect(isAuthentic("set_comments", stamped("set_comments", { athlete_id: A, author_id: A }))).toBe(true);
  });

  describe("rejects every forgery in the finding", () => {
    it("a set under A's id with a 400kg e1RM, stamped for everyone", () => {
      expect(isAuthentic("sets", { $id: "f", athlete_id: A, e1rm_kg: 400, $permissions: EVERYONE })).toBe(false);
    });

    it("a session and a weigh-in under A's id", () => {
      expect(isAuthentic("sessions", { $id: "f", athlete_id: A, $permissions: EVERYONE })).toBe(false);
      expect(isAuthentic("bodyweight_entries", { $id: "f", athlete_id: A, $permissions: EVERYONE })).toBe(false);
    });

    it("a call-in sick under A's id, which would put A off sick on the Roster (F31)", () => {
      expect(isAuthentic("sick_days", { $id: "f", athlete_id: A, starts_on: "2026-11-27", ends_on: "2026-11-27", $permissions: EVERYONE })).toBe(false);
    });

    it("a custom exercise with owner_id A", () => {
      expect(isAuthentic("exercises", { $id: "f", owner_id: A, is_global: false, $permissions: EVERYONE })).toBe(false);
    });

    it("a library exercise a stranger wrote, which carries the exact stamp a seeded one used to", () => {
      expect(isAuthentic("exercises", { $id: "f", is_global: true, $permissions: EVERYONE })).toBe(false);
      // The old library stamp. Seeded rows are re-stamped by exercises:seed.
      expect(exercisePermissions({ athleteId: "library", isGlobal: true })).not.toEqual(EVERYONE);
    });

    it("a comment on A's set claiming to be the coach's words", () => {
      expect(
        isAuthentic("set_comments", { $id: "f", athlete_id: A, author_id: C, $permissions: EVERYONE }),
      ).toBe(false);
    });

    it("a review claiming the coach cleared A's clip -- by a stranger, or by A with his own circle", () => {
      expect(isAuthentic("set_reviews", { $id: "f", athlete_id: A, coach_id: C, $permissions: EVERYONE })).toBe(false);
      const byAthlete = {
        $id: "f",
        athlete_id: A,
        coach_id: C,
        $permissions: [`read("team:${circleTeamId(A)}")`, writtenByUser(A), `delete("user:${A}")`],
      };
      expect(isAuthentic("set_reviews", byAthlete)).toBe(false);
    });
  });

  describe("and the two the finding had not asserted yet", () => {
    it("A's own set relabelled with B's id: A's stamp no longer proves B wrote it", () => {
      const relabelled = { ...stamped("sets", { athlete_id: A }), athlete_id: B };
      expect(isAuthentic("sets", relabelled)).toBe(false);
    });

    it("a profile squatted at a new user's id before they onboard", () => {
      expect(isAuthentic("profiles", { $id: B, user_id: B, $permissions: EVERYONE })).toBe(false);
      // Correctly stamped by A, but sitting at B's id: still a squat.
      expect(isAuthentic("profiles", { ...stamped("profiles", { user_id: A }, A), $id: B })).toBe(false);
    });
  });

  it("takes any row in a server-only table at face value", () => {
    expect(isAuthentic("stats_rollups", { $id: "r", athlete_id: A, $permissions: EVERYONE })).toBe(true);
  });

  it("trusts nothing it does not understand", () => {
    expect(isAuthentic("sets", { $id: "r", $permissions: [writtenByUser(A)] })).toBe(false);
    expect(isAuthentic("widgets", { $id: "r", athlete_id: A, $permissions: [writtenByUser(A)] })).toBe(false);
    expect(isAuthentic("sets", { $id: "r", athlete_id: A, $permissions: "not an array" })).toBe(false);
    expect(isAuthentic("sets", { $id: "r", athlete_id: A })).toBe(false);
  });

  it("ignores extra permissions: a leak is the stamp scan's business, not a forgery", () => {
    const row = stamped("sets", { athlete_id: A });
    expect(isAuthentic("sets", { ...row, $permissions: [...row.$permissions, ...EVERYONE] })).toBe(true);
  });

  it("filters a page, keeping order", () => {
    const real1 = stamped("sets", { athlete_id: A }, "1");
    const forged = { $id: "2", athlete_id: A, $permissions: EVERYONE };
    const real2 = stamped("sets", { athlete_id: A }, "3");
    expect(authenticRows("sets", [real1, forged, real2]).map((r) => r.$id)).toEqual(["1", "3"]);
  });
});

describe("the validator's verdict", () => {
  it("acts only on tables a session can write, so a bug cannot reach a server-only row", () => {
    expect(VALIDATED_TABLES).toEqual(USER_WRITABLE_TABLES);
    for (const table of SERVER_ONLY_TABLES) {
      expect(verdictFor(table, { $id: "r", athlete_id: A, $permissions: EVERYONE }).action).toBe("skip");
    }
    expect(verdictFor("widgets", { $id: "r", athlete_id: A, $permissions: EVERYONE }).action).toBe("skip");
  });

  it("keeps every row the write helper would produce", () => {
    expect(verdictFor("sets", stamped("sets", { athlete_id: A })).action).toBe("keep");
    // A set carrying the athlete's note (F11) is judged on its stamp like any other.
    expect(verdictFor("sets", stamped("sets", { athlete_id: A, notes: "Hip pinched" })).action).toBe("keep");
    expect(verdictFor("exercises", stamped("exercises", { is_global: true })).action).toBe("keep");
    expect(verdictFor("set_comments", stamped("set_comments", { athlete_id: A, author_id: A })).action).toBe("keep");
    expect(verdictFor("profiles", stamped("profiles", { user_id: A }, A)).action).toBe("keep");
  });

  it("deletes a row whose owner did not write it, and says which proof was missing", () => {
    const verdict = verdictFor("sets", { $id: "f", athlete_id: A, $permissions: EVERYONE });
    expect(verdict.action).toBe("delete");
    expect(verdict.reason).toContain(writtenByUser(A));
  });

  it("deletes a relabelled set and a squatted profile", () => {
    expect(verdictFor("sets", { ...stamped("sets", { athlete_id: A }), athlete_id: B }).action).toBe("delete");
    expect(verdictFor("profiles", { $id: B, user_id: B, $permissions: EVERYONE }).action).toBe("delete");
    expect(verdictFor("profiles", { ...stamped("profiles", { user_id: A }, A), $id: B }).action).toBe("delete");
  });

  it("keeps a row written before a policy change, as long as its owner wrote it", () => {
    // A set stamped the way an older policy did: owner proof present, circle
    // read missing. Drift for the stamp scan to report, not a forgery.
    const legacy = { $id: "old", athlete_id: A, $permissions: [`read("user:${A}")`, writtenByUser(A)] };
    expect(verdictFor("sets", legacy).action).toBe("keep");
  });

  it("never deletes a row it cannot place: no owner, no verdict", () => {
    expect(verdictFor("sets", { $id: "r", $permissions: EVERYONE }).action).toBe("skip");
    expect(verdictFor("exercises", { $id: "r", is_global: false, $permissions: EVERYONE }).action).toBe("skip");
  });

  it("agrees with isAuthentic on every writable table, so readers and the Function hide the same rows", () => {
    const rows: Array<[string, Record<string, unknown>]> = [
      ["sets", stamped("sets", { athlete_id: A })],
      ["sets", { $id: "f", athlete_id: A, $permissions: EVERYONE }],
      ["exercises", stamped("exercises", { is_global: true })],
      ["exercises", { $id: "f", is_global: true, $permissions: EVERYONE }],
      ["set_reviews", { $id: "f", athlete_id: A, coach_id: C, $permissions: EVERYONE }],
      ["profiles", { $id: B, user_id: B, $permissions: EVERYONE }],
    ];
    for (const [table, row] of rows) {
      expect(verdictFor(table, row).action === "keep", `${table} ${row.$id}`).toBe(isAuthentic(table, row));
    }
  });
});

describe("expectedStamp", () => {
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

  it("knows every policy table and nothing else", () => {
    // access_codes (v29) takes no owner: its stamp is empty for every row.
    for (const table of Object.keys(POLICIES).filter((t) => t !== "access_codes" && t !== "early_access_requests" && t !== "email_outbox")) expect(expectedStamp(table, {}), table).toBeNull();
    expect(expectedStamp("access_codes", {})).toEqual([]);
    // early_access_requests (v32) likewise: an empty stamp for every row.
    expect(expectedStamp("early_access_requests", {})).toEqual([]);
    expect(ownerProof("early_access_requests", {})).toEqual([]);
    // email_outbox (v34) likewise; email_prefs (v34) is stamped for its owner.
    expect(expectedStamp("email_outbox", {})).toEqual([]);
    expect(expectedStamp("email_prefs", { user_id: A })).toEqual([`read("user:${A}")`]);
    expect(expectedStamp("email_prefs", {})).toBeNull();
    expect(expectedStamp("widgets", { athlete_id: A })).toBeNull();
  });

  it("stamps a program row for its coach, its athlete and the athlete's circle, and a template for the coach alone", () => {
    expect(expectedStamp("program_days", { coach_id: C, athlete_id: A })).toEqual([
      `read("user:${C}")`,
      `read("user:${A}")`,
      `read("team:${circleTeamId(A)}")`,
    ]);
    expect(expectedStamp("programs", { coach_id: C, athlete_id: null })).toEqual([`read("user:${C}")`]);
    expect(expectedStamp("programs", { coach_id: C })).toEqual([`read("user:${C}")`]);
  });

  it("reports a row missing its owner rather than guessing", () => {
    expect(expectedStamp("sets", { athlete_id: "" })).toBeNull();
  });
});

describe("reactions (F25)", () => {
  const reaction = (over: Record<string, unknown> = {}) =>
    stamped("comment_reactions", { comment_id: "c1", set_id: "s1", athlete_id: A, author_id: A, emoji: "👍", ...over });

  it("trusts a reaction its author stamped, and not one claiming somebody else reacted", () => {
    expect(isAuthentic("comment_reactions", reaction())).toBe(true);
    // B, writing "A reacted 👍" to his coach's comment, stamped for everyone.
    expect(
      isAuthentic("comment_reactions", { $id: "f", comment_id: "c1", athlete_id: A, author_id: A, emoji: "👍", $permissions: EVERYONE }),
    ).toBe(false);
  });

  it("keeps each of the six, exactly as stored", () => {
    for (const emoji of ["👍", "💪", "🔥", "❤️", "😂", "❓"]) {
      expect(verdictFor("comment_reactions", reaction({ emoji })).action, emoji).toBe("keep");
      expect(contentProblem("comment_reactions", { emoji })).toBeNull();
    }
  });

  it("deletes anything else, even when its own author stamped it", () => {
    // Written around the helper: the stamp is honest, the value is not one of Joey's.
    for (const emoji of ["🍆", "❤", "👍👍", "", null, undefined, 1]) {
      const verdict = verdictFor("comment_reactions", reaction({ emoji }));
      expect(verdict.action, String(emoji)).toBe("delete");
      expect(verdict.reason).toMatch(/not one of/);
    }
  });

  it("judges authorship first: a forgery is deleted for its stamp, whatever its emoji", () => {
    const verdict = verdictFor("comment_reactions", { $id: "f", athlete_id: A, author_id: C, emoji: "👍", $permissions: EVERYONE });
    expect(verdict.action).toBe("delete");
    expect(verdict.reason).toContain(writtenByUser(C));
  });

  it("checks content on reactions and sick ranges only, so no other table's honest rows are touched", () => {
    expect(contentProblem("set_comments", { body: "🍆" })).toBeNull();
    expect(contentProblem("sets", {})).toBeNull();
  });
});

describe("thread read marks (F26)", () => {
  const mark = (over: Record<string, unknown> = {}) =>
    stamped("thread_reads", { coach_id: C, athlete_id: A, set_id: "s1", last_read_at: "2026-11-01T10:00:00.000Z", ...over });

  it("trusts a mark its coach stamped", () => {
    expect(isAuthentic("thread_reads", mark())).toBe(true);
    expect(verdictFor("thread_reads", mark()).action).toBe("keep");
    expect(ownerProof("thread_reads", mark())).toEqual([writtenByUser(C)]);
  });

  it("deletes one planted in the coach's name, which would silence his badge", () => {
    // A, stamping what he holds, or anyone stamping read(users).
    const forged = { $id: "f", coach_id: C, athlete_id: A, set_id: "s1", last_read_at: "2030-01-01T00:00:00.000Z" };
    for (const $permissions of [EVERYONE, [writtenByUser(A), `read("user:${A}")`]]) {
      const row = { ...forged, $permissions };
      expect(isAuthentic("thread_reads", row)).toBe(false);
      const verdict = verdictFor("thread_reads", row);
      expect(verdict.action).toBe("delete");
      expect(verdict.reason).toMatch(/coach/);
    }
  });

  it("is validated, since a session writes it, and cascades from nothing", () => {
    expect(VALIDATED_TABLES).toContain("thread_reads");
    expect(cascadeFor("thread_reads", mark())).toBeNull();
    expect(contentProblem("thread_reads", mark())).toBeNull();
  });
});

describe("sick days (F31)", () => {
  const day = (over: Record<string, unknown> = {}) =>
    stamped("sick_days", { athlete_id: A, starts_on: "2026-11-27", ends_on: "2026-11-29", note: "Flu", created_at: "2026-11-27T08:00:00.000Z", ...over });

  it("trusts a call-in its athlete stamped, and keeps it", () => {
    expect(isAuthentic("sick_days", day())).toBe(true);
    expect(verdictFor("sick_days", day()).action).toBe("keep");
    expect(ownerProof("sick_days", day())).toEqual([writtenByUser(A)]);
  });

  it("deletes one written in A's name by anybody else, whatever it stamps", () => {
    const forged = { $id: "f", athlete_id: A, starts_on: "2026-11-27", ends_on: "2026-11-27" };
    // A stranger stamping what every session holds, and B stamping his own role.
    for (const $permissions of [EVERYONE, [writtenByUser(B), `read("user:${B}")`]]) {
      const verdict = verdictFor("sick_days", { ...forged, $permissions });
      expect(verdict.action).toBe("delete");
      expect(verdict.reason).toContain(writtenByUser(A));
    }
  });

  it("is validated, since a session writes it, and cascades from nothing", () => {
    expect(VALIDATED_TABLES).toContain("sick_days");
    expect(cascadeFor("sick_days", day())).toBeNull();
  });

  it("deletes a call-in its athlete did write but that is not a range, because it would silence her missed sessions", () => {
    expect(contentProblem("sick_days", day())).toBeNull();
    const backwards = day({ starts_on: "2026-11-29", ends_on: "2026-11-27" });
    expect(contentProblem("sick_days", backwards)).toMatch(/before/);
    expect(verdictFor("sick_days", backwards)).toMatchObject({ action: "delete" });
    const forever = day({ ends_on: "2062-11-27" });
    expect(verdictFor("sick_days", forever)).toMatchObject({ action: "delete" });
    expect(verdictFor("sick_days", forever).reason).toMatch(/longer than 31 days/);
    // Not a day at all: the shape is right and the date is not (it would roll over into 2027).
    expect(verdictFor("sick_days", day({ starts_on: "2026-13-45", ends_on: "2026-13-45" }))).toMatchObject({ action: "delete" });
  });

  it("judges authorship before content, as for a reaction", () => {
    const verdict = verdictFor("sick_days", { $id: "f", athlete_id: A, starts_on: "2062-01-01", ends_on: "2026-01-01", $permissions: EVERYONE });
    expect(verdict.reason).toContain(writtenByUser(A));
  });
});

describe("the validator's cascade", () => {
  it("takes a deleted comment's reactions, by the comment's own id", () => {
    expect(cascadeFor("set_comments", { $id: "c1", author_id: C })).toEqual({
      tableId: "comment_reactions",
      column: "comment_id",
      value: "c1",
    });
  });

  it("cascades from nothing else, and never without an id", () => {
    for (const table of [...USER_WRITABLE_TABLES, ...SERVER_ONLY_TABLES].filter((t) => t !== "set_comments")) {
      expect(cascadeFor(table, { $id: "r" }), table).toBeNull();
    }
    expect(cascadeFor("set_comments", {})).toBeNull();
    expect(cascadeFor("set_comments", { $id: "" })).toBeNull();
  });
});

describe("an access code row (v29)", () => {
  const code = { $id: "EA-4F7K2X9M", coach_id: C, claimed_by: A, uses: 1 };

  it("expects an empty stamp, whoever the row names", () => {
    // Unlike every table above it, the stamp does not depend on a column: the
    // policy grants nobody anything.
    expect(expectedStamp("access_codes", code)).toEqual([]);
    expect(expectedStamp("access_codes", { $id: "EA-4F7K2X9M" })).toEqual([]);
  });

  it("needs no proof of authorship, because no session can write the table", () => {
    expect(ownerProof("access_codes", code)).toEqual([]);
    expect(isAuthentic("access_codes", { ...code, $permissions: [] })).toBe(true);
  });

  it("reports a row carrying any grant as drift from the empty stamp", () => {
    // What a write around the helper would leave: a code its coach can read.
    const grant = [`read("user:${C}")`];
    expect(expectedStamp("access_codes", code)).not.toEqual(grant);
  });

  it("is never acted on by the validator, which only touches tables a session can write", () => {
    expect(verdictFor("access_codes", { ...code, $permissions: EVERYONE }).action).toBe("skip");
  });
});
