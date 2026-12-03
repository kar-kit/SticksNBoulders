import type { Users } from "node-appwrite";
import { Client } from "node-appwrite";
import {
  AccessCodeInputError,
  adminAccessTables,
  checkAccessCode,
  claimAccessCode,
  deriveAccessStatus,
  deriveRole,
  issueAccessCode,
  listAccessCodes,
  listCoaches,
  listPeople,
  normaliseLabel,
  recordClaimant,
  releaseAccessCode,
  revokeAccessCode,
  summariseAccount,
  type AccessCodeTables,
} from "./access-code-admin";

const DB = "sticksnboulders";
const NOW = new Date("2026-11-30T12:00:00.000Z");
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();
const DAY = 24 * 60 * 60 * 1000;

const CODE = "EA-4F7K2X9M";
const OTHER_CODE = "EA-8HJQ3W2N";
const COACH = "u_ruairi";
const JOEY = "u_joey";
const SAM = "u_sam";

type Row = { $id: string } & Record<string, unknown>;
type RawUser = {
  $id: string;
  name: string;
  registration: string;
  accessedAt: string;
  status: boolean;
  // What the real SDK model carries too, and what must never get out.
  email: string;
  phone: string;
  prefs: Record<string, unknown>;
};

const refusal = (code: number, message = "refused", type?: string) =>
  Object.assign(new Error(message), { code }, type ? { type } : {});
/** What Appwrite 1.9.6 sends for a missing row, table or database: all three are a 404. */
const rowMissing = () => refusal(404, "Row with the requested ID could not be found.", "row_not_found");
const tableMissing = () => refusal(404, "Table with the requested ID could not be found.", "table_not_found");
const databaseMissing = () => refusal(404, "Database with the requested ID could not be found.", "database_not_found");

const rawUser = (id: string, name: string, extra: Partial<RawUser> = {}): RawUser => ({
  $id: id,
  name,
  registration: at(-30 * DAY),
  accessedAt: "",
  status: true,
  email: `${id}@secret-mail.test`,
  phone: "+447700900123",
  prefs: { sex: "female", units: "lb", bench: 142.5 },
  ...extra,
});

const accessRow = (id: string, extra: Record<string, unknown> = {}): Row => ({
  $id: id,
  $createdAt: at(-DAY),
  created_at: at(-DAY),
  expires_at: at(13 * DAY),
  status: "active",
  uses: 0,
  ...extra,
});

/**
 * Enough of Appwrite to exercise every branch: point reads, filtered and
 * projected lists, a bounded atomic counter, and the Users service. Nothing in
 * here is clever on purpose; where it behaves like the database (increment
 * refuses past max, select projects columns, a list ignores nothing it was
 * asked) it does so because the code under test relies on it.
 */
function harness(
  seed: {
    codes?: Row[];
    profiles?: Row[];
    invites?: Row[];
    links?: Row[];
    users?: RawUser[];
  } = {},
) {
  const store: Record<string, Row[]> = {
    access_codes: (seed.codes ?? []).map((r) => ({ ...r })),
    profiles: (seed.profiles ?? []).map((r) => ({ ...r })),
    invite_codes: (seed.invites ?? []).map((r) => ({ ...r })),
    coach_athlete_links: (seed.links ?? []).map((r) => ({ ...r })),
    // Tables a view must never touch. Present so a leak would have something to leak.
    sets: [{ $id: "set1", athlete_id: JOEY, load_kg: 180, reps: 3 }],
    sessions: [{ $id: "ses1", athlete_id: JOEY, name: "Heavy squat day" }],
    bodyweight_entries: [{ $id: "bw1", athlete_id: JOEY, weight_kg: 83.2 }],
  };
  const users = new Map((seed.users ?? []).map((u) => [u.$id, { ...u }]));

  const reads: Array<{ tableId: string; queries: Array<{ method: string; attribute?: string; values?: unknown[] }>; ttl?: number }> = [];
  const calls: string[] = [];
  const writes: Array<{ op: string; rowId: string; data?: Record<string, unknown>; permissions?: string[] }> = [];
  const hooks: { beforeIncrement?: (row: Row) => void; afterRead?: (row: Row) => void } = {};
  const fail: { get?: unknown; increment?: unknown; decrement?: unknown; create?: unknown; update?: unknown; users?: unknown } = {};

  const find = (id: string) => store.access_codes.find((r) => r.$id === id);

  const tables: AccessCodeTables = {
    async getRow({ tableId, rowId }) {
      calls.push(`getRow ${tableId}/${rowId}`);
      await Promise.resolve();
      if (fail.get) throw fail.get;
      const row = store[tableId]?.find((r) => r.$id === rowId);
      if (!row) throw rowMissing();
      const snapshot = { ...row };
      hooks.afterRead?.(row);
      return snapshot;
    },
    async listRows({ tableId, queries, ttl }) {
      const parsed = queries.map((q) => JSON.parse(q) as { method: string; attribute?: string; values?: unknown[] });
      reads.push({ tableId, queries: parsed, ttl });
      let rows = [...(store[tableId] ?? [])];
      for (const q of parsed) {
        if (q.method === "equal") rows = rows.filter((r) => (q.values ?? []).includes(r[q.attribute ?? ""]));
      }
      const desc = parsed.find((q) => q.method === "orderDesc");
      if (desc) rows.sort((a, b) => String(b[desc.attribute!]).localeCompare(String(a[desc.attribute!])));
      const offset = Number(parsed.find((q) => q.method === "offset")?.values?.[0] ?? 0);
      const limit = Number(parsed.find((q) => q.method === "limit")?.values?.[0] ?? 25);
      rows = rows.slice(offset, offset + limit);
      const select = parsed.find((q) => q.method === "select")?.values as string[] | undefined;
      return {
        rows: rows.map((r) => {
          if (!select) return { ...r };
          const out: Row = { $id: r.$id };
          for (const key of select) out[key] = r[key];
          return out;
        }),
      };
    },
    writer: {
      async createRow({ tableId, rowId, data, permissions }) {
        writes.push({ op: "create", rowId, data, permissions });
        if (fail.create) throw typeof fail.create === "function" ? (fail.create as () => unknown)() : fail.create;
        if (store[tableId].some((r) => r.$id === rowId)) throw refusal(409, "already exists");
        store[tableId].push({ $id: rowId, ...data });
        return { $id: rowId };
      },
      async updateRow({ tableId, rowId, data, permissions }) {
        writes.push({ op: "update", rowId, data, permissions });
        if (fail.update) throw fail.update;
        const row = store[tableId].find((r) => r.$id === rowId);
        if (!row) throw rowMissing();
        Object.assign(row, data);
        return { $id: rowId };
      },
      async deleteRow({ rowId }) {
        writes.push({ op: "delete", rowId });
        return {};
      },
      async incrementRowColumn({ tableId, rowId, column, value = 1, max }) {
        calls.push(`increment ${rowId} ${column} +${value} max=${max}`);
        await Promise.resolve();
        if (fail.increment) throw fail.increment;
        const row = store[tableId].find((r) => r.$id === rowId);
        if (!row) throw rowMissing();
        hooks.beforeIncrement?.(row);
        // The atomic part: check and apply with no await between them.
        const next = Number(row[column] ?? 0) + value;
        if (max !== undefined && next > max) throw refusal(400, "Attribute value exceeds maximum limit");
        row[column] = next;
        return { ...row };
      },
      async decrementRowColumn({ tableId, rowId, column, value = 1, min }) {
        calls.push(`decrement ${rowId} ${column} -${value} min=${min}`);
        if (fail.decrement) throw fail.decrement;
        const row = store[tableId].find((r) => r.$id === rowId);
        if (!row) throw rowMissing();
        const next = Number(row[column] ?? 0) - value;
        if (min !== undefined && next < min) throw refusal(400, "below minimum");
        row[column] = next;
        return { ...row };
      },
    },
    users: {
      async get(userId) {
        calls.push(`users.get ${userId}`);
        if (fail.users) throw fail.users;
        const user = users.get(userId);
        return user ? summariseAccount(user) : null;
      },
      async list({ limit, offset }) {
        const all = [...users.values()].sort((a, b) => b.registration.localeCompare(a.registration));
        return { accounts: all.slice(offset, offset + limit).map(summariseAccount), total: all.length };
      },
    },
  };

  return { tables, store, users, reads, calls, writes, hooks, fail, find };
}

