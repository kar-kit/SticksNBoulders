import { maskCode, performSignup, refusalOf, type ClaimOutcome, type SignupDeps } from "./signup";

/**
 * The order of operations behind POST /api/signup, against an in-memory code
 * table and user directory. The fakes APPLY what they are sent: the claim is
 * atomic, a duplicate email is refused, so a test about "one wins" or "the code
 * is not burned" is judged on state, not on a mock having been called.
 */

const CODE = "EA-4F7K2X9M";
const COACH = "coach_ruairi";
const INPUT = { code: CODE, email: "joey@example.com", password: "hunter2222", name: "Joey Pang" };

interface World {
  /** code -> state, the part of the row the flow touches. */
  codes: Map<string, { uses: number; coachId: string | null; claimedBy: string | null }>;
  users: Array<{ id: string; email: string }>;
  links: Array<{ userId: string; coachId: string }>;
  logs: string[];
  /** Calls in order, for the tests that are about order. */
  calls: string[];
}

function world(overrides: Partial<SignupDeps> = {}, coachId: string | null = null): { w: World; deps: SignupDeps } {
  const w: World = {
    codes: new Map([[CODE, { uses: 0, coachId, claimedBy: null }]]),
    users: [],
    links: [],
    logs: [],
    calls: [],
  };
  const deps: SignupDeps = {
    async claim(code): Promise<ClaimOutcome> {
      w.calls.push("claim");
      const row = w.codes.get(code);
      // Synchronous check-and-set, as incrementRowColumn with max 1 is
      // atomic: whoever gets here first gets the code.
      if (!row || row.uses >= 1) return { status: "invalid-code" };
      row.uses = 1;
      return { status: "claimed", code, coachId: row.coachId };
    },
    async release(code) {
      w.calls.push("release");
      const row = w.codes.get(code);
      if (row) row.uses = 0;
    },
    async createUser({ email }) {
      w.calls.push("createUser");
      if (w.users.some((u) => u.email === email)) {
        throw Object.assign(new Error("A user with the same id, email, or phone already exists."), {
          code: 409,
          type: "user_already_exists",
        });
      }
      const id = `user_${w.users.length + 1}`;
      w.users.push({ id, email });
      return { userId: id };
    },
    async findUser(email) {
      w.calls.push("findUser");
      const found = w.users.find((u) => u.email === email);
      return found ? { userId: found.id } : null;
    },
    async recordClaimant(code, userId) {
      w.calls.push("recordClaimant");
      const row = w.codes.get(code);
      if (row) row.claimedBy = userId;
    },
    async link(userId, linkedCoachId) {
      w.calls.push("link");
      w.links.push({ userId, coachId: linkedCoachId });
      return { status: "linked" };
    },
    log: (message) => void w.logs.push(message),
    ...overrides,
  };
  return { w, deps };
}

describe("performSignup: the happy path", () => {
  it("claims, creates, records, in that order", async () => {
    const { w, deps } = world();
    expect(await performSignup(deps, INPUT)).toEqual({ status: "created", linked: false });
    expect(w.calls).toEqual(["claim", "createUser", "recordClaimant"]);
    expect(w.codes.get(CODE)).toEqual({ uses: 1, coachId: null, claimedBy: "user_1" });
  });

  it("links the new athlete to the coach the code names, after the claimant is recorded", async () => {
    const { w, deps } = world({}, COACH);
    expect(await performSignup(deps, INPUT)).toEqual({ status: "created", linked: true });
    expect(w.links).toEqual([{ userId: "user_1", coachId: COACH }]);
    expect(w.calls).toEqual(["claim", "createUser", "recordClaimant", "link"]);
  });

  it("does not link when the code names no coach", async () => {
    const { w, deps } = world();
    await performSignup(deps, INPUT);
    expect(w.links).toEqual([]);
  });

  it("passes the address, password and name to the user directory untouched", async () => {
    const createUser = vi.fn().mockResolvedValue({ userId: "u1" });
    const { deps } = world({ createUser });
    await performSignup(deps, INPUT);
    expect(createUser).toHaveBeenCalledWith({ email: "joey@example.com", password: "hunter2222", name: "Joey Pang" });
  });
});

