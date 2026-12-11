import { circleTeamId } from "./circle";
import {
  bodyweightPermissions,
  exercisePermissions,
  invitePermissions,
  accessCodePermissions,
  earlyAccessPermissions,
  emailOutboxPermissions,
  emailPrefsPermissions,
  linkPermissions,
  LIBRARY_TEAM_ID,
  POLICIES,
  PROGRAM_TABLES,
  programPermissions,
  profilePermissions,
  commentPermissions,
  consentPermissions,
  reactionPermissions,
  referenceMaxPermissions,
  reviewPermissions,
  videoPermissions,
  rollupPermissions,
  sessionPermissions,
  setPermissions,
  sickDayPermissions,
  threadReadPermissions,
  SERVER_ONLY_TABLES,
  USER_WRITABLE_TABLES,
  writtenByServer,
  writtenByUser,
} from "./policy";

const ATHLETE = "athlete_joey";
const COACH = "coach_ruairi";
const STRANGER = "athlete_sam";
const circle = circleTeamId(ATHLETE);

/** Every athlete-owned table shares one policy. Proving it once per table. */
const OWNED = [
  ["profiles", profilePermissions],
  ["sessions", sessionPermissions],
  ["sets", setPermissions],
  ["stats_rollups", rollupPermissions],
  // A weigh-in is the athlete's own record of their own body. The coach
  // reading it is the whole feature; the coach not writing it is the same rule
  // as everywhere else, because a coach who could edit a bodyweight could edit
  // a DOTS score.
  ["bodyweight_entries", bodyweightPermissions],
  // F31: an athlete's own statement about their own body, as a weigh-in is.
  ["sick_days", sickDayPermissions],
] as const;

describe("who can read an athlete's rows", () => {
  it.each(OWNED)("%s: the athlete reads their own", (_table, policy) => {
    expect(policy({ athleteId: ATHLETE })).toContain(`read("user:${ATHLETE}")`);
  });

  it.each(OWNED)("%s: the athlete's circle reads it, which is how a coach gets access", (_t, policy) => {
    expect(policy({ athleteId: ATHLETE })).toContain(`read("team:${circle}")`);
  });

  it.each(OWNED)("%s: nobody else is named at all", (_table, policy) => {
    const permissions = policy({ athleteId: ATHLETE }).join(" ");
    expect(permissions).not.toContain(STRANGER);
    expect(permissions).not.toContain(COACH);
    // An unlinked coach is not absent by being excluded -- they are absent
    // because access comes from circle membership, which they do not have.
    expect(permissions).not.toContain('read("users")');
    expect(permissions).not.toContain('read("any")');
  });

  it.each(OWNED)("%s: never grants a blanket or guest read", (_table, policy) => {
    for (const permission of policy({ athleteId: ATHLETE })) {
      expect(permission).not.toMatch(/"(any|guests)"/);
    }
  });

  it("gives two different athletes two different circles", () => {
    expect(setPermissions({ athleteId: ATHLETE })).not.toEqual(setPermissions({ athleteId: STRANGER }));
    expect(circleTeamId(ATHLETE)).not.toBe(circleTeamId(STRANGER));
  });
});

describe("who can write an athlete's rows", () => {
  it.each([
    ["profiles", profilePermissions],
    ["sessions", sessionPermissions],
    ["sets", setPermissions],
  ] as const)("%s: the athlete may update and delete their own", (_table, policy) => {
    const permissions = policy({ athleteId: ATHLETE });
    expect(permissions).toContain(`update("user:${ATHLETE}")`);
    expect(permissions).toContain(`delete("user:${ATHLETE}")`);
  });

  it("never lets the circle write, so a coach cannot rewrite logged work", () => {
    // Constraint 5: a coach editing a block mid-way never rewrites what an
    // athlete already did. The circle grants read and only read.
    for (const [, policy] of OWNED) {
      const writes = policy({ athleteId: ATHLETE }).filter((p) => !p.startsWith("read("));
      expect(writes.every((p) => p.includes(`user:${ATHLETE}`))).toBe(true);
      expect(writes.some((p) => p.includes("team:"))).toBe(false);
    }
  });

  it("lets nobody write a rollup, not even the athlete", () => {
    // A forged rollup is a forged PR. Only the Function writes these, with an
    // API key that bypasses permissions entirely.
    expect(rollupPermissions({ athleteId: ATHLETE })).toEqual([
      `read("user:${ATHLETE}")`,
      `read("team:${circle}")`,
    ]);
  });
});

