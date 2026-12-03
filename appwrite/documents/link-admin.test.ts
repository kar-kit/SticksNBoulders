import {
  coachPictureFor,
  linkAthleteToCoach,
  redeemInviteCode,
  resolveInviteCode,
  revokeCoachAccess,
  type LinkTables,
} from "./link-admin";
import { circleTeamId } from "./circle";

const DB = "sticksnboulders";
const ATHLETE = "athlete_joey";
const COACH = "coach_ruairi";
const OTHER = "coach_louis";
const CODE = "SNB-4F7K2";

interface Row extends Record<string, unknown> {
  $id: string;
}

/** Appwrite's `equal` and `limit`; nothing else reaches the link table. */
function matches(row: Row, queries: string[]): boolean {
  return queries.every((raw) => {
    const q = JSON.parse(raw) as { method: string; attribute?: string; values?: unknown[] };
    return q.method === "equal" ? (q.values ?? []).includes(row[q.attribute ?? ""]) : true;
  });
}

/** Enough of Appwrite to exercise every branch, including the failures. */
function harness(options: {
  codes?: Record<string, string>;
  links?: Row[];
  members?: Record<string, string[]>;
  teamsThrowOnAdd?: boolean;
} = {}) {
  const codes = options.codes ?? { [CODE]: COACH };
  const links: Row[] = [...(options.links ?? [])];
  const members: Record<string, string[]> = { ...(options.members ?? {}) };
  const writes: Array<{ op: string; rowId: string; data: Record<string, unknown>; permissions?: string[] }> = [];
  const cache = new Map<string, Row[]>();

  const tables: LinkTables = {
    async getRow({ tableId, rowId }) {
      if (tableId === "invite_codes" && codes[rowId]) return { $id: rowId, coach_id: codes[rowId] };
      throw Object.assign(new Error("not found"), { code: 404 });
    },
    async listRows({ tableId, queries, ttl }) {
      // Applies the filters, so a read that dropped its athlete_id filter would
      // see every athlete's links rather than passing because this ignored it.
      const key = `${tableId}:${queries.join("&")}`;
      // And caches like Appwrite: a cached page is keyed by the exact query and
      // a row write does not invalidate it (the ttl docs in node-appwrite's
      // tables-db.d.ts). The SDK does not say what the server does when ttl is
      // omitted, so anything but an explicit 0 is treated as cached.
      if (ttl !== 0 && cache.has(key)) return { rows: cache.get(key)! };
      const rows = links.filter((row) => matches(row, queries)).map((row) => ({ ...row }));
      if (ttl !== 0) cache.set(key, rows);
      return { rows };
    },
    writer: {
      async createRow({ rowId, data, permissions }) {
        writes.push({ op: "create", rowId, data, permissions });
        links.push({ $id: rowId, ...data } as Row);
        return {} as never;
      },
      async updateRow({ rowId, data = {}, permissions }) {
        writes.push({ op: "update", rowId, data, permissions });
        const row = links.find((l) => l.$id === rowId);
        if (row) Object.assign(row, data);
        return {} as never;
      },
      async deleteRow() {
        return {} as never;
      },
    },
    teams: {
      async get() {
        return { $id: "t" };
      },
      async create() {
        return { $id: "t" };
      },
      async createMembership({ teamId, userId, roles }) {
        if (options.teamsThrowOnAdd) throw new Error("appwrite down");
        (members[teamId] ??= []).push(userId);
        void roles;
        return { $id: "m" };
      },
      async listMemberships({ teamId }) {
        return {
          memberships: (members[teamId] ?? []).map((userId) => ({
            $id: `m_${userId}`,
            userId,
            roles: userId === ATHLETE ? ["athlete"] : ["coach"],
          })),
        };
      },
      async deleteMembership({ teamId, membershipId }) {
        // Actually removes, so the re-read in revokeCoachAccess means
        // something. A stub that returned {} would make the guard look broken
        // when it is the double that is.
        const userId = membershipId.replace(/^m_/, "");
        members[teamId] = (members[teamId] ?? []).filter((id) => id !== userId);
        return {};
      },
    },
    async userName(userId) {
      return userId === COACH ? "Ruairi Deane" : userId === OTHER ? "Louis Byrne" : "";
    },
  };

  return { tables, links, members, writes };
}

const circle = circleTeamId(ATHLETE);