/** A plain, active, unclaimed code and the coach it names. */
const withCode = (extra: Record<string, unknown> = {}) =>
  harness({
    codes: [accessRow(CODE, { coach_id: COACH, ...extra })],
    users: [rawUser(COACH, "Ruairi Deane"), rawUser(JOEY, "Joey P")],
  });

/* -------------------------------------------------------------------------
 * Derived status
 * ---------------------------------------------------------------------- */

describe("a code's derived status", () => {
  const status = (row: Record<string, unknown>) => deriveAccessStatus(row, NOW);

  it("is active for an unspent, unrevoked code that has not expired", () => {
    expect(status({ uses: 0, status: "active", expires_at: at(DAY) })).toBe("active");
  });

  it("is claimed once spent, whatever else is true of it", () => {
    expect(status({ uses: 1, status: "active", expires_at: at(DAY) })).toBe("claimed");
    // Spent first: what happened to it is that someone claimed it.
    expect(status({ uses: 1, status: "revoked", expires_at: at(DAY) })).toBe("claimed");
    expect(status({ uses: 1, status: "active", expires_at: at(-DAY) })).toBe("claimed");
  });

  it("is revoked when withdrawn, ahead of expired", () => {
    expect(status({ uses: 0, status: "revoked", expires_at: at(DAY) })).toBe("revoked");
    expect(status({ uses: 0, status: "revoked", expires_at: at(-DAY) })).toBe("revoked");
  });

  it("is expired at the instant of expiry, not a moment after", () => {
    expect(status({ uses: 0, status: "active", expires_at: at(1) })).toBe("active");
    expect(status({ uses: 0, status: "active", expires_at: at(0) })).toBe("expired");
    expect(status({ uses: 0, status: "active", expires_at: at(-1) })).toBe("expired");
  });

  it("fails closed on an expiry it cannot read", () => {
    expect(status({ uses: 0, status: "active", expires_at: "tomorrow" })).toBe("expired");
    expect(status({ uses: 0, status: "active" })).toBe("expired");
    expect(status({ uses: 0, status: "active", expires_at: 123 })).toBe("expired");
  });

  it("treats a missing use count as unspent, since the column defaults to 0", () => {
    expect(status({ status: "active", expires_at: at(DAY) })).toBe("active");
  });
});

describe("a person's derived role", () => {
  const role = (hasInviteCode: boolean, activeLinksAsCoach: number, activeLinksAsAthlete: number) =>
    deriveRole({ hasInviteCode, activeLinksAsCoach, activeLinksAsAthlete });

  it.each([
    [false, 0, 0, "none"],
    [true, 0, 0, "coach"],
    [false, 2, 0, "coach"],
    [false, 0, 1, "athlete"],
    // A coach who also has a coach is shown as a coach.
    [true, 0, 1, "coach"],
    [false, 1, 1, "coach"],
  ])("invite code %s, %s athletes, %s coaches is %s", (invite, asCoach, asAthlete, expected) => {
    expect(role(invite, asCoach, asAthlete)).toBe(expected);
  });
});

/* -------------------------------------------------------------------------
 * Issuing
 * ---------------------------------------------------------------------- */

describe("issuing a code", () => {
  const deps = (codes: string[]) => ({ newCode: () => codes.shift()!, now: () => NOW });

  it("writes an active, unspent, server-only row whose id is the code", async () => {
    const h = harness({ users: [rawUser(COACH, "Ruairi Deane")] });
    const result = await issueAccessCode(h.tables, DB, { coachId: COACH, label: "Sam", expiresInDays: 14 }, deps([CODE]));

    expect(result).toEqual({ code: CODE, expiresAt: at(14 * DAY) });
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]).toMatchObject({ op: "create", rowId: CODE });
    expect(h.writes[0].data).toEqual({
      coach_id: COACH,
      label: "Sam",
      created_at: NOW.toISOString(),
      expires_at: at(14 * DAY),
      status: "active",
      uses: 0,
    });
    // The policy's stamp: nobody reads it, the coach it names included.
    expect(h.writes[0].permissions).toEqual([]);
  });

  it("leaves the coach and label off the row when there are none", async () => {
    const h = harness();
    await issueAccessCode(h.tables, DB, { coachId: null, expiresInDays: 7 }, deps([CODE]));
    expect(Object.keys(h.writes[0].data!).sort()).toEqual(["created_at", "expires_at", "status", "uses"]);
    // No coach means no Users lookup either.
    expect(h.calls.filter((c) => c.startsWith("users."))).toEqual([]);
  });

  it.each([1, 14, 90])("accepts a lifetime of %s days", async (days) => {
    const h = harness();
    const result = await issueAccessCode(h.tables, DB, { coachId: null, expiresInDays: days }, deps([CODE]));
    expect(result.expiresAt).toBe(at(days * DAY));
  });

  it.each([0, -1, 91, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "14" as unknown as number])(
    "refuses a lifetime of %s days and writes nothing",
    async (days) => {
      const h = harness();
      await expect(issueAccessCode(h.tables, DB, { coachId: null, expiresInDays: days }, deps([CODE]))).rejects.toMatchObject({
        name: "AccessCodeInputError",
        problem: "bad-expiry",
      });
      expect(h.writes).toEqual([]);
    },
  );

  it("refuses a coach who does not exist, and a malformed id, before writing", async () => {
    const h = harness({ users: [rawUser(COACH, "Ruairi Deane")] });
    await expect(
      issueAccessCode(h.tables, DB, { coachId: "u_nobody", expiresInDays: 14 }, deps([CODE])),
    ).rejects.toMatchObject({ problem: "unknown-coach" });
    await expect(
      issueAccessCode(h.tables, DB, { coachId: "_erased_user", expiresInDays: 14 }, deps([CODE])),
    ).rejects.toMatchObject({ problem: "bad-coach" });
    await expect(
      issueAccessCode(h.tables, DB, { coachId: "x".repeat(37), expiresInDays: 14 }, deps([CODE])),
    ).rejects.toBeInstanceOf(AccessCodeInputError);
    expect(h.writes).toEqual([]);
  });

  it("generates another code when the first is taken", async () => {
    const h = harness({ codes: [accessRow(CODE)] });
    const result = await issueAccessCode(h.tables, DB, { coachId: null, expiresInDays: 14 }, deps([CODE, OTHER_CODE]));
    expect(result.code).toBe(OTHER_CODE);
    expect(h.store.access_codes.map((r) => r.$id).sort()).toEqual([CODE, OTHER_CODE].sort());
  });

  it("gives up loudly when nothing is free, and re-raises anything that is not a conflict", async () => {
    const full = harness({ codes: [accessRow(CODE)] });
    await expect(
      issueAccessCode(full.tables, DB, { coachId: null, expiresInDays: 14 }, { newCode: () => CODE, now: () => NOW }),
    ).rejects.toThrow(/no free code/);

    const down = harness();
    down.fail.create = refusal(503, "offline");
    await expect(
      issueAccessCode(down.tables, DB, { coachId: null, expiresInDays: 14 }, deps([CODE])),
    ).rejects.toThrow("offline");
  });

  it("refuses to store a code the signup form could not match typed back", async () => {
    const h = harness();
    await expect(
      issueAccessCode(h.tables, DB, { coachId: null, expiresInDays: 14 }, deps(["ea-lowercase"])),
    ).rejects.toThrow(/malformed/);
    expect(h.writes).toEqual([]);
  });
});

