import {
  applyCircleRenames,
  looksLikeEmail,
  planCircleRenames,
  type CircleRenameClient,
  type CircleTeam,
} from "./circle-rename-plan";

/**
 * Renaming email-carrying circles, against a fake Teams client. The real one
 * is wired in scripts/circle-rename.mts and is never run by the tests.
 */

function fakeClient(initial: CircleTeam[]) {
  const teams = new Map(initial.map((t) => [t.$id, { ...t }]));
  const updates: Array<[string, string]> = [];
  const client: CircleRenameClient = {
    async listTeams(cursor, limit) {
      const ids = [...teams.keys()].sort();
      const start = cursor ? ids.indexOf(cursor) + 1 : 0;
      return ids.slice(start, start + limit).map((id) => ({ ...teams.get(id)! }));
    },
    async getTeam(teamId) {
      const team = teams.get(teamId);
      if (!team) throw new Error("team_not_found");
      return { ...team };
    },
    async updateName(teamId, name) {
      updates.push([teamId, name]);
      teams.get(teamId)!.name = name;
      return {};
    },
  };
  return { client, teams, updates };
}

const SEED: CircleTeam[] = [
  { $id: "circle_a1", name: "joey@example.com — circle" },
  { $id: "circle_a2", name: "Joey Pang — circle" },
  { $id: "circle_a3", name: "circle_a3" },
  { $id: "circle_a4", name: "first.last+snb@mail.co.uk — circle" },
  { $id: "library", name: "someone@example.com" },
];

describe("looksLikeEmail", () => {
  it("spots an address anywhere in the name", () => {
    expect(looksLikeEmail("joey@example.com — circle")).toBe(true);
    expect(looksLikeEmail("a.b+c@d.co.uk")).toBe(true);
  });
  it("leaves names and opaque ids alone", () => {
    expect(looksLikeEmail("Joey Pang — circle")).toBe(false);
    expect(looksLikeEmail("circle_6a9863c5001f")).toBe(false);
    expect(looksLikeEmail("@handle")).toBe(false);
  });
});

describe("planCircleRenames", () => {
  it("plans only circle teams whose name carries an email", async () => {
    const { client } = fakeClient(SEED);
    expect(await planCircleRenames(client)).toEqual([
      { teamId: "circle_a1", to: "circle_a1" },
      { teamId: "circle_a4", to: "circle_a4" },
    ]);
  });

  it("pages through every team", async () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ $id: `circle_u${i}`, name: `u${i}@x.io` }));
    const { client } = fakeClient(many);
    expect(await planCircleRenames(client, 3)).toHaveLength(7);
  });

  it("writes nothing", async () => {
    const { client, updates } = fakeClient(SEED);
    await planCircleRenames(client);
    expect(updates).toEqual([]);
  });
});

describe("applyCircleRenames", () => {
  it("renames to the opaque name and nothing else", async () => {
    const { client, teams, updates } = fakeClient(SEED);
    const result = await applyCircleRenames(await planCircleRenames(client), client);
    expect(result).toEqual({ renamed: 2, changed: 0, failed: 0 });
    expect(updates).toEqual([
      ["circle_a1", "circle_a1"],
      ["circle_a4", "circle_a4"],
    ]);
    expect(teams.get("circle_a2")!.name).toBe("Joey Pang — circle");
    expect(teams.get("library")!.name).toBe("someone@example.com");
  });

  it("is idempotent: a second run plans and writes nothing", async () => {
    const { client, updates } = fakeClient(SEED);
    await applyCircleRenames(await planCircleRenames(client), client);
    updates.length = 0;
    expect(await planCircleRenames(client)).toEqual([]);
    expect(updates).toEqual([]);
  });

  it("skips a team renamed between plan and apply", async () => {
    const { client, teams, updates } = fakeClient(SEED);
    const plans = await planCircleRenames(client);
    teams.get("circle_a1")!.name = "circle_a1";
    const result = await applyCircleRenames(plans, client);
    expect(result).toEqual({ renamed: 1, changed: 1, failed: 0 });
    expect(updates).toEqual([["circle_a4", "circle_a4"]]);
  });

  it("counts a failure, carries on, and never logs the old name", async () => {
    const { client } = fakeClient(SEED);
    const plans = await planCircleRenames(client);
    client.updateName = async (teamId) => {
      if (teamId === "circle_a1") throw new Error("boom");
      return {};
    };
    const lines: string[] = [];
    const result = await applyCircleRenames(plans, client, (l) => lines.push(l));
    expect(result).toEqual({ renamed: 1, changed: 0, failed: 1 });
    expect(lines.join("\n")).not.toMatch(/@/);
  });
});