describe("resolving a code without writing anything", () => {
  it("names the coach it belongs to", async () => {
    const { tables } = harness();
    expect(await resolveInviteCode(tables, DB, CODE)).toEqual({
      coachId: COACH,
      coachName: "Ruairi Deane",
    });
  });

  it("answers null for a code that does not exist", async () => {
    const { tables } = harness();
    expect(await resolveInviteCode(tables, DB, "SNB-ZZZZZ")).toBeNull();
  });

  it("writes nothing", async () => {
    const { tables, writes } = harness();
    await resolveInviteCode(tables, DB, CODE);
    expect(writes).toEqual([]);
  });
});

describe("redeeming a code", () => {
  it("records the link and then grants the access", async () => {
    const { tables, members, writes } = harness();
    const result = await redeemInviteCode(tables, DB, ATHLETE, CODE);

    expect(result).toEqual({ status: "linked", coachId: COACH, coachName: "Ruairi Deane", reactivated: false });
    expect(writes[0].data).toMatchObject({ coach_id: COACH, athlete_id: ATHLETE, status: "active" });
    expect(writes[0].permissions).toEqual([`read("user:${ATHLETE}")`, `read("user:${COACH}")`]);
    expect(members[circle]).toContain(COACH);
  });

  it("writes the row before the membership, so access never precedes its record", async () => {
    // The ordering is the whole safety property. If the membership landed
    // first and the row failed, a coach could read an athlete's training with
    // nothing recording why.
    const order: string[] = [];
    const { tables } = harness();
    const realCreate = tables.writer.createRow;
    tables.writer.createRow = async (p) => {
      order.push("row");
      return realCreate(p);
    };
    const realMember = tables.teams.createMembership;
    tables.teams.createMembership = async (p) => {
      order.push("membership");
      return realMember(p);
    };

    await redeemInviteCode(tables, DB, ATHLETE, CODE);
    // Every membership, not just the coach's: ensureCircle adds the athlete to
    // their own circle first. What matters is that no access of any kind
    // precedes the record of why it was granted.
    expect(order[0]).toBe("row");
    expect(order.filter((step) => step === "membership").length).toBeGreaterThan(0);
    expect(order.indexOf("row")).toBeLessThan(order.indexOf("membership"));
  });

  it("creates the circle first, for an athlete who has never logged anything", async () => {
    // The circle is made lazily by the first flushed write, and onboarding asks
    // for the code BEFORE any training exists -- so this is the common path,
    // not an edge case. Without it, addCoachToCircle throws team_not_found and
    // the coach silently sees nothing.
    const { tables, members } = harness();
    const created: string[] = [];
    tables.teams.get = async () => {
      throw new Error("team_not_found");
    };
    tables.teams.create = async ({ teamId }) => {
      created.push(teamId);
      return { $id: teamId };
    };

    const result = await redeemInviteCode(tables, DB, ATHLETE, CODE);
    expect(result).toMatchObject({ status: "linked" });
    expect(created).toContain(circle);
    expect(members[circle]).toContain(COACH);
  });

  it("never puts the athlete's name or email on the circle the coach joins", async () => {
    // The coach is about to become a member, and members read the team name.
    const { tables } = harness();
    const names: string[] = [];
    const lookedUp: string[] = [];
    tables.teams.get = async () => {
      throw new Error("team_not_found");
    };
    tables.teams.create = async ({ teamId, name }) => {
      names.push(name);
      return { $id: teamId };
    };
    const userName = tables.userName;
    tables.userName = async (userId) => {
      lookedUp.push(userId);
      return userId === ATHLETE ? "athlete@example.com" : userName(userId);
    };

    await redeemInviteCode(tables, DB, ATHLETE, CODE);
    expect(names).toEqual([circle]);
    expect(lookedUp).not.toContain(ATHLETE);
  });

  it("says so when the link landed but the access did not", async () => {
    const { tables, links } = harness({ teamsThrowOnAdd: true });
    const result = await redeemInviteCode(tables, DB, ATHLETE, CODE);

    expect(result).toMatchObject({ status: "linked-not-visible", coachId: COACH });
    // The row is still there. Redeeming again repairs the membership rather
    // than starting over.
    expect(links).toHaveLength(1);
  });

  it("refuses an unknown code without touching the links", async () => {
    const { tables, writes } = harness();
    expect(await redeemInviteCode(tables, DB, ATHLETE, "SNB-ZZZZZ")).toEqual({ status: "unknown-code" });
    expect(writes).toEqual([]);
  });

  it("refuses a coach redeeming their own code", async () => {
    const { tables, writes } = harness();
    expect(await redeemInviteCode(tables, DB, COACH, CODE)).toEqual({ status: "self" });
    expect(writes).toEqual([]);
  });

  it("refuses a second coach and names the one already linked", async () => {
    const { tables, writes } = harness({
      links: [{ $id: "row_1", coach_id: OTHER, athlete_id: ATHLETE, status: "active" }],
    });
    expect(await redeemInviteCode(tables, DB, ATHLETE, CODE)).toEqual({
      status: "other-coach",
      coachId: OTHER,
      coachName: "Louis Byrne",
    });
    expect(writes).toEqual([]);
  });

  it("is a no-op when the same coach is already linked", async () => {
    const { tables, writes } = harness({
      links: [{ $id: "row_1", coach_id: COACH, athlete_id: ATHLETE, status: "active" }],
      members: { [circle]: [ATHLETE, COACH] },
    });
    expect(await redeemInviteCode(tables, DB, ATHLETE, CODE)).toEqual({
      status: "already-linked",
      coachId: COACH,
      coachName: "Ruairi Deane",
    });
    expect(writes).toEqual([]);
  });

  it("repairs a link whose membership went missing", async () => {
    // Exactly what a half-failed redemption leaves behind, and redeeming the
    // same code again is how anybody notices.
    const { tables, members } = harness({
      links: [{ $id: "row_1", coach_id: COACH, athlete_id: ATHLETE, status: "active" }],
      members: { [circle]: [ATHLETE] },
    });
    await redeemInviteCode(tables, DB, ATHLETE, CODE);
    expect(members[circle]).toContain(COACH);
  });

  it("reuses the revoked row, because the unique index forbids a second", async () => {
    const { tables, writes, links } = harness({
      links: [
        { $id: "row_1", coach_id: COACH, athlete_id: ATHLETE, status: "revoked", revoked_at: "2026-08-01T00:00:00.000Z" },
      ],
    });
    const result = await redeemInviteCode(tables, DB, ATHLETE, CODE);

    expect(result).toMatchObject({ status: "linked", reactivated: true });
    expect(writes[0].op).toBe("update");
    expect(writes[0].rowId).toBe("row_1");
    expect(links).toHaveLength(1);
  });

  it("clears the revocation date rather than leaving it beside an active status", async () => {
    // A row saying active while carrying a revoked_at is a row nobody can read
    // with confidence, and this table is what the permission model trusts.
    const { tables, links } = harness({
      links: [
        { $id: "row_1", coach_id: COACH, athlete_id: ATHLETE, status: "revoked", revoked_at: "2026-08-01T00:00:00.000Z" },
      ],
    });
    await redeemInviteCode(tables, DB, ATHLETE, CODE);
    expect(links[0].status).toBe("active");
    expect(links[0].revoked_at).toBeNull();
  });

  it("re-stamps permissions on reactivation rather than trusting the old row", async () => {
    const { tables, writes } = harness({
      links: [{ $id: "row_1", coach_id: COACH, athlete_id: ATHLETE, status: "revoked" }],
    });
    await redeemInviteCode(tables, DB, ATHLETE, CODE);
    expect(writes[0].permissions).toEqual([`read("user:${ATHLETE}")`, `read("user:${COACH}")`]);
  });

  it("refuses to redeem for nobody", async () => {
    const { tables } = harness();
    await expect(redeemInviteCode(tables, DB, "", CODE)).rejects.toThrow(/athleteId/);
  });
});