describe("a label", () => {
  it("is trimmed, collapsed and null when empty", () => {
    expect(normaliseLabel("  Sam   P  ")).toBe("Sam P");
    expect(normaliseLabel("")).toBeNull();
    expect(normaliseLabel("   ")).toBeNull();
    expect(normaliseLabel(undefined)).toBeNull();
    expect(normaliseLabel("a\tb\nc")).toBe("a b c");
  });

  it("refuses anything with an @, because it is not a place for an email", () => {
    expect(() => normaliseLabel("sam@example.com")).toThrow(AccessCodeInputError);
    expect(() => normaliseLabel("sam@example.com")).toThrow(/not an email/);
  });

  it("refuses more than 64 characters and accepts exactly 64", () => {
    expect(normaliseLabel("x".repeat(64))).toHaveLength(64);
    expect(() => normaliseLabel("x".repeat(65))).toThrow(/at most 64/);
  });
});

/* -------------------------------------------------------------------------
 * Checking (the sign-up popup)
 * ---------------------------------------------------------------------- */

describe("checking a code", () => {
  it("is true for an active code, and changes nothing", async () => {
    const h = withCode();
    const before = JSON.stringify(h.store.access_codes);
    expect(await checkAccessCode(h.tables, DB, CODE, () => NOW)).toBe(true);
    expect(JSON.stringify(h.store.access_codes)).toBe(before);
    expect(h.writes).toEqual([]);
    expect(h.calls.filter((c) => !c.startsWith("getRow"))).toEqual([]);
  });

  it("is a single point read: no list, no coach lookup, no increment, no write", async () => {
    const h = withCode();
    await checkAccessCode(h.tables, DB, CODE, () => NOW);
    expect(h.calls).toEqual([`getRow access_codes/${CODE}`]);
    expect(h.reads).toEqual([]);
  });

  it("can be asked twice, and never spends the code", async () => {
    const h = withCode();
    await checkAccessCode(h.tables, DB, CODE, () => NOW);
    await checkAccessCode(h.tables, DB, CODE, () => NOW);
    expect(h.find(CODE)!.uses).toBe(0);
    expect(await claimAccessCode(h.tables, DB, CODE, () => NOW)).toMatchObject({ status: "claimed" });
  });

  it("reads the code as it was typed, like the claim does", async () => {
    for (const typed of ["ea 4f7k2x9m", "EA-4F7K2X9M", "4f7k2x9m", "  ea4f7k2x9m "]) {
      expect(await checkAccessCode(withCode().tables, DB, typed, () => NOW), typed).toBe(true);
    }
  });

  describe("every refusal is the same false", () => {
    const refused: Array<[string, () => ReturnType<typeof harness>, string]> = [
      ["an unknown code", () => withCode(), OTHER_CODE],
      ["a malformed code", () => withCode(), "nonsense"],
      ["an empty code", () => withCode(), ""],
      ["a revoked code", () => withCode({ status: "revoked" }), CODE],
      ["an expired code", () => withCode({ expires_at: at(-1) }), CODE],
      ["a code expiring this instant", () => withCode({ expires_at: at(0) }), CODE],
      ["a claimed code", () => withCode({ uses: 1, claimed_by: JOEY }), CODE],
      ["a code with an unreadable expiry", () => withCode({ expires_at: "soon" }), CODE],
    ];

    it.each(refused)("%s is false, with no write", async (_name, build, typed) => {
      const h = build();
      expect(await checkAccessCode(h.tables, DB, typed, () => NOW)).toBe(false);
      expect(h.writes).toEqual([]);
      expect(h.calls.filter((c) => c.startsWith("increment") || c.startsWith("decrement"))).toEqual([]);
    });

    it("does not read the table for something that cannot be a code", async () => {
      const h = withCode();
      await checkAccessCode(h.tables, DB, "not a code!!", () => NOW);
      expect(h.calls).toEqual([]);
    });
  });

  it("agrees with the claim for every state, because both use deriveAccessStatus", async () => {
    const states: Array<Record<string, unknown>> = [
      {},
      { status: "revoked" },
      { uses: 1, claimed_by: JOEY },
      { expires_at: at(-1) },
      { expires_at: at(1) },
    ];
    for (const extra of states) {
      const checked = await checkAccessCode(withCode(extra).tables, DB, CODE, () => NOW);
      const claimed = (await claimAccessCode(withCode(extra).tables, DB, CODE, () => NOW)).status === "claimed";
      expect(checked, JSON.stringify(extra)).toBe(claimed);
    }
  });

  it("throws when the database is down, rather than calling a real code wrong", async () => {
    const h = withCode();
    h.fail.get = refusal(503, "down");
    await expect(checkAccessCode(h.tables, DB, CODE, () => NOW)).rejects.toMatchObject({ code: 503 });
  });
});

/* -------------------------------------------------------------------------
 * Claiming
 * ---------------------------------------------------------------------- */