describe("performSignup: a code that cannot be spent", () => {
  it.each([
    ["one that never existed", "EA-ZZZZZZZZ", {}],
    ["one that was already claimed", CODE, { uses: 1 }],
  ])("answers invalid-code for %s, creating nobody", async (_label, code, state) => {
    const { w, deps } = world();
    Object.assign(w.codes.get(CODE)!, state);
    expect(await performSignup(deps, { ...INPUT, code })).toEqual({ status: "invalid-code" });
    expect(w.users).toEqual([]);
    expect(w.calls).toEqual(["claim"]);
  });

  it("answers invalid-code whatever reason the claim gave, since it only ever says one thing", async () => {
    const { w, deps } = world({ claim: async () => ({ status: "invalid-code" }) });
    expect(await performSignup(deps, INPUT)).toEqual({ status: "invalid-code" });
    expect(w.users).toEqual([]);
  });

  it("lets exactly one of two parallel sign-ups with the same code win", async () => {
    const { w, deps } = world({}, COACH);
    const [a, b] = await Promise.all([
      performSignup(deps, { ...INPUT, email: "a@example.com" }),
      performSignup(deps, { ...INPUT, email: "b@example.com" }),
    ]);
    expect([a.status, b.status].sort()).toEqual(["created", "invalid-code"]);
    expect(w.users).toHaveLength(1);
    expect(w.links).toHaveLength(1);
  });

  it("refuses the same code a second time after it has been used", async () => {
    const { w, deps } = world();
    await performSignup(deps, INPUT);
    expect(await performSignup(deps, { ...INPUT, email: "sam@example.com" })).toEqual({ status: "invalid-code" });
    expect(w.users).toHaveLength(1);
  });
});