describe("withdrawing a coach's access", () => {
  const linked = () =>
    harness({
      links: [{ $id: "row_1", coach_id: COACH, athlete_id: ATHLETE, status: "active" }],
      members: { [circle]: [ATHLETE, COACH] },
    });

  it("removes the access and then records it", async () => {
    const { tables, members, writes } = linked();
    const result = await revokeCoachAccess(tables, DB, ATHLETE);

    expect(result).toEqual({ status: "unlinked", coachId: COACH });
    expect(members[circle]).not.toContain(COACH);
    expect(writes[0].data).toMatchObject({ status: "revoked" });
    expect(writes[0].data.revoked_at).toEqual(expect.any(String));
  });

  it("removes the access BEFORE writing the record", async () => {
    // The inverse of linking, serving the same invariant: never access without
    // a record of why. Revoking the row first and failing to remove the
    // membership would leave a coach reading training the record says they
    // cannot see.
    const order: string[] = [];
    const { tables } = linked();
    const realDelete = tables.teams.deleteMembership;
    tables.teams.deleteMembership = async (p) => {
      order.push("membership");
      return realDelete(p);
    };
    const realUpdate = tables.writer.updateRow;
    tables.writer.updateRow = async (p) => {
      order.push("row");
      return realUpdate(p);
    };

    await revokeCoachAccess(tables, DB, ATHLETE);
    expect(order).toEqual(["membership", "row"]);
  });

  it("leaves the athlete in their own circle", async () => {
    const { tables, members } = linked();
    await revokeCoachAccess(tables, DB, ATHLETE);
    expect(members[circle]).toContain(ATHLETE);
  });

  it("writes nothing when the membership cannot be removed", async () => {
    const { tables, writes, links } = linked();
    tables.teams.deleteMembership = async () => {
      throw new Error("appwrite down");
    };

    expect(await revokeCoachAccess(tables, DB, ATHLETE)).toEqual({
      status: "still-visible",
      coachId: COACH,
    });
    expect(writes).toEqual([]);
    expect(links[0].status).toBe("active");
  });

  it("writes nothing when the coach is somehow still in the circle afterwards", async () => {
    // removeCoachFromCircle returns silently when it finds no membership, so a
    // successful-looking call proves nothing. This is the re-read that does.
    const { tables, writes } = linked();
    tables.teams.deleteMembership = async () => ({});

    expect(await revokeCoachAccess(tables, DB, ATHLETE)).toEqual({
      status: "still-visible",
      coachId: COACH,
    });
    expect(writes).toEqual([]);
  });

  it("reports an athlete with no coach as done, not as a failure", async () => {
    const { tables, writes } = harness();
    expect(await revokeCoachAccess(tables, DB, ATHLETE)).toEqual({ status: "not-linked" });
    expect(writes).toEqual([]);
  });

  it("ignores an already-revoked link", async () => {
    const { tables } = harness({
      links: [{ $id: "row_1", coach_id: COACH, athlete_id: ATHLETE, status: "revoked" }],
    });
    expect(await revokeCoachAccess(tables, DB, ATHLETE)).toEqual({ status: "not-linked" });
  });

  it("revokes rather than deletes, so the row survives to be re-linked", async () => {
    const { tables, links } = linked();
    await revokeCoachAccess(tables, DB, ATHLETE);
    expect(links).toHaveLength(1);
    expect(links[0].$id).toBe("row_1");
  });

  it("lets the same coach be linked again afterwards, reusing the row", async () => {
    // End to end through both paths: the unique index on the pair forbids a
    // second row, so unlink-then-relink has to land back on row_1.
    const { tables, links, members } = linked();
    await revokeCoachAccess(tables, DB, ATHLETE);
    const again = await redeemInviteCode(tables, DB, ATHLETE, CODE);

    expect(again).toMatchObject({ status: "linked", reactivated: true });
    expect(links).toHaveLength(1);
    expect(links[0].status).toBe("active");
    expect(links[0].revoked_at).toBeNull();
    expect(members[circle]).toContain(COACH);
  });

  it("refuses to revoke for nobody", async () => {
    const { tables } = harness();
    await expect(revokeCoachAccess(tables, DB, "")).rejects.toThrow(/athleteId/);
  });
});