describe("claiming a code", () => {
  it("spends an active code and names the coach it was issued for", async () => {
    const h = withCode();
    const result = await claimAccessCode(h.tables, DB, CODE, () => NOW);

    expect(result).toEqual({ status: "claimed", code: CODE, coachId: COACH });
    expect(h.find(CODE)!.uses).toBe(1);
  });

  it("spends it with one atomic increment bounded at 1, not a read-then-write", async () => {
    const h = withCode();
    await claimAccessCode(h.tables, DB, CODE, () => NOW);

    expect(h.calls.filter((c) => c.startsWith("increment"))).toEqual([`increment ${CODE} uses +1 max=1`]);
    // And never by updating the row, which two requests could both do.
    expect(h.writes).toEqual([]);
  });

  it("reads the code as it was typed: case, spaces, hyphen and prefix are forgiven", async () => {
    for (const typed of ["ea 4f7k2x9m", "EA-4F7K2X9M", "4f7k2x9m", "  ea4f7k2x9m "]) {
      const h = withCode();
      expect(await claimAccessCode(h.tables, DB, typed, () => NOW), typed).toMatchObject({ status: "claimed", code: CODE });
    }
  });

  it("claims a code with no coach and says so with a null", async () => {
    const h = harness({ codes: [accessRow(CODE)] });
    expect(await claimAccessCode(h.tables, DB, CODE, () => NOW)).toEqual({ status: "claimed", code: CODE, coachId: null });
  });

  describe("every failure is the same answer", () => {
    const failures: Array<[string, () => ReturnType<typeof harness>, string]> = [
      ["an unknown code", () => withCode(), OTHER_CODE],
      ["a malformed code", () => withCode(), "nonsense"],
      ["an empty code", () => withCode(), ""],
      ["a revoked code", () => withCode({ status: "revoked" }), CODE],
      ["an expired code", () => withCode({ expires_at: at(-1) }), CODE],
      ["a code expiring this instant", () => withCode({ expires_at: at(0) }), CODE],
      ["a claimed code", () => withCode({ uses: 1, claimed_by: JOEY }), CODE],
      ["a code with an unreadable expiry", () => withCode({ expires_at: "soon" }), CODE],
    ];

    it.each(failures)("%s is invalid-code, with nothing spent", async (_name, build, typed) => {
      const h = build();
      const before = JSON.stringify(h.store.access_codes);
      expect(await claimAccessCode(h.tables, DB, typed, () => NOW)).toEqual({ status: "invalid-code" });
      expect(JSON.stringify(h.store.access_codes)).toBe(before);
      expect(h.calls.filter((c) => c.startsWith("increment"))).toEqual([]);
    });

    it("returns byte-identical results for all of them, so the form is no oracle", async () => {
      const results = await Promise.all(failures.map(([, build, typed]) => claimAccessCode(build().tables, DB, typed, () => NOW)));
      expect(new Set(results.map((r) => JSON.stringify(r))).size).toBe(1);
      expect(Object.keys(results[0])).toEqual(["status"]);
    });

    it("does not even read the table for something that cannot be a code", async () => {
      const h = withCode();
      await claimAccessCode(h.tables, DB, "not a code!!", () => NOW);
      expect(h.calls).toEqual([]);
    });
  });

  describe("the expiry boundary", () => {
    it.each([
      [-1, "invalid-code"],
      [0, "invalid-code"],
      [1, "claimed"],
    ])("a code expiring %sms from now is %s", async (offset, expected) => {
      const h = withCode({ expires_at: at(offset) });
      expect((await claimAccessCode(h.tables, DB, CODE, () => NOW)).status).toBe(expected);
    });

    it("judges against the clock it is given, so a code lapses as time passes", async () => {
      const h = withCode({ expires_at: at(1000) });
      expect((await claimAccessCode(h.tables, DB, CODE, new Date(NOW.getTime() + 1000))).status).toBe("invalid-code");
      expect((await claimAccessCode(h.tables, DB, CODE, new Date(NOW.getTime() + 999))).status).toBe("claimed");
    });
  });

  describe("the race", () => {
    it("lets exactly one of two simultaneous claims win", async () => {
      const h = withCode();
      const results = await Promise.all([
        claimAccessCode(h.tables, DB, CODE, () => NOW),
        claimAccessCode(h.tables, DB, CODE, () => NOW),
      ]);

      expect(results.filter((r) => r.status === "claimed")).toHaveLength(1);
      expect(results.filter((r) => r.status === "invalid-code")).toHaveLength(1);
      expect(h.find(CODE)!.uses).toBe(1);
    });

    it("both really did pass the read check, so the increment is what decided", async () => {
      // Without this the test above could pass because the second request saw
      // the first's write, which would prove nothing about atomicity.
      const h = withCode();
      await Promise.all([claimAccessCode(h.tables, DB, CODE, () => NOW), claimAccessCode(h.tables, DB, CODE, () => NOW)]);
      expect(h.calls.filter((c) => c.startsWith("increment"))).toHaveLength(2);
    });

    it("lets exactly one of twenty win", async () => {
      const h = withCode();
      const results = await Promise.all(Array.from({ length: 20 }, () => claimAccessCode(h.tables, DB, CODE, () => NOW)));
      expect(results.filter((r) => r.status === "claimed")).toHaveLength(1);
      expect(h.find(CODE)!.uses).toBe(1);
    });

    it("keeps two different codes independent", async () => {
      const h = harness({ codes: [accessRow(CODE), accessRow(OTHER_CODE)] });
      const results = await Promise.all([
        claimAccessCode(h.tables, DB, CODE, () => NOW),
        claimAccessCode(h.tables, DB, OTHER_CODE, () => NOW),
      ]);
      expect(results.map((r) => r.status)).toEqual(["claimed", "claimed"]);
    });

    it.each([
      [400, "past its max"],
      [409, "a write conflict"],
    ])("treats a %s from the increment (%s) as losing", async (code) => {
      const h = withCode();
      h.fail.increment = refusal(code);
      expect(await claimAccessCode(h.tables, DB, CODE, () => NOW)).toEqual({ status: "invalid-code" });
    });

    it("treats a row_not_found from the increment (a row deleted since the read) as losing", async () => {
      const h = withCode();
      h.fail.increment = rowMissing();
      expect(await claimAccessCode(h.tables, DB, CODE, () => NOW)).toEqual({ status: "invalid-code" });
    });

    it.each([
      ["table_not_found", tableMissing],
      ["database_not_found", databaseMissing],
    ])("throws on a 404 %s from the increment: a missing table is not a lost race", async (_type, make) => {
      const h = withCode();
      h.fail.increment = make();
      await expect(claimAccessCode(h.tables, DB, CODE, () => NOW)).rejects.toMatchObject({ code: 404 });
    });

    it("throws on a 404 with no type from the increment, since only row_not_found is an answer", async () => {
      const h = withCode();
      h.fail.increment = refusal(404, "not found");
      await expect(claimAccessCode(h.tables, DB, CODE, () => NOW)).rejects.toThrow("not found");
    });

    it.each([401, 403, 429, 500, 503])("throws on a %s from the increment rather than calling the code invalid", async (code) => {
      const h = withCode();
      h.fail.increment = refusal(code, "database trouble");
      await expect(claimAccessCode(h.tables, DB, CODE, () => NOW)).rejects.toThrow("database trouble");
    });

    it("throws on a dropped connection (no status code) too", async () => {
      const h = withCode();
      h.fail.increment = new Error("fetch failed");
      await expect(claimAccessCode(h.tables, DB, CODE, () => NOW)).rejects.toThrow("fetch failed");
    });

    it("throws, not invalid-code, when the read itself fails with something other than not-found", async () => {
      const h = withCode();
      h.fail.get = refusal(500, "database trouble");
      await expect(claimAccessCode(h.tables, DB, CODE, () => NOW)).rejects.toThrow("database trouble");
    });

    it("gives the use back if the code was revoked between the read and the increment", async () => {
      const h = withCode();
      h.hooks.beforeIncrement = (row) => {
        row.status = "revoked";
      };
      expect(await claimAccessCode(h.tables, DB, CODE, () => NOW)).toEqual({ status: "invalid-code" });
      expect(h.find(CODE)!.uses).toBe(0);
      expect(h.calls).toContain(`decrement ${CODE} uses -1 min=0`);
    });
  });

  describe("the coach it links to", () => {
    it("is null when the coach's account no longer exists, and the claim still succeeds", async () => {
      const h = harness({ codes: [accessRow(CODE, { coach_id: "u_gone" })], users: [] });
      expect(await claimAccessCode(h.tables, DB, CODE, () => NOW)).toEqual({ status: "claimed", code: CODE, coachId: null });
    });

    it("is null for the DSAR placeholder, without a lookup", async () => {
      const h = harness({ codes: [accessRow(CODE, { coach_id: "_erased_user" })] });
      expect(await claimAccessCode(h.tables, DB, CODE, () => NOW)).toEqual({ status: "claimed", code: CODE, coachId: null });
      expect(h.calls.filter((c) => c.startsWith("users."))).toEqual([]);
    });

    it("is resolved before the code is spent, so a failing lookup burns nothing", async () => {
      const h = withCode();
      h.fail.users = refusal(503, "users down");
      await expect(claimAccessCode(h.tables, DB, CODE, () => NOW)).rejects.toThrow("users down");
      expect(h.find(CODE)!.uses).toBe(0);
      expect(h.calls.filter((c) => c.startsWith("increment"))).toEqual([]);
    });
  });
});