describe("performSignup: Users.create refusing releases the claim", () => {
  it("email already taken: says so and gives the code back", async () => {
    const { w, deps } = world();
    w.users.push({ id: "existing", email: "joey@example.com" });
    expect(await performSignup(deps, INPUT)).toEqual({ status: "email-taken" });
    expect(w.codes.get(CODE)?.uses).toBe(0);
    expect(w.calls).toEqual(["claim", "createUser", "release"]);
    expect(w.links).toEqual([]);
  });

  it("the released code works for the next person, who is linked to the coach", async () => {
    const { w, deps } = world({}, COACH);
    w.users.push({ id: "existing", email: "joey@example.com" });
    await performSignup(deps, INPUT);
    expect(await performSignup(deps, { ...INPUT, email: "sam@example.com" })).toEqual({ status: "created", linked: true });
    expect(w.codes.get(CODE)).toMatchObject({ uses: 1, claimedBy: "user_2" });
  });

  it.each([
    ["general_argument_invalid", "Invalid `password` param: Password must be between 8 and 256 characters long."],
    ["password_personal_data", "Password must not contain personal data."],
    ["password_dictionary", "Password is too common."],
    ["password_recently_used", "Password was used recently."],
  ])("%s: says weak-password and gives the code back, with no lookup", async (type, message) => {
    const { w, deps } = world({
      createUser: async () => {
        throw Object.assign(new Error(message), { code: 400, type });
      },
    });
    expect(await performSignup(deps, INPUT)).toEqual({ status: "weak-password" });
    expect(w.codes.get(CODE)?.uses).toBe(0);
    expect(w.calls).toEqual(["claim", "release"]);
  });

  it("an address Appwrite refuses (general_argument_invalid naming `email`): invalid-email, code given back, never weak-password", async () => {
    const { w, deps } = world({
      createUser: async () => {
        throw Object.assign(new Error("Invalid `email` param: Value must be a valid email address"), {
          code: 400,
          type: "general_argument_invalid",
        });
      },
    });
    expect(await performSignup(deps, INPUT)).toEqual({ status: "invalid-email" });
    expect(w.codes.get(CODE)?.uses).toBe(0);
  });

  it("a general_argument_invalid that names neither: released, then thrown for the 500, not guessed at", async () => {
    const boom = Object.assign(new Error("Invalid `userId` param: nope"), { code: 400, type: "general_argument_invalid" });
    const { w, deps } = world({
      createUser: async () => {
        throw boom;
      },
    });
    await expect(performSignup(deps, INPUT)).rejects.toBe(boom);
    expect(w.codes.get(CODE)?.uses).toBe(0);
    expect(w.calls).toEqual(["claim", "release"]);
  });

  it("a user_invalid_* refusal is a refusal too: released with no lookup, then thrown", async () => {
    const boom = Object.assign(new Error("Invalid user"), { code: 400, type: "user_invalid_something" });
    const { w, deps } = world({
      createUser: async () => {
        throw boom;
      },
    });
    await expect(performSignup(deps, INPUT)).rejects.toBe(boom);
    expect(w.calls).toEqual(["claim", "release"]);
  });

  it("anything else with no account behind it: looks the address up, gives the code back, THEN throws for the route's 500", async () => {
    const boom = Object.assign(new Error("Appwrite is down"), { code: 503, type: "general_server_error" });
    const { w, deps } = world({
      createUser: async () => {
        throw boom;
      },
    });
    await expect(performSignup(deps, INPUT)).rejects.toBe(boom);
    expect(w.codes.get(CODE)?.uses).toBe(0);
    expect(w.calls).toEqual(["claim", "findUser", "release"]);
  });

  it("a release that fails is logged and does not hide the real answer", async () => {
    const { w, deps } = world({
      release: async () => {
        throw new Error("db down");
      },
      createUser: async () => {
        throw Object.assign(new Error("taken"), { code: 409, type: "user_already_exists" });
      },
    });
    expect(await performSignup(deps, INPUT)).toEqual({ status: "email-taken" });
    expect(w.logs).toEqual([expect.stringMatching(/^\[signup\] could not release claim EA-\*{6}9M /)]);
  });
});

describe("performSignup: Users.create that may have made the account", () => {
  /** The account is made, then the response is lost: what a timeout looks like from here. */
  const timesOutAfterCreating = (w: World) => async ({ email }: { email: string }): Promise<{ userId: string }> => {
    w.calls.push("createUser");
    w.users.push({ id: "user_1", email });
    throw Object.assign(new Error("request timed out"), { code: 504, type: "general_server_error" });
  };

  it("keeps the claim when the address now has an account, and throws for the route's 500", async () => {
    const { w, deps } = world();
    deps.createUser = timesOutAfterCreating(w);
    await expect(performSignup(deps, INPUT)).rejects.toMatchObject({ code: 504 });
    expect(w.users).toHaveLength(1);
    expect(w.codes.get(CODE)?.uses).toBe(1);
    expect(w.calls).toEqual(["claim", "createUser", "findUser"]);
  });

  it("with the code still burned, nobody else can use it to get a second account", async () => {
    const { w, deps } = world();
    deps.createUser = timesOutAfterCreating(w);
    await performSignup(deps, INPUT).catch(() => {});
    const second = world();
    second.w.codes = w.codes;
    expect(await performSignup(second.deps, { ...INPUT, email: "sam@example.com" })).toEqual({ status: "invalid-code" });
  });

  it("records no claimant, since an existing account may be somebody else's from before", async () => {
    const { w, deps } = world();
    deps.createUser = timesOutAfterCreating(w);
    await performSignup(deps, INPUT).catch(() => {});
    expect(w.calls).not.toContain("recordClaimant");
    expect(w.codes.get(CODE)?.claimedBy).toBeNull();
  });

  it("logs a masked warning that names neither the address nor the whole code", async () => {
    const { w, deps } = world();
    deps.createUser = timesOutAfterCreating(w);
    await performSignup(deps, INPUT).catch(() => {});
    expect(w.logs).toEqual([expect.stringMatching(/^\[signup\] .*EA-\*{6}9M .*not released/)]);
    const logged = w.logs.join("\n");
    expect(logged).not.toContain(INPUT.email);
    expect(logged).not.toContain(INPUT.password);
    expect(logged).not.toContain(CODE);
  });

  it("leaves the code burned, and says so, when the lookup itself fails: the answer is unknown", async () => {
    const boom = Object.assign(new Error("request timed out"), { code: 504 });
    const { w, deps } = world({
      createUser: async () => {
        throw boom;
      },
      findUser: async () => {
        throw new Error("users down");
      },
    });
    await expect(performSignup(deps, INPUT)).rejects.toBe(boom);
    expect(w.codes.get(CODE)?.uses).toBe(1);
    expect(w.calls).not.toContain("release");
    expect(w.logs).toEqual([expect.stringMatching(/could not be looked up; claim EA-\*{6}9M left burned/)]);
  });

  it("does not look anyone up for a taken address: that refusal means no account was made", async () => {
    const { w, deps } = world();
    w.users.push({ id: "existing", email: INPUT.email });
    await performSignup(deps, INPUT);
    expect(w.calls).not.toContain("findUser");
  });
});