describe("the coach's picture, as an athlete sees it", () => {
  const COACH_ID = "68e4a1c2003b5f7d9e10";
  const ownPicture = `${COACH_ID}_abc12345`;
  const stamped = [`read("user:${COACH_ID}")`, `update("user:${COACH_ID}")`, `delete("user:${COACH_ID}")`];

  function tables(links: Row[], profile: Row | null): LinkTables {
    return {
      async getRow({ tableId, rowId }) {
        if (tableId === "profiles" && profile && profile.$id === rowId) return profile;
        throw Object.assign(new Error("not found"), { code: 404 });
      },
      async listRows({ queries }) {
        // Same filtering as the shared harness: an athlete_id filter that went
        // missing would surface another athlete's coach here.
        return { rows: links.filter((row) => matches(row, queries)) };
      },
      writer: {} as never,
      teams: {} as never,
      async userName() {
        return "";
      },
    };
  }

  const link = (status: string): Row => ({ $id: "l1", coach_id: COACH_ID, athlete_id: ATHLETE, status });
  const profile = (over: Record<string, unknown> = {}): Row => ({
    $id: COACH_ID,
    user_id: COACH_ID,
    display_name: "Ruairi",
    avatar_file_id: ownPicture,
    $permissions: stamped,
    ...over,
  });

  it("is the active coach's own picture", async () => {
    expect(await coachPictureFor(tables([link("active")], profile()), DB, ATHLETE)).toEqual({
      coachId: COACH_ID,
      fileId: ownPicture,
    });
  });

  it("is nothing once the athlete has unlinked", async () => {
    expect(await coachPictureFor(tables([link("revoked")], profile()), DB, ATHLETE)).toBeNull();
  });

  it("is nothing for an athlete with no coach", async () => {
    expect(await coachPictureFor(tables([], profile()), DB, ATHLETE)).toBeNull();
  });

  it("ignores a squatted profile at the coach's id, even one naming a file in the coach's namespace", async () => {
    // The real attack: a stranger uploads their own image AT a coach-shaped id
    // (the bucket lets any session create) and squats the coach's profile
    // before the coach onboards. The namespace check passes; only provenance
    // stops the athlete being shown the stranger's picture as their coach.
    const squat = profile({ $permissions: ['read("users")'], avatar_file_id: `${COACH_ID}_evil1234` });
    expect(await coachPictureFor(tables([link("active")], squat), DB, ATHLETE)).toBeNull();
  });

  it("ignores a coach profile pointing at somebody else's picture", async () => {
    const borrowed = profile({ avatar_file_id: `${ATHLETE}_abc12345` });
    expect(await coachPictureFor(tables([link("active")], borrowed), DB, ATHLETE)).toBeNull();
  });

  it("is nothing for a coach with no profile, rather than an error", async () => {
    expect(await coachPictureFor(tables([link("active")], null), DB, ATHLETE)).toBeNull();
  });

  it("is nothing when only some other athlete has this coach", async () => {
    const other: Row = { $id: "l2", coach_id: COACH_ID, athlete_id: "athlete_bea", status: "active" };
    expect(await coachPictureFor(tables([other], profile()), DB, ATHLETE)).toBeNull();
  });
});