describe("the signup route's whole story, in the order it tells it", () => {
  it("claim, account creation fails, release: the code is as good as new", async () => {
    const h = withCode();
    expect((await claimAccessCode(h.tables, DB, CODE, () => NOW)).status).toBe("claimed");
    // Users.create refused the email. The route compensates.
    await releaseAccessCode(h.tables, DB, CODE);

    expect(h.find(CODE)!.uses).toBe(0);
    expect(h.find(CODE)!.claimed_by).toBeUndefined();
    expect((await claimAccessCode(h.tables, DB, CODE, () => NOW)).status).toBe("claimed");
  });

  it("claim, account created, claimant recorded: the code is spent for good", async () => {
    const h = withCode();
    await claimAccessCode(h.tables, DB, CODE, () => NOW);
    await recordClaimant(h.tables, DB, CODE, SAM, () => NOW);

    expect(h.find(CODE)).toMatchObject({ uses: 1, claimed_by: SAM, claimed_at: NOW.toISOString() });
    expect(await claimAccessCode(h.tables, DB, CODE, () => NOW)).toEqual({ status: "invalid-code" });
    // A late release (a retried failure handler, say) cannot reopen it.
    await releaseAccessCode(h.tables, DB, CODE);
    expect(h.find(CODE)!.uses).toBe(1);
    expect(await claimAccessCode(h.tables, DB, CODE, () => NOW)).toEqual({ status: "invalid-code" });
  });
});

describe("releasing a claim", () => {
  it("returns an unrecorded claim, bounded at zero", async () => {
    const h = withCode({ uses: 1 });
    await releaseAccessCode(h.tables, DB, CODE);
    expect(h.find(CODE)!.uses).toBe(0);
    expect(h.calls).toContain(`decrement ${CODE} uses -1 min=0`);
  });

  it("leaves a recorded claim alone", async () => {
    const h = withCode({ uses: 1, claimed_by: SAM });
    await releaseAccessCode(h.tables, DB, CODE);
    expect(h.find(CODE)!.uses).toBe(1);
    expect(h.calls.filter((c) => c.startsWith("decrement"))).toEqual([]);
  });

  it("does nothing to an unclaimed code, an unknown one or rubbish, and does not throw", async () => {
    const h = withCode();
    await releaseAccessCode(h.tables, DB, CODE);
    await releaseAccessCode(h.tables, DB, OTHER_CODE);
    await releaseAccessCode(h.tables, DB, "rubbish");
    expect(h.find(CODE)!.uses).toBe(0);
    expect(h.calls.filter((c) => c.startsWith("decrement"))).toEqual([]);
  });

  it("releases only the code it is told to", async () => {
    const h = harness({ codes: [accessRow(CODE, { uses: 1 }), accessRow(OTHER_CODE, { uses: 1 })] });
    await releaseAccessCode(h.tables, DB, CODE);
    expect(h.find(CODE)!.uses).toBe(0);
    expect(h.find(OTHER_CODE)!.uses).toBe(1);
  });
});

describe("recording who claimed a code", () => {
  it("writes the claimant and the time, with the table's empty stamp", async () => {
    const h = withCode({ uses: 1 });
    await recordClaimant(h.tables, DB, CODE, SAM, () => NOW);
    expect(h.writes).toEqual([
      { op: "update", rowId: CODE, data: { claimed_by: SAM, claimed_at: NOW.toISOString() }, permissions: [] },
    ]);
  });

  it("is a no-op for the same claimant twice, so a retried request is harmless", async () => {
    const h = withCode({ uses: 1 });
    await recordClaimant(h.tables, DB, CODE, SAM, () => NOW);
    await recordClaimant(h.tables, DB, CODE, SAM, () => new Date(NOW.getTime() + 5000));
    expect(h.writes).toHaveLength(1);
    expect(h.find(CODE)!.claimed_at).toBe(NOW.toISOString());
  });

  it("will not overwrite a different claimant", async () => {
    const h = withCode({ uses: 1, claimed_by: SAM });
    await expect(recordClaimant(h.tables, DB, CODE, JOEY, () => NOW)).rejects.toThrow(/different claimant/);
    expect(h.find(CODE)!.claimed_by).toBe(SAM);
  });

  it("refuses a code that was never claimed, an unknown one, rubbish and nobody", async () => {
    const h = withCode();
    await expect(recordClaimant(h.tables, DB, CODE, SAM, () => NOW)).rejects.toThrow(/not been claimed/);
    await expect(recordClaimant(h.tables, DB, OTHER_CODE, SAM, () => NOW)).rejects.toThrow(/no such code/);
    await expect(recordClaimant(h.tables, DB, "rubbish", SAM, () => NOW)).rejects.toThrow(/not an access code/);
    await expect(recordClaimant(h.tables, DB, CODE, "", () => NOW)).rejects.toThrow(/userId/);
    expect(h.writes).toEqual([]);
  });
});

/* -------------------------------------------------------------------------
 * Revoking
 * ---------------------------------------------------------------------- */

describe("revoking a code", () => {
  it("withdraws an active code, after which it cannot be claimed", async () => {
    const h = withCode();
    expect(await revokeAccessCode(h.tables, DB, CODE)).toBe("revoked");
    expect(h.find(CODE)!.status).toBe("revoked");
    expect(h.writes[0]).toMatchObject({ op: "update", rowId: CODE, data: { status: "revoked" }, permissions: [] });
    expect(await claimAccessCode(h.tables, DB, CODE, () => NOW)).toEqual({ status: "invalid-code" });
  });

  it("accepts the code as typed", async () => {
    const h = withCode();
    expect(await revokeAccessCode(h.tables, DB, "ea 4f7k2x9m")).toBe("revoked");
  });

  it("is a success twice over, and writes once", async () => {
    const h = withCode();
    await revokeAccessCode(h.tables, DB, CODE);
    expect(await revokeAccessCode(h.tables, DB, CODE)).toBe("revoked");
    expect(h.writes).toHaveLength(1);
  });

  it("will not revoke a claimed code", async () => {
    const h = withCode({ uses: 1, claimed_by: SAM });
    expect(await revokeAccessCode(h.tables, DB, CODE)).toBe("already-claimed");
    expect(h.writes).toEqual([]);
    expect(h.find(CODE)!.status).toBe("active");
  });

  it("reports an unknown code and rubbish as not found", async () => {
    const h = withCode();
    expect(await revokeAccessCode(h.tables, DB, OTHER_CODE)).toBe("not-found");
    expect(await revokeAccessCode(h.tables, DB, "rubbish")).toBe("not-found");
    expect(h.writes).toEqual([]);
  });

  it("says already-claimed, not revoked, if a claim lands between the read and the write", async () => {
    const h = withCode();
    h.hooks.afterRead = (row) => {
      // The claim wins the race after revoke has read the row and before it writes.
      h.hooks.afterRead = undefined;
      row.uses = 1;
    };
    expect(await revokeAccessCode(h.tables, DB, CODE)).toBe("already-claimed");
  });

  it("re-raises a failure that is not not-found", async () => {
    const h = withCode();
    h.fail.get = refusal(500, "database trouble");
    await expect(revokeAccessCode(h.tables, DB, CODE)).rejects.toThrow("database trouble");
  });
});