describe("performSignup: failures after the account exists keep it", () => {
  it("a claimant that cannot be recorded is logged; the account and the claim stand", async () => {
    const { w, deps } = world(
      {
        recordClaimant: async () => {
          throw new Error("db down");
        },
      },
      COACH,
    );
    expect(await performSignup(deps, INPUT)).toEqual({ status: "created", linked: true });
    expect(w.codes.get(CODE)?.uses).toBe(1);
    expect(w.users).toHaveLength(1);
    expect(w.logs).toHaveLength(1);
  });

  it("a link that throws is reported as linked: false, never releasing the claim", async () => {
    const { w, deps } = world(
      {
        link: async () => {
          throw new Error("teams down");
        },
      },
      COACH,
    );
    expect(await performSignup(deps, INPUT)).toEqual({ status: "created", linked: false });
    expect(w.codes.get(CODE)?.uses).toBe(1);
    expect(w.calls).not.toContain("release");
    expect(w.logs.join("\n")).toMatch(/linking to coach coach_ruairi failed/);
  });

  it("linked-not-visible: the athlete is linked, the coach cannot see them yet, and it says so", async () => {
    const { w, deps } = world({ link: async () => ({ status: "linked-not-visible" }) }, COACH);
    expect(await performSignup(deps, INPUT)).toEqual({
      status: "created",
      linked: true,
      linkStatus: "linked-not-visible",
    });
    expect(w.logs).toHaveLength(1);
  });

  it("already-linked counts as linked", async () => {
    const { deps } = world({ link: async () => ({ status: "already-linked" }) }, COACH);
    expect(await performSignup(deps, INPUT)).toEqual({ status: "created", linked: true });
  });

  it.each(["unknown-code", "self", "other-coach"])("%s is not a link, and is logged", async (status) => {
    const { w, deps } = world({ link: async () => ({ status }) }, COACH);
    expect(await performSignup(deps, INPUT)).toEqual({ status: "created", linked: false });
    expect(w.logs.join("\n")).toContain(status);
  });
});

describe("what reaches the log", () => {
  it("never carries the password, the email address or the whole code", async () => {
    const failures = [
      { recordClaimant: async () => Promise.reject(new Error("a")) },
      { link: async () => Promise.reject(new Error("b")) },
      { release: async () => Promise.reject(new Error("c")), createUser: async () => Promise.reject(new Error("d")) },
    ];
    for (const failing of failures) {
      const { w, deps } = world(failing, COACH);
      await performSignup(deps, INPUT).catch(() => {});
      const logged = w.logs.join("\n");
      expect(logged).not.toContain(INPUT.password);
      expect(logged).not.toContain(INPUT.email);
      expect(logged).not.toContain(CODE);
    }
  });
});