describe("exercises", () => {
  it("makes the shared library readable by anyone signed in", () => {
    expect(exercisePermissions({ athleteId: ATHLETE, isGlobal: true })).toContain('read("users")');
  });

  it("lets nobody who holds a session edit the shared library", () => {
    const permissions = exercisePermissions({ athleteId: ATHLETE, isGlobal: true });
    // The only write grant names a team with no members: it is the server's
    // mark, not an edit right. See provenance.ts.
    expect(permissions.filter((p) => p.startsWith("update(") || p.startsWith("delete("))).toEqual([
      `update("team:${LIBRARY_TEAM_ID}")`,
    ]);
    expect(permissions).not.toContain(`update("user:${ATHLETE}")`);
  });

  it("marks a library row with a role no session can stamp, so a forged one cannot pass for it", () => {
    // read("users") alone was the old stamp, and every session can make it.
    expect(exercisePermissions({ athleteId: ATHLETE, isGlobal: true })).not.toEqual(['read("users")']);
    expect(writtenByServer()).toBe(`update("team:${LIBRARY_TEAM_ID}")`);
    expect(writtenByUser(ATHLETE)).toBe(`update("user:${ATHLETE}")`);
    expect(() => writtenByUser("")).toThrow();
  });

  it("keeps an exercise typed mid-session private to its author and their coaches", () => {
    const permissions = exercisePermissions({ athleteId: ATHLETE, isGlobal: false });
    expect(permissions).toContain(`read("user:${ATHLETE}")`);
    expect(permissions).toContain(`read("team:${circle}")`);
    expect(permissions).not.toContain('read("users")');
    expect(permissions).toContain(`update("user:${ATHLETE}")`);
  });
});

describe("coach links", () => {
  it("lets both parties see the link", () => {
    const permissions = linkPermissions({ coachId: COACH, athleteId: ATHLETE });
    expect(permissions).toContain(`read("user:${ATHLETE}")`);
    expect(permissions).toContain(`read("user:${COACH}")`);
  });

  it("lets neither party write it", () => {
    // Redemption runs in a Function. Otherwise an athlete could grant
    // themselves a coach, or grant themselves AS coach to someone else.
    const permissions = linkPermissions({ coachId: COACH, athleteId: ATHLETE });
    expect(permissions.every((p) => p.startsWith("read("))).toBe(true);
  });

  it("is not circle-based, because the link is about one specific pair", () => {
    expect(linkPermissions({ coachId: COACH, athleteId: ATHLETE }).join(" ")).not.toContain("team:");
  });
});

describe("an invite code", () => {
  it("is readable by the coach it belongs to", () => {
    expect(invitePermissions({ coachId: COACH })).toEqual([`read("user:${COACH}")`]);
  });

  it("is readable by nobody else, not even the athlete about to redeem it", () => {
    // A signed-in user who could list this table could link themselves to
    // every coach on the instance. Redemption reads it with the API key.
    const permissions = invitePermissions({ coachId: COACH }).join(" ");
    expect(permissions).not.toContain(ATHLETE);
    expect(permissions).not.toContain(STRANGER);
    expect(permissions).not.toContain('"users"');
  });

  it("is writable by nobody, including the coach", () => {
    const permissions = invitePermissions({ coachId: COACH }).join(" ");
    expect(permissions).not.toContain("update(");
    expect(permissions).not.toContain("delete(");
  });

  it("refuses to be stamped without a coach", () => {
    expect(() => invitePermissions({ coachId: "" })).toThrow(/coachId/);
  });
});

describe("a reference max", () => {
  it("is readable by the athlete and their circle", () => {
    const permissions = referenceMaxPermissions({ athleteId: ATHLETE });
    expect(permissions).toContain(`read("user:${ATHLETE}")`);
    expect(permissions).toContain(`read("team:${circle}")`);
  });

  /**
   * The coach authors this table, and still cannot write it from a browser.
   * Appwrite constrains who reads a row, not what the row says: `athlete_id`
   * is data, so a client able to create one could create it carrying somebody
   * else's id and stamp it with a role everybody holds. The forged number
   * would then be what that athlete's percentages resolve against.
   */
  it("is writable by nobody, coach and athlete included", () => {
    const permissions = referenceMaxPermissions({ athleteId: ATHLETE }).join(" ");
    expect(permissions).not.toContain("update(");
    expect(permissions).not.toContain("delete(");
    expect(permissions).not.toContain("create(");
  });

  it("is stamped exactly like a rollup, which is written the same way", () => {
    expect(referenceMaxPermissions({ athleteId: ATHLETE })).toEqual(
      rollupPermissions({ athleteId: ATHLETE }),
    );
  });

  /**
   * Free from the circle design: revoking a link removes circle membership, so
   * a former coach loses sight of these without anything re-stamping the rows.
   */
  it("names no coach directly, so revoking a link removes their access", () => {
    const permissions = referenceMaxPermissions({ athleteId: ATHLETE }).join(" ");
    expect(permissions).not.toContain(COACH);
    expect(permissions).not.toContain(STRANGER);
    expect(permissions).not.toContain('"users"');
  });

  it("refuses to be stamped without an athlete", () => {
    expect(() => referenceMaxPermissions({ athleteId: "" })).toThrow(/athleteId/);
  });
});