describe("one athlete's links never reach another's", () => {
  // Every operation here runs with the API key, which reads every row in the
  // table. The athlete_id filter is the only thing scoping it to the caller.
  const B = "athlete_bea";
  const circleB = circleTeamId(B);
  const twoAthletes = () =>
    harness({
      // B's first, so a read that saw both would find B's link before A's.
      links: [
        { $id: "row_b", coach_id: OTHER, athlete_id: B, status: "active" },
        { $id: "row_a", coach_id: COACH, athlete_id: ATHLETE, status: "active" },
      ],
      members: { [circle]: [ATHLETE, COACH], [circleB]: [B, OTHER] },
    });

  it("revoking A's coach leaves B's link and B's coach untouched", async () => {
    const { tables, links, members, writes } = twoAthletes();
    expect(await revokeCoachAccess(tables, DB, ATHLETE)).toEqual({ status: "unlinked", coachId: COACH });

    expect(writes.map((w) => w.rowId)).toEqual(["row_a"]);
    expect(links.find((l) => l.$id === "row_b")?.status).toBe("active");
    expect(members[circleB]).toEqual([B, OTHER]);
  });

  it("an athlete with no coach of their own has nothing to revoke", async () => {
    const { tables, writes } = harness({
      links: [{ $id: "row_b", coach_id: OTHER, athlete_id: B, status: "active" }],
      members: { [circleB]: [B, OTHER] },
    });
    expect(await revokeCoachAccess(tables, DB, ATHLETE)).toEqual({ status: "not-linked" });
    expect(writes).toEqual([]);
  });

  it("another athlete's coach does not block a redemption", async () => {
    const { tables } = harness({
      links: [{ $id: "row_b", coach_id: OTHER, athlete_id: B, status: "active" }],
    });
    expect(await redeemInviteCode(tables, DB, ATHLETE, CODE)).toMatchObject({ status: "linked", coachId: COACH });
  });
});