describe("maskCode", () => {
  it("keeps the prefix and the last two characters", () => {
    expect(maskCode(CODE)).toBe("EA-******9M");
  });

  it("is not the code", () => {
    expect(maskCode(CODE)).not.toBe(CODE);
    expect(maskCode(CODE)).toHaveLength(CODE.length);
  });
});

describe("refusalOf", () => {
  it("reads a 409 with no type as a taken address", () => {
    expect(refusalOf({ code: 409 })).toBe("email-taken");
  });

  it.each([null, undefined, {}, { code: 500, type: "general_server_error" }, new Error("x")])("is null for %j", (error) => {
    expect(refusalOf(error)).toBeNull();
  });
});

describe("performSignup: the notification hook", () => {
  const seen = () => {
    const events: Array<Parameters<NonNullable<SignupDeps["onCreated"]>>[0]> = [];
    return { events, onCreated: (event: (typeof events)[number]) => void events.push(event) };
  };

  it("is told the new user, the coach, the code and how the link ended", async () => {
    const { events, onCreated } = seen();
    const { deps } = world({ onCreated }, COACH);
    expect(await performSignup(deps, INPUT)).toEqual({ status: "created", linked: true });
    expect(events).toEqual([{ userId: "user_1", coachId: COACH, code: CODE, linkStatus: "linked" }]);
  });

  it("reports linked-not-visible as its own status, which the boolean result hides", async () => {
    const { events, onCreated } = seen();
    const { deps } = world({ onCreated, link: async () => ({ status: "linked-not-visible" }) }, COACH);
    expect(await performSignup(deps, INPUT)).toEqual({ status: "created", linked: true, linkStatus: "linked-not-visible" });
    expect(events[0].linkStatus).toBe("linked-not-visible");
  });

  it("reports a null status when the link threw, and when the code names no coach", async () => {
    const thrown = seen();
    const a = world({ onCreated: thrown.onCreated, link: async () => { throw new Error("down"); } }, COACH);
    expect(await performSignup(a.deps, INPUT)).toEqual({ status: "created", linked: false });
    expect(thrown.events[0]).toMatchObject({ coachId: COACH, linkStatus: null });

    const none = seen();
    const b = world({ onCreated: none.onCreated });
    await performSignup(b.deps, INPUT);
    expect(none.events[0]).toMatchObject({ coachId: null, linkStatus: null });
  });

  it("an unrecognised link status is passed through, and the result is still linked: false", async () => {
    const { events, onCreated } = seen();
    const { deps } = world({ onCreated, link: async () => ({ status: "other-coach" }) }, COACH);
    expect(await performSignup(deps, INPUT)).toEqual({ status: "created", linked: false });
    expect(events[0].linkStatus).toBe("other-coach");
  });

  it.each([
    ["throws", () => { throw new Error("outbox down"); }],
    ["rejects", async () => { throw new Error("outbox down"); }],
  ])("a hook that %s never fails the signup, and is logged", async (_label, onCreated) => {
    const { w, deps } = world({ onCreated }, COACH);
    expect(await performSignup(deps, INPUT)).toEqual({ status: "created", linked: true });
    expect(w.codes.get(CODE)?.claimedBy).toBe("user_1");
    expect(w.logs.some((line) => line.includes("notification hook failed"))).toBe(true);
  });

  it("is not called for a refused signup", async () => {
    const { events, onCreated } = seen();
    const { deps } = world({ onCreated });
    await performSignup(deps, { ...INPUT, code: "EA-NOSUCHCD" });
    expect(events).toEqual([]);
  });
});