describe("a coach's record that they have watched a clip", () => {
  /**
   * The rule Order 17 learned the expensive way: Appwrite refuses a permission
   * naming a role the caller does not hold. A coach cannot grant the athlete
   * anything by name, so the row is stamped with the circle they share -- and
   * an athlete read spelled `user:<athleteId>` would 401 every review the
   * coach ever tried to write.
   */
  it("is read through the circle and never by naming the athlete", () => {
    const permissions = reviewPermissions({ athleteId: ATHLETE, coachId: COACH });
    expect(permissions).toContain(`read("team:${circle}")`);
    expect(permissions.join(" ")).not.toContain(`read("user:${ATHLETE}")`);
  });

  it("is edited and removed by the coach alone", () => {
    const permissions = reviewPermissions({ athleteId: ATHLETE, coachId: COACH });
    expect(permissions).toContain(`update("user:${COACH}")`);
    expect(permissions).toContain(`delete("user:${COACH}")`);
    // Clearing a coach's queue is not the athlete's to do.
    expect(permissions.join(" ")).not.toContain(`update("user:${ATHLETE}")`);
    expect(permissions.join(" ")).not.toContain(`delete("user:${ATHLETE}")`);
  });

  it("is never readable by everyone", () => {
    const permissions = reviewPermissions({ athleteId: ATHLETE, coachId: COACH }).join(" ");
    expect(permissions).not.toContain('"users"');
    expect(permissions).not.toContain('"any"');
    expect(permissions).not.toContain(STRANGER);
  });

  it("refuses to be stamped without both parties", () => {
    expect(() => reviewPermissions({ athleteId: "", coachId: COACH })).toThrow(/athleteId/);
    expect(() => reviewPermissions({ athleteId: ATHLETE, coachId: "" })).toThrow(/coachId/);
  });
});

describe("a comment on a set", () => {
  /**
   * Symmetric with a review, and that symmetry is load-bearing: both parties
   * are circle members, so both can stamp this, and the athlete's reply at
   * Order 34 needs no second policy.
   */
  it("is stamped the same way whichever of them wrote it", () => {
    const byCoach = commentPermissions({ athleteId: ATHLETE, authorId: COACH });
    const byAthlete = commentPermissions({ athleteId: ATHLETE, authorId: ATHLETE });
    expect(byCoach).toContain(`read("team:${circle}")`);
    expect(byAthlete).toContain(`read("team:${circle}")`);
    expect(byCoach.join(" ")).not.toContain(`read("user:${ATHLETE}")`);
  });

  it("gives edit and delete to the author and to nobody else", () => {
    // A record one side can edit is not a record. A coach must not be able to
    // withdraw an athlete's reply, nor an athlete a coach's correction.
    const byCoach = commentPermissions({ athleteId: ATHLETE, authorId: COACH });
    expect(byCoach).toContain(`update("user:${COACH}")`);
    expect(byCoach).toContain(`delete("user:${COACH}")`);
    expect(byCoach.join(" ")).not.toContain(`update("user:${ATHLETE}")`);
    expect(byCoach.join(" ")).not.toContain(`delete("user:${ATHLETE}")`);
  });

  it("reads through the circle, so revoking a link takes the thread with it", () => {
    const permissions = commentPermissions({ athleteId: ATHLETE, authorId: COACH }).join(" ");
    expect(permissions).not.toContain('"users"');
    expect(permissions).not.toContain('"any"');
    expect(permissions).not.toContain(STRANGER);
  });

  it("refuses to be stamped without both ids", () => {
    expect(() => commentPermissions({ athleteId: "", authorId: COACH })).toThrow(/athleteId/);
    expect(() => commentPermissions({ athleteId: ATHLETE, authorId: "" })).toThrow(/authorId/);
  });
});