/* -------------------------------------------------------------------------
 * Reading
 * ---------------------------------------------------------------------- */

/** A small world: a coach, an athlete linked to him, a loose registrant, and a claimed code. */
function world() {
  return harness({
    users: [
      rawUser(COACH, "Ruairi Account", { registration: at(-60 * DAY), accessedAt: at(-1 * DAY) }),
      rawUser(JOEY, "Joey Account", { registration: at(-20 * DAY), accessedAt: at(-2 * DAY) }),
      rawUser(SAM, "Sam Account", { registration: at(-2 * DAY), status: false }),
      rawUser("u_noname", "", { registration: at(-1 * DAY) }),
    ],
    profiles: [
      // Rows carry what a real profile does. Only display_name may come out.
      { $id: COACH, user_id: COACH, display_name: "Ruairi Deane", sex: "male", units: "kg", avatar_file_id: "u_ruairi_ab12cd34" },
      { $id: JOEY, user_id: JOEY, display_name: "Joey P", sex: "male", units: "lb", avatar_file_id: null },
    ],
    invites: [{ $id: "SNB-4F7K2", coach_id: COACH, created_at: at(-50 * DAY) }],
    links: [
      { $id: "l1", coach_id: COACH, athlete_id: JOEY, status: "active", suggestions_mode: "held" },
      { $id: "l2", coach_id: COACH, athlete_id: SAM, status: "revoked" },
    ],
    codes: [
      accessRow(CODE, { coach_id: COACH, label: "Joey", uses: 1, claimed_by: JOEY, claimed_at: at(-20 * DAY), $createdAt: at(-21 * DAY), created_at: at(-21 * DAY) }),
      accessRow(OTHER_CODE, { label: "Sam", $createdAt: at(-3 * DAY), created_at: at(-3 * DAY), expires_at: at(-1 * DAY) }),
      accessRow("EA-PQRSTVWX", { coach_id: COACH, $createdAt: at(-1 * HOUR), created_at: at(-1 * HOUR) }),
      accessRow("EA-23456789", { status: "revoked", $createdAt: at(-5 * DAY), created_at: at(-5 * DAY) }),
    ],
  });
}
const HOUR = 60 * 60 * 1000;

describe("listing codes", () => {
  it("returns every code newest first, with its derived status", async () => {
    const h = world();
    const views = await listAccessCodes(h.tables, DB, NOW);

    expect(views.map((v) => [v.code, v.status])).toEqual([
      ["EA-PQRSTVWX", "active"],
      [OTHER_CODE, "expired"],
      ["EA-23456789", "revoked"],
      [CODE, "claimed"],
    ]);
  });

  it("names the coach, the label, the dates and the claimant", async () => {
    const h = world();
    const claimed = (await listAccessCodes(h.tables, DB, NOW)).find((v) => v.code === CODE)!;

    expect(claimed).toMatchObject({
      label: "Joey",
      coachId: COACH,
      coachName: "Ruairi Deane",
      createdAt: at(-21 * DAY),
      expiresAt: at(13 * DAY),
      claimedAt: at(-20 * DAY),
    });
    expect(claimed.claimant).toEqual({
      userId: JOEY,
      displayName: "Joey P",
      registeredAt: at(-20 * DAY),
      lastAccessedAt: at(-2 * DAY),
      accountStatus: "active",
      role: "athlete",
      coachName: "Ruairi Deane",
      viaCode: CODE,
    });
  });

  it("has nulls where there is nothing: no coach, no label, no claimant", async () => {
    const h = world();
    const bare = (await listAccessCodes(h.tables, DB, NOW)).find((v) => v.code === "EA-23456789")!;
    expect(bare).toMatchObject({ label: null, coachId: null, coachName: null, claimedAt: null, claimant: null });
  });

  it("shows a claimed code as claimed with no claimant when the claimant is erased or gone", async () => {
    const h = world();
    h.store.access_codes.find((r) => r.$id === CODE)!.claimed_by = "_erased_user";
    expect((await listAccessCodes(h.tables, DB, NOW)).find((v) => v.code === CODE)).toMatchObject({
      status: "claimed",
      claimant: null,
    });

    h.store.access_codes.find((r) => r.$id === CODE)!.claimed_by = "u_deleted_in_console";
    expect((await listAccessCodes(h.tables, DB, NOW)).find((v) => v.code === CODE)).toMatchObject({
      status: "claimed",
      claimant: null,
    });
  });

  it("shows the coach as unnamed rather than failing when the coach's account is gone", async () => {
    const h = world();
    h.users.delete(COACH);
    h.store.profiles = h.store.profiles.filter((p) => p.$id !== COACH);
    const views = await listAccessCodes(h.tables, DB, NOW);
    expect(views.find((v) => v.code === "EA-PQRSTVWX")).toMatchObject({ coachId: COACH, coachName: null });
  });

  it("judges expiry against the clock it is given", async () => {
    const h = world();
    const later = new Date(NOW.getTime() + 14 * DAY);
    expect((await listAccessCodes(h.tables, DB, later)).find((v) => v.code === "EA-PQRSTVWX")!.status).toBe("expired");
    expect((await listAccessCodes(h.tables, DB, () => NOW)).find((v) => v.code === "EA-PQRSTVWX")!.status).toBe("active");
  });

  it("never reads from a cache", async () => {
    const h = world();
    await listAccessCodes(h.tables, DB, NOW);
    expect(h.reads.length).toBeGreaterThan(0);
    for (const read of h.reads) expect(read.ttl, read.tableId).toBe(0);
  });
});