describe("reading links fresh", () => {
  it("refuses a second coach's code redeemed straight after the first", async () => {
    // The first redemption read an empty page. A cached copy of it would tell
    // the second that the athlete has no coach, and grant another one.
    const { tables, links } = harness({ codes: { [CODE]: COACH, "SNB-OTHER": OTHER } });
    await redeemInviteCode(tables, DB, ATHLETE, CODE);
    expect(await redeemInviteCode(tables, DB, ATHLETE, "SNB-OTHER")).toMatchObject({ status: "other-coach", coachId: COACH });
    expect(links).toHaveLength(1);
  });
});

describe("linking an athlete to a coach already decided on (access codes)", () => {
  it("does what redeeming that coach's invite code does, to the byte", async () => {
    // The extraction's contract: the invite path and this one reach the same
    // writes in the same order and the same membership.
    const viaInvite = harness();
    const viaLink = harness();
    const redeemed = await redeemInviteCode(viaInvite.tables, DB, ATHLETE, CODE);
    const linked = await linkAthleteToCoach(viaLink.tables, DB, ATHLETE, COACH);

    expect(linked).toEqual(redeemed);
    expect(viaLink.writes).toEqual(
      viaInvite.writes.map((w) => ({ ...w, rowId: expect.any(String), data: { ...w.data, linked_at: expect.any(String) } })),
    );
    expect(viaLink.members).toEqual(viaInvite.members);
  });

  it("records the row first and the circle membership second", async () => {
    const order: string[] = [];
    const { tables, members } = harness();
    const realCreate = tables.writer.createRow;
    tables.writer.createRow = async (p) => {
      order.push("row");
      return realCreate(p);
    };
    const realMember = tables.teams.createMembership;
    tables.teams.createMembership = async (p) => {
      order.push("membership");
      return realMember(p);
    };

    expect(await linkAthleteToCoach(tables, DB, ATHLETE, COACH)).toEqual({
      status: "linked",
      coachId: COACH,
      coachName: "Ruairi Deane",
      reactivated: false,
    });
    expect(order[0]).toBe("row");
    expect(members[circle]).toContain(COACH);
  });

  it("reports linked-not-visible when the row landed and the access did not", async () => {
    const { tables, links } = harness({ teamsThrowOnAdd: true });
    expect(await linkAthleteToCoach(tables, DB, ATHLETE, COACH)).toMatchObject({
      status: "linked-not-visible",
      coachId: COACH,
    });
    expect(links).toHaveLength(1);
  });

  it("refuses a coach linking to themselves, and a second coach", async () => {
    const own = harness();
    expect(await linkAthleteToCoach(own.tables, DB, COACH, COACH)).toEqual({ status: "self" });
    expect(own.writes).toEqual([]);

    const taken = harness({ links: [{ $id: "row_1", coach_id: OTHER, athlete_id: ATHLETE, status: "active" }] });
    expect(await linkAthleteToCoach(taken.tables, DB, ATHLETE, COACH)).toEqual({
      status: "other-coach",
      coachId: OTHER,
      coachName: "Louis Byrne",
    });
    expect(taken.writes).toEqual([]);
  });

  it("is a no-op for the same coach, and reuses a revoked row", async () => {
    const same = harness({
      links: [{ $id: "row_1", coach_id: COACH, athlete_id: ATHLETE, status: "active" }],
      members: { [circle]: [ATHLETE, COACH] },
    });
    expect(await linkAthleteToCoach(same.tables, DB, ATHLETE, COACH)).toMatchObject({ status: "already-linked" });
    expect(same.writes).toEqual([]);

    const revoked = harness({ links: [{ $id: "row_1", coach_id: COACH, athlete_id: ATHLETE, status: "revoked" }] });
    expect(await linkAthleteToCoach(revoked.tables, DB, ATHLETE, COACH)).toMatchObject({ status: "linked", reactivated: true });
    expect(revoked.links).toHaveLength(1);
  });

  it("still links a coach whose name cannot be read, with an empty name", async () => {
    const { tables } = harness();
    tables.userName = async () => {
      throw new Error("users down");
    };
    expect(await linkAthleteToCoach(tables, DB, ATHLETE, COACH)).toMatchObject({ status: "linked", coachName: "" });
  });

  it("refuses to link nobody, or to nobody", async () => {
    const { tables, writes } = harness();
    await expect(linkAthleteToCoach(tables, DB, "", COACH)).rejects.toThrow(/athleteId/);
    await expect(linkAthleteToCoach(tables, DB, ATHLETE, "")).rejects.toThrow(/coachId/);
    expect(writes).toEqual([]);
  });
});