describe("a reaction on a comment (F25)", () => {
  /**
   * The same function, not a copy: a reaction is a very small comment, and a
   * change to who reads a thread must be a change to who reads its reactions.
   */
  it("is stamped exactly as a comment by the same author is", () => {
    for (const authorId of [ATHLETE, COACH]) {
      expect(reactionPermissions({ athleteId: ATHLETE, authorId })).toEqual(
        commentPermissions({ athleteId: ATHLETE, authorId }),
      );
    }
    expect(POLICIES.comment_reactions).toBe(reactionPermissions);
  });

  it("lets only the reactor change or take it back, and reads through the circle", () => {
    const byAthlete = reactionPermissions({ athleteId: ATHLETE, authorId: ATHLETE }).join(" ");
    expect(byAthlete).toContain(`read("team:${circle}")`);
    expect(byAthlete).toContain(`update("user:${ATHLETE}")`);
    expect(byAthlete).toContain(`delete("user:${ATHLETE}")`);
    // The coach whose comment it is on gets nothing: not the right to remove
    // the athlete's question mark from his correction.
    expect(byAthlete).not.toContain(`user:${COACH}`);
    expect(byAthlete).not.toContain('"users"');
  });

  it("is a table a session writes, so the validator and the readers cover it", () => {
    expect(USER_WRITABLE_TABLES).toContain("comment_reactions");
    expect(() => reactionPermissions({ athleteId: ATHLETE, authorId: "" })).toThrow(/authorId/);
  });
});

describe("an athlete calling in sick (F31)", () => {
  it("is a weigh-in's stamp exactly, so the two cannot drift", () => {
    expect(sickDayPermissions({ athleteId: ATHLETE })).toEqual(bodyweightPermissions({ athleteId: ATHLETE }));
    expect(POLICIES.sick_days).toBe(sickDayPermissions);
  });

  it("is read by the athlete and their circle, and changed or removed by the athlete alone", () => {
    expect(sickDayPermissions({ athleteId: ATHLETE })).toEqual([
      `read("user:${ATHLETE}")`,
      `read("team:${circle}")`,
      `update("user:${ATHLETE}")`,
      `delete("user:${ATHLETE}")`,
    ]);
  });

  it("names no coach and grants none an update, so a coach can neither rewrite nor clear it", () => {
    const stamp = sickDayPermissions({ athleteId: ATHLETE }).join(" ");
    expect(stamp).not.toContain(COACH);
    for (const permission of sickDayPermissions({ athleteId: ATHLETE })) {
      if (permission.startsWith("update(") || permission.startsWith("delete(")) {
        expect(permission).toContain(`user:${ATHLETE}`);
      }
    }
  });

  it("is a table a session writes, so the validator and the readers cover it", () => {
    expect(USER_WRITABLE_TABLES).toContain("sick_days");
    expect(() => sickDayPermissions({ athleteId: "" })).toThrow(/athleteId/);
  });
});

describe("a coach's read mark on a thread (F26)", () => {
  it("is the coach's alone: read, update and delete by user, and nothing else", () => {
    expect(threadReadPermissions({ coachId: COACH })).toEqual([
      `read("user:${COACH}")`,
      `update("user:${COACH}")`,
      `delete("user:${COACH}")`,
    ]);
    expect(POLICIES.thread_reads).toBe(threadReadPermissions);
  });

  it("is never readable by the athlete or the circle -- a read receipt is ruled out", () => {
    const stamp = threadReadPermissions({ coachId: COACH }).join(" ");
    expect(stamp).not.toContain("team:");
    expect(stamp).not.toContain(ATHLETE);
    expect(stamp).not.toContain('"users"');
  });

  it("is a table a session writes, so the validator and the readers cover it", () => {
    expect(USER_WRITABLE_TABLES).toContain("thread_reads");
    expect(() => threadReadPermissions({ coachId: "" })).toThrow(/coachId/);
  });
});