describe("listing people", () => {
  it("returns everyone, newest registration first, with role, coach, status and code", async () => {
    const h = world();
    const people = await listPeople(h.tables, DB);

    expect(people.map((p) => [p.userId, p.role])).toEqual([
      ["u_noname", "none"],
      [SAM, "none"],
      [JOEY, "athlete"],
      [COACH, "coach"],
    ]);
    const joey = people.find((p) => p.userId === JOEY)!;
    expect(joey).toMatchObject({ coachName: "Ruairi Deane", viaCode: CODE, accountStatus: "active" });
    expect(people.find((p) => p.userId === COACH)).toMatchObject({ role: "coach", coachName: null, viaCode: null });
  });

  it("derives a coach from an invite code alone and from an active link alone", async () => {
    const onlyInvite = harness({
      users: [rawUser(COACH, "A")],
      invites: [{ $id: "SNB-4F7K2", coach_id: COACH }],
    });
    expect((await listPeople(onlyInvite.tables, DB))[0].role).toBe("coach");

    const onlyLink = harness({
      users: [rawUser(COACH, "A"), rawUser(JOEY, "B")],
      links: [{ $id: "l1", coach_id: COACH, athlete_id: JOEY, status: "active" }],
    });
    expect((await listPeople(onlyLink.tables, DB)).find((p) => p.userId === COACH)!.role).toBe("coach");
  });

  it("ignores revoked links: a revoked athlete is not an athlete and a revoked coach is not a coach", async () => {
    const h = harness({
      users: [rawUser(COACH, "A"), rawUser(JOEY, "B")],
      links: [{ $id: "l1", coach_id: COACH, athlete_id: JOEY, status: "revoked" }],
    });
    const people = await listPeople(h.tables, DB);
    expect(people.map((p) => p.role)).toEqual(["none", "none"]);
    expect(people.every((p) => p.coachName === null)).toBe(true);
  });

  it("shows a blocked account as blocked and a never-seen one with a null last access", async () => {
    const people = await listPeople(world().tables, DB);
    expect(people.find((p) => p.userId === SAM)).toMatchObject({ accountStatus: "blocked", lastAccessedAt: null });
  });

  it("prefers the profile's display name, then the account's, then a placeholder", async () => {
    const byId = new Map((await listPeople(world().tables, DB)).map((p) => [p.userId, p.displayName]));
    expect(byId.get(COACH)).toBe("Ruairi Deane");
    expect(byId.get(SAM)).toBe("Sam Account");
    expect(byId.get("u_noname")).toBe("(no name)");
  });

  it("never shows a name that is an email address, from a profile or an account", async () => {
    const h = harness({
      users: [rawUser("u_a", "a.person@example.invalid"), rawUser("u_b", "Real Account Name")],
      profiles: [{ $id: "u_b", user_id: "u_b", display_name: "b.person@example.invalid" }],
    });
    const byId = new Map((await listPeople(h.tables, DB)).map((p) => [p.userId, p.displayName]));
    expect(byId.get("u_a")).toBe("(no name)");
    // The profile address is dropped, so the next source is used.
    expect(byId.get("u_b")).toBe("Real Account Name");
  });

  it("never shows a name with a full-width or other NFKC at-sign either", async () => {
    const h = harness({
      users: [rawUser("u_a", "a.person\uFF20example.invalid"), rawUser("u_b", "Real Account Name")],
      profiles: [{ $id: "u_b", user_id: "u_b", display_name: "b.person\uFE6Bexample.invalid" }],
    });
    const byId = new Map((await listPeople(h.tables, DB)).map((p) => [p.userId, p.displayName]));
    expect(byId.get("u_a")).toBe("(no name)");
    expect(byId.get("u_b")).toBe("Real Account Name");
  });

  it("honours the limit, taking the newest", async () => {
    const people = await listPeople(world().tables, DB, { limit: 2 });
    expect(people.map((p) => p.userId)).toEqual(["u_noname", SAM]);
  });

  it("clamps an absurd limit rather than refusing or looping", async () => {
    const h = world();
    expect(await listPeople(h.tables, DB, { limit: 0 })).toHaveLength(1);
    expect(await listPeople(h.tables, DB, { limit: -5 })).toHaveLength(1);
    expect(await listPeople(h.tables, DB, { limit: 1e9 })).toHaveLength(4);
  });

  it("pages past a hundred accounts", async () => {
    const many = Array.from({ length: 130 }, (_, i) => rawUser(`u_${i}`, `Person ${i}`, { registration: at(-i * HOUR) }));
    const h = harness({ users: many });
    const people = await listPeople(h.tables, DB, { limit: 130 });
    expect(people).toHaveLength(130);
    expect(people[0].userId).toBe("u_0");
    expect(people[129].userId).toBe("u_129");
  });

  it("is an empty list for an empty instance", async () => {
    expect(await listPeople(harness().tables, DB)).toEqual([]);
  });
});

describe("listing coaches", () => {
  it("offers anyone with an invite code or an active athlete, by name, once each", async () => {
    const h = harness({
      users: [rawUser(COACH, "Ruairi Account"), rawUser("u_louis", "Louis Account"), rawUser("u_old", "Old Coach"), rawUser(JOEY, "Joey")],
      profiles: [{ $id: COACH, user_id: COACH, display_name: "Ruairi Deane" }],
      invites: [{ $id: "SNB-4F7K2", coach_id: COACH }],
      links: [
        { $id: "l1", coach_id: COACH, athlete_id: JOEY, status: "active" },
        { $id: "l2", coach_id: "u_louis", athlete_id: SAM, status: "active" },
        { $id: "l3", coach_id: "u_old", athlete_id: SAM, status: "revoked" },
      ],
    });
    expect(await listCoaches(h.tables, DB)).toEqual([
      { coachId: "u_louis", name: "Louis Account" },
      { coachId: COACH, name: "Ruairi Deane" },
    ]);
  });

  it("leaves out a coach whose account is gone", async () => {
    const h = harness({ users: [], invites: [{ $id: "SNB-4F7K2", coach_id: "u_gone" }] });
    expect(await listCoaches(h.tables, DB)).toEqual([]);
  });

  it("returns nothing when nobody coaches", async () => {
    expect(await listCoaches(harness({ users: [rawUser(JOEY, "Joey")] }).tables, DB)).toEqual([]);
  });
});

/* -------------------------------------------------------------------------
 * Personal data: the promise the dashboard makes
 * ---------------------------------------------------------------------- */

describe("what the views never contain", () => {
  const PERSON_KEYS = ["accountStatus", "coachName", "displayName", "lastAccessedAt", "registeredAt", "role", "userId", "viaCode"].sort();
  const CODE_KEYS = ["claimant", "claimedAt", "code", "coachId", "coachName", "createdAt", "expiresAt", "label", "status"].sort();
  const FORBIDDEN = [
    "secret-mail.test",
    "@",
    "+447700900123",
    "447700900123",
    "prefs",
    "sex",
    "units",
    "female",
    "avatar",
    "u_ruairi_ab12cd34",
    "142.5",
    "bench",
    "load_kg",
    "Heavy squat day",
    "83.2",
    "email",
    "phone",
  ];

  const everything = async () => {
    const h = world();
    const [codes, people] = [await listAccessCodes(h.tables, DB, NOW), await listPeople(h.tables, DB)];
    return { h, codes, people, json: JSON.stringify({ codes, people }) };
  };

  it("has exactly the contract's fields on a person and on a code, and no others", async () => {
    const { codes, people } = await everything();
    for (const person of people) expect(Object.keys(person).sort()).toEqual(PERSON_KEYS);
    for (const code of codes) {
      expect(Object.keys(code).sort()).toEqual(CODE_KEYS);
      if (code.claimant) expect(Object.keys(code.claimant).sort()).toEqual(PERSON_KEYS);
    }
  });

  it("carries no email, phone, preference, sex, units, picture or training data anywhere in the output", async () => {
    const { json } = await everything();
    for (const needle of FORBIDDEN) expect(json, needle).not.toContain(needle);
  });

  it("never so much as reads the training tables", async () => {
    const { h } = await everything();
    const touched = new Set(h.reads.map((r) => r.tableId));
    expect([...touched].sort()).toEqual(["access_codes", "coach_athlete_links", "invite_codes", "profiles"]);
  });

  it("asks for named columns only on every read, so profile data is never fetched", async () => {
    const { h } = await everything();
    for (const read of h.reads) {
      const select = read.queries.find((q) => q.method === "select");
      if (read.tableId === "access_codes" && !read.queries.some((q) => q.method === "equal")) continue; // the code list itself
      expect(select, `${read.tableId} read has no select`).toBeDefined();
    }
    const profileSelects = h.reads.filter((r) => r.tableId === "profiles").map((r) => r.queries.find((q) => q.method === "select")!.values);
    for (const values of profileSelects) expect(values).toEqual(["user_id", "display_name"]);
  });

  it("holds even if a row carried extra columns the code never asked about", async () => {
    // A profile row stuffed with everything. If a view copied fields across
    // rather than naming them, this is where it would show.
    const h = world();
    h.store.profiles[0] = { ...h.store.profiles[0], email: "coach@secret-mail.test", phone: "+447700900123", bench_pr: 250 };
    h.store.access_codes[0] = { ...h.store.access_codes[0], email: "friend@secret-mail.test", note: "pays in cash" };
    const json = JSON.stringify({ codes: await listAccessCodes(h.tables, DB, NOW), people: await listPeople(h.tables, DB) });
    for (const needle of ["secret-mail.test", "+447700900123", "bench_pr", "pays in cash"]) expect(json).not.toContain(needle);
  });
});

describe("reducing an account", () => {
  it("keeps five facts and drops the email, phone and preferences", () => {
    const summary = summariseAccount(rawUser(JOEY, "  Joey  ", { accessedAt: at(-DAY) }));
    expect(summary).toEqual({
      userId: JOEY,
      name: "Joey",
      registeredAt: at(-30 * DAY),
      lastAccessedAt: at(-DAY),
      enabled: true,
    });
    expect(JSON.stringify(summary)).not.toMatch(/secret-mail|447700|prefs|female/);
  });

  it("maps Appwrite's empty accessedAt to null and a false status to disabled", () => {
    expect(summariseAccount(rawUser(JOEY, "J", { accessedAt: "", status: false }))).toMatchObject({
      lastAccessedAt: null,
      enabled: false,
    });
  });

  it("tolerates a user missing optional fields", () => {
    expect(summariseAccount({ $id: "u_x" })).toEqual({
      userId: "u_x",
      name: "",
      registeredAt: "",
      lastAccessedAt: null,
      enabled: true,
    });
  });
});

describe("the Users adapter", () => {
  /** A Users service answering like Appwrite's: the whole account, email and all. */
  const fakeUsers = (accounts: RawUser[]) => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const service = {
      async get(params: { userId: string }) {
        calls.push({ method: "get", params });
        const found = accounts.find((a) => a.$id === params.userId);
        if (!found) throw refusal(404, "User with the requested ID could not be found.", "user_not_found");
        return found;
      },
      async list(params: { queries?: string[] }) {
        calls.push({ method: "list", params });
        return { total: accounts.length, users: accounts };
      },
    };
    return { service: service as unknown as Users, calls };
  };
  const tablesFor = (accounts: RawUser[]) => {
    const { service, calls } = fakeUsers(accounts);
    return { tables: adminAccessTables(new Client(), service), calls };
  };

  it("returns the five-field summary for an account and never the email", async () => {
    const { tables } = tablesFor([rawUser(JOEY, "Joey")]);
    const got = await tables.users.get(JOEY);
    expect(got).toMatchObject({ userId: JOEY, name: "Joey", enabled: true });
    expect(JSON.stringify(got)).not.toMatch(/secret-mail|447700|prefs/);
  });

  it("answers null for a missing account and re-raises any other failure", async () => {
    const { tables } = tablesFor([]);
    expect(await tables.users.get("u_nobody")).toBeNull();

    const broken = adminAccessTables(new Client(), {
      get: async () => {
        throw refusal(500, "users down");
      },
    } as unknown as Users);
    await expect(broken.users.get(JOEY)).rejects.toThrow("users down");
  });

  it("lists newest first with the limit and offset it was given, reduced the same way", async () => {
    const { tables, calls } = tablesFor([rawUser(JOEY, "Joey"), rawUser(SAM, "Sam")]);
    const page = await tables.users.list({ limit: 50, offset: 100 });

    const queries = (calls[0].params as { queries: string[] }).queries.map((q) => JSON.parse(q));
    expect(queries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: "orderDesc", attribute: "$createdAt" }),
        expect.objectContaining({ method: "limit", values: [50] }),
        expect.objectContaining({ method: "offset", values: [100] }),
      ]),
    );
    expect(page.total).toBe(2);
    expect(page.accounts.map((a) => a.userId)).toEqual([JOEY, SAM]);
    expect(JSON.stringify(page)).not.toMatch(/secret-mail|447700|prefs/);
  });

  it("exposes the atomic counter alongside the row writer", () => {
    const { tables } = tablesFor([]);
    expect(typeof tables.writer.incrementRowColumn).toBe("function");
    expect(typeof tables.writer.decrementRowColumn).toBe("function");
  });
});

/* -------------------------------------------------------------------------
 * A fault that is not an answer about the code
 * ---------------------------------------------------------------------- */

describe("a 404 that is not row_not_found", () => {
  // Appwrite answers 404 for a missing row, a missing table and a missing
  // database alike. Only the first means "no such code". Without the type
  // check every one of these was a quiet invalid-code, so an unapplied schema
  // looked like every friend mistyping, and nothing was logged.
  const faults: Array<[string, () => Error]> = [
    ["table_not_found", tableMissing],
    ["database_not_found", databaseMissing],
    ["a 404 with no type", () => refusal(404, "not found")],
    ["a 404 with an unrelated type", () => refusal(404, "no such project", "project_not_found")],
  ];

  const operations: Array<[string, (h: ReturnType<typeof harness>) => Promise<unknown>]> = [
    ["check", (h) => checkAccessCode(h.tables, DB, CODE, () => NOW)],
    ["claim", (h) => claimAccessCode(h.tables, DB, CODE, () => NOW)],
    ["release", (h) => releaseAccessCode(h.tables, DB, CODE)],
    ["record", (h) => recordClaimant(h.tables, DB, CODE, SAM, () => NOW)],
    ["revoke", (h) => revokeAccessCode(h.tables, DB, CODE)],
  ];

  describe.each(faults)("%s", (_name, make) => {
    it.each(operations)("makes %s throw, so the route answers 500, and writes nothing", async (_op, run) => {
      const h = withCode({ uses: 1 });
      h.fail.get = make();
      await expect(run(h)).rejects.toMatchObject({ code: 404 });
      expect(h.writes).toEqual([]);
      expect(h.calls.filter((c) => c.startsWith("increment") || c.startsWith("decrement"))).toEqual([]);
    });
  });

  it("is a real missing table end to end: the table is gone, not the row", async () => {
    const h = withCode();
    delete (h.store as Record<string, unknown>).access_codes;
    const getRow = h.tables.getRow;
    h.tables.getRow = async (params) => {
      if (!(params.tableId in h.store)) throw tableMissing();
      return getRow(params);
    };
    await expect(checkAccessCode(h.tables, DB, CODE, () => NOW)).rejects.toMatchObject({ type: "table_not_found" });
    await expect(claimAccessCode(h.tables, DB, CODE, () => NOW)).rejects.toMatchObject({ type: "table_not_found" });
  });

  it("still answers row_not_found as no such code, for every operation that reads one", async () => {
    const h = withCode();
    h.fail.get = rowMissing();
    expect(await checkAccessCode(h.tables, DB, CODE, () => NOW)).toBe(false);
    expect(await claimAccessCode(h.tables, DB, CODE, () => NOW)).toEqual({ status: "invalid-code" });
    await expect(releaseAccessCode(h.tables, DB, CODE)).resolves.toBeUndefined();
    expect(await revokeAccessCode(h.tables, DB, CODE)).toBe("not-found");
    await expect(recordClaimant(h.tables, DB, CODE, SAM, () => NOW)).rejects.toThrow("no such code");
    expect(h.writes).toEqual([]);
  });

  it("reads a missing user as null only for user_not_found", async () => {
    const missingUser = (type?: string) =>
      adminAccessTables(new Client(), {
        get: async () => {
          throw refusal(404, "missing", type);
        },
      } as unknown as Users);
    expect(await missingUser("user_not_found").users.get(JOEY)).toBeNull();
    await expect(missingUser("project_not_found").users.get(JOEY)).rejects.toThrow("missing");
    await expect(missingUser().users.get(JOEY)).rejects.toThrow("missing");
  });
});