describe("policy hygiene", () => {
  it("covers every table, so one cannot be added without a policy", () => {
    expect(Object.keys(POLICIES).sort()).toEqual([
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
    expect([...USER_WRITABLE_TABLES, ...SERVER_ONLY_TABLES].sort()).toEqual(Object.keys(POLICIES).sort());
  });

  it("emits well-formed Appwrite permission strings", () => {
    const every = [
      ...profilePermissions({ athleteId: ATHLETE }),
      ...exercisePermissions({ athleteId: ATHLETE, isGlobal: false }),
      ...exercisePermissions({ athleteId: ATHLETE, isGlobal: true }),
      ...linkPermissions({ coachId: COACH, athleteId: ATHLETE }),
      ...invitePermissions({ coachId: COACH }),
      ...accessCodePermissions(),
      ...earlyAccessPermissions(),
      ...emailPrefsPermissions({ userId: ATHLETE }),
      ...emailOutboxPermissions(),
      ...referenceMaxPermissions({ athleteId: ATHLETE }),
      ...programPermissions({ coachId: COACH, athleteId: ATHLETE }),
      ...programPermissions({ coachId: COACH, athleteId: null }),
    ];
    for (const permission of every) {
      expect(permission).toMatch(/^(read|update|delete)\("(users|user:[\w.-]+|team:[\w.-]+)"\)$/);
    }
  });

  it("never emits a duplicate permission", () => {
    for (const [, policy] of OWNED) {
      const permissions = policy({ athleteId: ATHLETE });
      expect(new Set(permissions).size).toBe(permissions.length);
    }
  });

  it.each([
    ["", "empty"],
    [undefined as unknown as string, "undefined"],
    [null as unknown as string, "null"],
  ])("refuses to stamp a row when the athlete id is %s", (athleteId) => {
    // A permission string built from a missing id is the shape that produces
    // an unreachable row, or a readable one. Fail loudly instead.
    expect(() => setPermissions({ athleteId })).toThrow(/athleteId is required/);
  });

  it("refuses a link with a missing coach id", () => {
    expect(() => linkPermissions({ coachId: "", athleteId: ATHLETE })).toThrow(/coachId is required/);
  });
});

describe("circle team ids", () => {
  it("derives deterministically from the athlete, needing no lookup", () => {
    expect(circleTeamId(ATHLETE)).toBe(circleTeamId(ATHLETE));
    expect(circleTeamId(ATHLETE)).toContain(ATHLETE);
  });

  it("stays inside Appwrite's 36-character id limit for a real user id", () => {
    // Appwrite user ids are 20 chars; "circle_" takes 7.
    expect(circleTeamId("a".repeat(20)).length).toBeLessThanOrEqual(36);
  });

  it("refuses an id that would be truncated rather than silently colliding", () => {
    expect(() => circleTeamId("x".repeat(40))).toThrow(/36-character limit/);
  });

  it("refuses an empty athlete id", () => {
    expect(() => circleTeamId("")).toThrow(/athleteId is required/);
  });
});

describe("a video on a set", () => {
  it("is readable by the athlete and their circle, like the set itself", () => {
    const permissions = videoPermissions({ athleteId: ATHLETE });
    expect(permissions).toContain(`read("user:${ATHLETE}")`);
    expect(permissions).toContain(`read("team:${circle}")`);
  });

  /**
   * A clip is more revealing than a row of numbers and gets no wider audience
   * than the numbers do.
   */
  it("reaches nobody outside the circle", () => {
    const permissions = videoPermissions({ athleteId: ATHLETE }).join(" ");
    expect(permissions).not.toContain(STRANGER);
    expect(permissions).not.toContain('"users"');
    expect(permissions).not.toContain('"any"');
  });

  /**
   * The athlete may delete -- removing a set should take its clip, and someone
   * who filmed something they would rather not share must be able to remove it.
   * The coach may not: a review tool whose reviewer can destroy the thing under
   * review is the wrong shape.
   */
  it("is deletable by the athlete and by nobody else", () => {
    const permissions = videoPermissions({ athleteId: ATHLETE });
    expect(permissions).toContain(`delete("user:${ATHLETE}")`);
    expect(permissions).not.toContain(`delete("team:${circle}")`);
  });

  it("refuses to be stamped without an athlete", () => {
    expect(() => videoPermissions({ athleteId: "" })).toThrow(/athleteId/);
  });
});

describe("a program row", () => {
  it("is read by the coach who wrote it, the athlete it is for, and their circle", () => {
    const permissions = programPermissions({ coachId: COACH, athleteId: ATHLETE });
    expect(permissions).toEqual([
      `read("user:${COACH}")`,
      `read("user:${ATHLETE}")`,
      `read("team:${circle}")`,
    ]);
  });

  /**
   * The table is server-written for the same reason reference_maxes is: a
   * client that could create a day could create one naming somebody else as
   * the athlete. So no row grants a write, the coach's included.
   */
  it("grants nobody an update or a delete, the coach included", () => {
    for (const athleteId of [ATHLETE, null]) {
      const permissions = programPermissions({ coachId: COACH, athleteId }).join(" ");
      expect(permissions).not.toMatch(/update\(|delete\(/);
    }
  });

  it("keeps a template to its coach alone", () => {
    expect(programPermissions({ coachId: COACH, athleteId: null })).toEqual([`read("user:${COACH}")`]);
  });

  it("reaches nobody outside the circle", () => {
    const permissions = programPermissions({ coachId: COACH, athleteId: ATHLETE }).join(" ");
    expect(permissions).not.toContain(STRANGER);
    expect(permissions).not.toContain('"users"');
    expect(permissions).not.toContain('"any"');
  });

  it("does not repeat a grant for a self-coached athlete", () => {
    const permissions = programPermissions({ coachId: ATHLETE, athleteId: ATHLETE });
    expect(new Set(permissions).size).toBe(permissions.length);
    expect(permissions).toContain(`read("user:${ATHLETE}")`);
  });

  it("refuses to be stamped without a coach, or with an empty athlete", () => {
    expect(() => programPermissions({ coachId: "", athleteId: ATHLETE })).toThrow(/coachId/);
    expect(() => programPermissions({ coachId: COACH, athleteId: "" })).toThrow(/athleteId/);
  });

  it("covers all five program tables with the same policy, all server-only", () => {
    for (const table of PROGRAM_TABLES) {
      expect(POLICIES[table]).toBe(programPermissions);
      expect(SERVER_ONLY_TABLES).toContain(table);
      expect(USER_WRITABLE_TABLES).not.toContain(table as never);
    }
  });
});

describe("consent evidence (v28)", () => {
  it("is read by its owner alone: no coach, no circle, nobody signed in", () => {
    expect(consentPermissions({ userId: ATHLETE })).toEqual([`read("user:${ATHLETE}")`]);
    expect(POLICIES.consents).toBe(consentPermissions);
    const stamp = consentPermissions({ userId: ATHLETE }).join(" ");
    expect(stamp).not.toContain("team:");
    expect(stamp).not.toContain(COACH);
    expect(stamp).not.toContain('"users"');
  });

  it("grants no update or delete to anyone, so the history cannot be rewritten from a session", () => {
    expect(consentPermissions({ userId: ATHLETE }).every((p) => p.startsWith("read("))).toBe(true);
  });

  it("is server-only, and refuses a row with no owner", () => {
    expect(SERVER_ONLY_TABLES).toContain("consents");
    expect(USER_WRITABLE_TABLES).not.toContain("consents" as never);
    expect(() => consentPermissions({ userId: "" })).toThrow(/userId/);
  });
});

describe("an access code (v29)", () => {
  it("is read by nobody: not the coach it names, not the person who claimed it", () => {
    // Stricter than invite_codes, whose coach reads their own row. A code a
    // session could list is a code it could spend.
    expect(accessCodePermissions()).toEqual([]);
    expect(POLICIES.access_codes).toBe(accessCodePermissions);
    expect(earlyAccessPermissions()).toEqual([]);
    expect(POLICIES.early_access_requests).toBe(earlyAccessPermissions);
  });

  it("email switches (v34) are readable by their owner alone, and the outbox by nobody", () => {
    expect(emailPrefsPermissions({ userId: ATHLETE })).toEqual([`read("user:${ATHLETE}")`]);
    expect(() => emailPrefsPermissions({ userId: "" })).toThrow(/userId/);
    expect(emailOutboxPermissions()).toEqual([]);
    expect(POLICIES.email_prefs).toBe(emailPrefsPermissions);
    expect(POLICIES.email_outbox).toBe(emailOutboxPermissions);
    expect(SERVER_ONLY_TABLES).toEqual(expect.arrayContaining(["email_prefs", "email_outbox"]));
    expect(USER_WRITABLE_TABLES).not.toContain("email_prefs");
    expect(USER_WRITABLE_TABLES).not.toContain("email_outbox");
  });

  it("grants no role at all, so nothing can be added by a caller's argument", () => {
    // It takes no owner. If it ever grows a parameter, this fails and the new
    // grant gets reviewed.
    expect(accessCodePermissions.length).toBe(0);
    expect((accessCodePermissions as (...args: unknown[]) => string[])(COACH, ATHLETE)).toEqual([]);
  });

  it("is server-only and never user-writable, so the validator never acts on it", () => {
    expect(SERVER_ONLY_TABLES).toContain("access_codes");
    expect(USER_WRITABLE_TABLES).not.toContain("access_codes" as never);
  });
});
